import {
  closeSync, constants, fstatSync, ftruncateSync, mkdirSync, openSync, realpathSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import type { FullConfig, FullResult, Reporter, Suite, TestError } from "@playwright/test/reporter";
import type { MsTeamsReporterOptions } from ".";
import { aggregateHealth, compileCategories } from "./health/aggregate";
import type { HealthCategory } from "./health/aggregate";
import { compileErrorPatterns, defaultErrorPatterns, readErrorPatternsFile } from "./health/errorPatterns";
import type { ErrorPattern } from "./health/errorPatterns";
import { buildHealthMessage, sanitizeHealthText } from "./health/render";
import type { HealthRunContext } from "./health/render";
import {
  buildCeoHealthMessage, buildCeoUnmappedReport, collectCeoReportGroups, loadCeoMappings, resolveCeoMappingsPath,
} from "./health/ceoReport";
import type { CeoDisplayOptions, CeoIssueMapping, CeoReportGroup } from "./health/ceoReport";
import { resolveWebhookUrl } from "./utils/resolveWebhookUrl";
import { resolveWebhookTimeout } from "./utils/resolveWebhookTimeout";
import { sendWebhookMessage } from "./utils/sendWebhookMessage";

export type { HealthCategory } from "./health/aggregate";
export type { ErrorPattern } from "./health/errorPatterns";
export type { CeoIssueMapping } from "./health/ceoReport";

export type HealthReportType = "dev" | "ceo";

/** Configuration for the optional health summary reporter. */
export interface HealthReporterOptions extends CeoDisplayOptions, Pick<MsTeamsReporterOptions,
  "webhookUrl" | "webhookUrlEnv" | "webhookTimeoutMs" | "webhookType" | "quiet" | "debug" |
  "notifyOnSuccess" | "reportOnEmpty" | "shouldRun"> {
  /** Health card audience. Defaults to the existing developer report. */
  reportType?: HealthReportType;
  /** Optional JSON file that extends or overrides built-in CEO issue mappings. */
  ceoMappingsFile?: string;
  /** Optional JSON file the CEO report overwrites on each run with uncategorized error groups and starter mapping rules. */
  ceoUnmappedFile?: string;
  /** Disable this reporter without changing other reporters. Defaults to enabled. */
  enabled?: boolean;
  /** Prefix used to recognize Playwright annotations as environment-signal evidence. Defaults to `env-signal:`. */
  annotationPrefix?: string;
  /** Ordered signal-category mapping. When supplied, replaces the built-in categories. */
  categories?: HealthCategory[];
  /** Path to a JSON file `{ "errorPatterns": [...] }` that replaces the built-in failure-text patterns. */
  errorPatternsFile?: string;
}

function validateLimitsAndEnums(options: HealthReporterOptions): void {
  const { maxTests = 5, maxPayloadBytes = 26000, ceoVisibleRows = 7, annotationPrefix = "env-signal:" } = options;
  if (!Number.isInteger(maxTests) || maxTests < 0 || maxTests > 100 ||
      !Number.isInteger(maxPayloadBytes) || maxPayloadBytes < 4096 || maxPayloadBytes > 26000 ||
      !Number.isInteger(ceoVisibleRows) || ceoVisibleRows < 1 || ceoVisibleRows > 100 ||
      typeof annotationPrefix !== "string" || !annotationPrefix || annotationPrefix.length > 100 ||
      (options.webhookType !== undefined && !["msteams", "powerautomate"].includes(options.webhookType)) ||
      (options.reportType !== undefined && !["dev", "ceo"].includes(options.reportType)) ||
      (options.resultsLinkPolicy !== undefined && !["strip-query", "preserve"].includes(options.resultsLinkPolicy))) {
    throw new Error("Invalid health reporter options");
  }
}

function validateBooleanOptions(options: HealthReporterOptions): void {
  for (const name of ["enabled", "quiet", "debug", "notifyOnSuccess", "reportOnEmpty"] as const) {
    if (options[name] !== undefined && typeof options[name] !== "boolean") throw new Error("Invalid health reporter flag");
  }
}

function validateDisplayOptions(options: HealthReporterOptions): void {
  for (const name of ["title", "environment", "linkToResultsText"] as const) {
    if (options[name] !== undefined && typeof options[name] !== "string") throw new Error("Invalid health display option");
  }
}

function validateCallbacks(options: HealthReporterOptions): void {
  for (const name of ["shouldRun", "testLabel", "sanitizeText"] as const) {
    if (options[name] !== undefined && typeof options[name] !== "function") throw new Error("Invalid health callback");
  }
}

function validateResultsLink(options: HealthReporterOptions): void {
  for (const name of ["ceoMappingsFile", "ceoUnmappedFile"] as const) {
    const value = options[name];
    if (value !== undefined && (typeof value !== "string" || !value.trim() || value.length > 2000)) {
      throw new Error("Invalid health reporter options");
    }
  }
  if (options.linkToResultsUrl !== undefined && !["string", "function"].includes(typeof options.linkToResultsUrl)) {
    throw new Error("Invalid health results URL");
  }
}

function validateOptions(options: HealthReporterOptions): void {
  validateLimitsAndEnums(options);
  validateBooleanOptions(options);
  validateDisplayOptions(options);
  validateCallbacks(options);
  validateResultsLink(options);
}

function writeSidecarUnlessMappings(path: string, content: string, customMappings?: string): boolean {
  const mappings = [resolveCeoMappingsPath()];
  if (customMappings !== undefined) mappings.push(resolveCeoMappingsPath(customMappings));
  mkdirSync(dirname(path), { recursive: true });
  // Open without truncating, then verify and write through that same descriptor.
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT);
  try {
    const output = fstatSync(fd, { bigint: true });
    const collision = mappings.some(file => {
      const input = statSync(file, { bigint: true });
      if (output.ino && input.ino) return output.dev === input.dev && output.ino === input.ino;
      // Without file IDs, a multiply-linked output cannot be distinguished safely by path alone.
      if (output.nlink > 1) return true;
      const source = realpathSync.native(file);
      const destination = realpathSync.native(path);
      return process.platform === "win32" ? source.toLowerCase() === destination.toLowerCase() : source === destination;
    });
    if (collision) return false;
    ftruncateSync(fd);
    writeFileSync(fd, content, "utf8");
    return true;
  } finally {
    closeSync(fd);
  }
}

/** Sends a separate bounded health summary after a Playwright test run. */
export default class HealthReporter implements Reporter {
  private suite?: Suite;
  private readonly options: HealthReporterOptions;
  private readonly taxonomy: ReturnType<typeof compileCategories>;
  private readonly errorPatterns: ReturnType<typeof compileErrorPatterns>;
  private readonly ceoMappings: CeoIssueMapping[];
  private readonly runnerErrors: string[] = [];
  private readonly runnerErrorsHaveMessages: boolean[] = [];
  private runnerErrorsOmitted = 0;

  /** Create a health reporter. Delivery and notification gates follow the supplied options. */
  constructor(options: HealthReporterOptions = {}) {
    validateOptions(options);
    const patterns: ErrorPattern[] = options.errorPatternsFile === undefined ? defaultErrorPatterns : readErrorPatternsFile(options.errorPatternsFile);
    this.errorPatterns = compileErrorPatterns(patterns);
    this.taxonomy = compileCategories(options.categories);
    this.ceoMappings = options.reportType === "ceo" ? loadCeoMappings(options.ceoMappingsFile) : [];
    this.options = {
      ...options,
      webhookUrl: resolveWebhookUrl(options.webhookUrl, options.webhookUrlEnv),
      webhookTimeoutMs: resolveWebhookTimeout(options.webhookTimeoutMs),
    };
  }

  printsToStdio(): boolean { return false; }

  onBegin(_config: FullConfig, suite: Suite): void { this.suite = suite; }

  onError(error: TestError): void {
    if (this.runnerErrors.length < 20) {
      const message = error.message ?? error.value;
      this.runnerErrors.push(sanitizeHealthText(message ?? "Runner error", 300, this.options.webhookUrl, this.options.sanitizeText));
      this.runnerErrorsHaveMessages.push(typeof message === "string" && Boolean(message.trim()));
    } else {
      this.runnerErrorsOmitted += 1;
    }
  }

  async onEnd(result: FullResult): Promise<void> {
    try {
      await this.report(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Health report failed";
      console.error(`Health reporter failed: ${sanitizeHealthText(message, 300, this.options.webhookUrl, this.options.sanitizeText)}`);
    }
  }

  private shouldCollectReport(result: FullResult): boolean {
    if (this.options.enabled === false) return false;
    if (!this.suite && this.runnerErrors.length === 0 && result.status === "passed") return false;
    if (this.suite && this.options.shouldRun && !this.options.shouldRun(this.suite)) return false;
    return true;
  }

  private hasReportableSignals(summary: ReturnType<typeof aggregateHealth>): boolean {
    return summary.categories.length > 0 || summary.passedWithSignals > 0 || summary.recoveredWithSignals > 0 ||
      summary.flakyWithFinalSignals > 0 || summary.previousAttemptsWithSignals > 0;
  }

  private shouldSendSummary(summary: ReturnType<typeof aggregateHealth>, result: FullResult): boolean {
    const total = Object.values(summary.outcomes).reduce((sum, count) => sum + count, 0);
    const runFailed = result.status !== "passed" || this.runnerErrors.length > 0;
    if (total === 0 && !runFailed && !this.options.reportOnEmpty) return false;
    if (!runFailed && summary.outcomes.unexpected === 0 && this.options.notifyOnSuccess === false) return false;
    return runFailed || summary.outcomes.unexpected > 0 || this.hasReportableSignals(summary) ||
      (total === 0 && this.options.reportOnEmpty === true);
  }

  private runContext(result: FullResult): HealthRunContext {
    return {
      status: result.status, duration: result.duration, errors: this.runnerErrors,
      errorsHaveMessages: this.runnerErrorsHaveMessages,
      errorsOmitted: this.runnerErrorsOmitted, errorsSanitized: true,
    };
  }

  private buildMessage(
    summary: ReturnType<typeof aggregateHealth>,
    context: HealthRunContext,
    groups?: CeoReportGroup[]
  ): string {
    return this.options.reportType === "ceo"
      ? buildCeoHealthMessage(summary, this.options, context, this.ceoMappings, this.options.webhookUrl, groups)
      : buildHealthMessage(summary, this.options, context, this.options.webhookUrl);
  }

  // Written on every CEO run, including clean ones, so entries from earlier runs do not linger.
  private writeUnmappedFile(
    summary: ReturnType<typeof aggregateHealth>,
    context: HealthRunContext,
    groups?: CeoReportGroup[]
  ): void {
    const file = this.options.ceoUnmappedFile;
    if (this.options.reportType !== "ceo" || file === undefined) return;
    try {
      const report = buildCeoUnmappedReport(summary, this.options, context, this.ceoMappings, this.options.webhookUrl, groups);
      if (!writeSidecarUnlessMappings(resolve(file), `${JSON.stringify(report, null, 2)}\n`, this.options.ceoMappingsFile)) {
        console.error("Health reporter skipped the CEO uncategorized errors file because it may refer to a CEO mappings file.");
        return;
      }
      const count = report.uncategorized.length;
      if (!this.options.quiet && count > 0) {
        console.log(`CEO report: ${count} uncategorized error group${count === 1 ? "" : "s"} written to ${file}`);
      }
    } catch (error) {
      const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
      const reason = typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? ` (${code})` : "";
      console.error(`Health reporter could not write the CEO uncategorized errors file${reason}.`);
    }
  }

  private async report(result: FullResult): Promise<void> {
    if (!this.shouldCollectReport(result)) return;
    const suite = this.suite ?? { allTests: () => [] } as unknown as Suite;
    const summary = aggregateHealth(suite, this.taxonomy, this.options.annotationPrefix, this.errorPatterns);
    const context = this.runContext(result);
    const groups = this.options.reportType === "ceo"
      ? collectCeoReportGroups(summary, this.options, context, this.ceoMappings, this.options.webhookUrl)
      : undefined;
    this.writeUnmappedFile(summary, context, groups);
    if (!this.shouldSendSummary(summary, result)) return;
    const body = this.buildMessage(summary, context, groups);
    if (!this.options.quiet) console.log(`Test Run Health: ${summary.outcomes.unexpected} failed; ${summary.assessments.undetermined} undetermined.`);
    if (this.options.debug) console.log(body);
    if (!this.options.webhookUrl) {
      console.error("No webhook URL provided for health reporter");
      return;
    }
    await sendWebhookMessage(this.options.webhookUrl, body, this.options);
  }
}