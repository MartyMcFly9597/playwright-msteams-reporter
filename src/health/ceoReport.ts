import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { TestCase } from "@playwright/test/reporter";
import { redactWebhookUrl } from "../utils/redactWebhookUrl";
import type { HealthFailure, HealthSummary } from "./aggregate";
import { escapeMarkdown, sanitizeHealthText } from "./render";
import type { HealthDisplayOptions, HealthRunContext } from "./render";

interface CeoIssueMappingFields {
  id: string;
  errorGroupKeys?: string[];
  label: string;
  action: string;
}

export type CeoIssueMapping = CeoIssueMappingFields & (
  | { match: string[]; rootCause: string; impact?: string }
  | { match: string[]; rootCause?: string; impact: string }
  | { match?: string[]; errorGroupKeys: string[]; rootCause: string; impact?: string }
  | { match?: string[]; errorGroupKeys: string[]; rootCause?: string; impact: string }
);

export interface NormalizedCeoIssueMapping extends CeoIssueMappingFields {
  match: string[];
  rootCause: string;
}

export interface CeoDisplayOptions extends HealthDisplayOptions {
  /** Error-group rows shown before the "Show all" toggle. Defaults to 7; valid range is 1 to 100. */
  ceoVisibleRows?: number;
}

export interface CeoUnmappedReport {
  instructions: string;
  uncategorized: { count: number; error: string; examples: string[]; rule: NormalizedCeoIssueMapping }[];
}

interface CeoIssueMappingOverride extends Partial<NormalizedCeoIssueMapping> {
  id: string;
  enabled?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const maxMappingFileBytes = 1024 * 1024;
const maxLiteralMatchTerms = 10_000;
const optionalText = (value: unknown, limit: number): value is string | undefined =>
  value === undefined || (typeof value === "string" && value.trim() !== "" && value.length <= limit);
const isComplete = (rule: CeoIssueMappingOverride): boolean =>
  (rule.match !== undefined || rule.errorGroupKeys !== undefined) &&
  rule.label !== undefined && rule.rootCause !== undefined && rule.action !== undefined;

function validateRule(rule: unknown): CeoIssueMappingOverride {
  if (!isRecord(rule) || typeof rule.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(rule.id) ||
      (rule.enabled !== undefined && typeof rule.enabled !== "boolean")) {
    throw new Error("Invalid CEO mapping configuration");
  }
  if (rule.enabled === false) return { id: rule.id, enabled: false };
  const { match, errorGroupKeys, label, rootCause, impact, action } = rule;
  if ((match !== undefined && (!Array.isArray(match) || match.length > 50 ||
      match.some(value => typeof value !== "string" || !value.trim() || value.length > 200))) ||
      (errorGroupKeys !== undefined && (!Array.isArray(errorGroupKeys) || errorGroupKeys.length === 0 ||
      errorGroupKeys.length > 50 || errorGroupKeys.some(value =>
        typeof value !== "string" || !value.trim() || value.length > 200))) ||
      (match !== undefined && match.length === 0 && errorGroupKeys === undefined) ||
      !optionalText(label, 160) || !optionalText(rootCause, 500) || !optionalText(impact, 500) || !optionalText(action, 500)) {
    throw new Error("Invalid CEO mapping configuration");
  }
  // `impact` is the earlier name of `rootCause`; normalizing it lets an `impact` override replace a built-in root cause.
  const cause = rootCause ?? impact;
  return {
    id: rule.id,
    ...(match !== undefined ? { match: [...match] as string[] } : {}),
    ...(errorGroupKeys !== undefined ? { errorGroupKeys: [...errorGroupKeys] as string[] } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(cause !== undefined ? { rootCause: cause } : {}),
    ...(action !== undefined ? { action } : {}),
  };
}

export function resolveCeoMappingsPath(filePath?: string): string {
  return filePath ? resolve(filePath) : resolve(__dirname, "../../ceo-report-mappings.json");
}

function readDefaultMappings(): NormalizedCeoIssueMapping[] {
  try {
    const document: unknown = JSON.parse(readFileSync(resolveCeoMappingsPath(), "utf8"));
    if (!isRecord(document) || !Array.isArray(document.rules)) throw new Error("Invalid built-in CEO mappings");
    const rules = document.rules.map(validateRule);
    if (rules.some(rule => rule.enabled === false || !isComplete(rule)) || new Set(rules.map(rule => rule.id)).size !== rules.length) {
      throw new Error("Invalid built-in CEO mappings");
    }
    return rules as NormalizedCeoIssueMapping[];
  } catch {
    throw new Error("Unable to load built-in CEO mappings");
  }
}

export const defaultCeoMappings = readDefaultMappings();

export function loadCeoMappings(filePath?: string): NormalizedCeoIssueMapping[] {
  const mappings = new Map(defaultCeoMappings.map(rule => [rule.id, {
    ...rule, match: [...rule.match], ...(rule.errorGroupKeys ? { errorGroupKeys: [...rule.errorGroupKeys] } : {}),
  }]));
  if (!filePath) return [...mappings.values()];

  const resolvedPath = resolveCeoMappingsPath(filePath);
  let fileSize: number;
  try {
    fileSize = statSync(resolvedPath).size;
  } catch {
    throw new Error("Unable to load CEO mapping configuration");
  }
  if (fileSize > maxMappingFileBytes) {
    throw new Error("CEO mapping configuration exceeds 1 MiB");
  }
  let content: string;
  try {
    content = readFileSync(resolvedPath, "utf8");
  } catch {
    throw new Error("Unable to load CEO mapping configuration");
  }
  if (Buffer.byteLength(content, "utf8") > maxMappingFileBytes) {
    throw new Error("CEO mapping configuration exceeds 1 MiB");
  }
  let document: unknown;
  try {
    document = JSON.parse(content);
  } catch {
    throw new Error("Unable to load CEO mapping configuration");
  }
  if (!isRecord(document) || !Array.isArray(document.rules)) {
    throw new Error("Invalid CEO mapping configuration");
  }

  const seen = new Set<string>();
  let literalMatchTerms = 0;
  for (const value of document.rules) {
    const rule = validateRule(value);
    if (rule.errorGroupKeys === undefined) {
      literalMatchTerms += rule.match?.length ?? 0;
      if (literalMatchTerms > maxLiteralMatchTerms) {
        throw new Error("CEO mapping configuration exceeds 10,000 literal match terms");
      }
    }
    if (seen.has(rule.id)) throw new Error("Invalid CEO mapping configuration");
    seen.add(rule.id);
    if (rule.enabled === false) {
      if (!mappings.delete(rule.id)) throw new Error("Invalid CEO mapping configuration");
      continue;
    }
    const existing = mappings.get(rule.id);
    if (!existing && !isComplete(rule)) throw new Error("Invalid CEO mapping configuration");
    mappings.set(rule.id, {
      ...existing,
      ...rule,
      match: [...(rule.match ?? existing?.match ?? [])],
      ...(rule.errorGroupKeys !== undefined
        ? { errorGroupKeys: [...rule.errorGroupKeys] }
        : existing?.errorGroupKeys ? { errorGroupKeys: [...existing.errorGroupKeys] } : {}),
    } as NormalizedCeoIssueMapping);
  }
  return [...mappings.values()];
}

type CleanText = (value: string, limit?: number, escapeMarkdownText?: boolean) => string;
type CardElement = Record<string, unknown>;

interface ErrorName {
  name: string;
}

interface IssueRow {
  label: string;
  rootCause: string;
  action: string;
  count: number;
}

export interface CeoReportGroup extends IssueRow {
  key: string;
  uncategorized?: { error: string; examples: string[] };
}

type IssueGroup = CeoReportGroup;

const notCategorized = "Not yet categorized";
const reviewTestReport = "Review the detailed test report.";
const reviewRunLog = "Review the test run log.";
const missingMessage = "Failed without an error message";
const missingMessageCause = "Unknown; no error message was reported.";
const missingMessageKey = "missing:no-error-message";
const runErrorExample = "(test run error)";

const cleaner = (options: HealthDisplayOptions, webhookUrl?: string): CleanText =>
  (value, limit = 300, escapeMarkdownText = false) =>
    sanitizeHealthText(value, limit, webhookUrl, options.sanitizeText, escapeMarkdownText);

// Clips by UTF-16 units, as mapping validation counts them, without splitting a surrogate pair.
function clipUnits(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const code = value.charCodeAt(limit - 1);
  return value.slice(0, code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit);
}

const clipText = (value: string, limit: number): string =>
  value.length <= limit ? value : `${clipUnits(value, limit - 1).trimEnd()}\u2026`;

const firstLine = (text: string): string => text.split("\n").map(line => line.trim()).find(Boolean) ?? "";
const meaningfulDiagnostic = (text: string): string =>
  text.replace(/^\s*(?:[A-Za-z]*Error:\s*)+/i, "").trim();

const playwrightCall = String.raw`(?:locator|page|frame|frameLocator|elementHandle|browserContext|browser|keyboard|mouse|apiRequestContext|request|response|route)\.\w+`;
const leadingNoise = /^(?:\s|\w*Error:|[\u00B7\u2022\u2190-\u2BFF\uFE0F\u200D*:!>-]|[\uD83C-\uD83E][\uDC00-\uDFFF])+/;
const stepPattern = new RegExp(String.raw`^(.{3,}?):\s+(?=${playwrightCall}|expect(?:\.(?:soft|poll))?\(|Timeout \d|Timed out \d|\w*Error:|net::ERR_|Target page|Test timeout)`);
const callPattern = new RegExp(String.raw`^(?:${playwrightCall}|expect(?:\.\w+)?)$`);
const assertionNames = new Map([
  ["toBeVisible", "Expected page element was not visible"],
  ["not.toBeHidden", "Expected page element was not visible"],
  ["not.toBeVisible", "Page element was unexpectedly visible"],
  ["toBeHidden", "Page element was unexpectedly visible"],
  ["toHaveText", "Page showed unexpected text"],
  ["toContainText", "Page showed unexpected text"],
  ["toHaveURL", "Page was at an unexpected address"],
  ["toHaveTitle", "Page had an unexpected title"],
]);

function timeoutName(method: string): string {
  if (/^(?:waitFor|waitForSelector)$/.test(method)) return "Page element did not appear in time";
  if (/^(?:click|dblclick|tap|check|uncheck|hover)$/.test(method)) return "Could not interact with a page element in time";
  if (/^(?:fill|type|press|pressSequentially|selectOption|setInputFiles)$/.test(method)) return "Could not enter data into a page element in time";
  if (/^(?:goto|reload|waitForURL|waitForNavigation|waitForLoadState)$/.test(method)) return "Page did not load in time";
  if (/^(?:waitForResponse|waitForRequest)$/.test(method)) return "Expected network activity did not happen in time";
  return "Page action timed out";
}

function plainName(text: string): ErrorName | undefined {
  if (/\bTest timeout of \d+ms exceeded/i.test(text)) return { name: "Test timed out" };
  const assertion = /expect(?:\.soft|\.poll)?\((\w+)\)\.(not\.)?(\w+)\(/.exec(text);
  if (assertion) {
    const [, subject, negation = "", matcher] = assertion;
    const name = subject === "received" || subject === "value" ? "Value check failed"
      : assertionNames.get(negation + matcher) ?? `Check failed (${negation}${matcher})`;
    return { name };
  }
  const timeout = /^(locator|page|frame)\.(\w+): Timeout\b/.exec(text);
  if (timeout) return { name: timeoutName(timeout[2]) };
  const network = /net::(ERR_[A-Z0-9_]+)/.exec(text);
  if (network) return { name: `Page could not be reached (net::${network[1]})` };
  if (/\b(?:(?:page|context|browser(?:\s?context)?|target) has been closed|target closed|browser has disconnected)\b/i.test(text)) {
    return { name: "Browser closed unexpectedly" };
  }
  if (/strict mode violation/i.test(text)) return { name: "More than one page element matched" };
  return undefined;
}

function describedName(text: string): ErrorName {
  const name = text.replace(/[\s.:;,]+$/, "") || text;
  return { name };
}

function nameError(line: string): ErrorName {
  const text = line.replace(leadingNoise, "") || line;
  const step = stepPattern.exec(text)?.[1];
  if (step && !callPattern.test(step)) return describedName(step);
  return plainName(text) ?? describedName(text);
}

function testLabel(test: TestCase, options: HealthDisplayOptions, clean: CleanText): string {
  let label = test.titlePath().filter(Boolean).join(" > ");
  if (options.testLabel) {
    try {
      const custom = options.testLabel(test);
      if (typeof custom === "string") label = custom;
    } catch { /* Use the Playwright title path. */ }
  }
  return clean(label || "Unnamed test", 300, false);
}

function failureSource(
  failure: HealthFailure,
  label: string,
  diagnostic: string,
  clean: CleanText,
  includeLabel = true
): string {
  const signals = failure.signalKinds?.join(" ") ?? "";
  return [...(includeLabel ? [label] : []), diagnostic, clean(signals, 500, false),
    ...failure.categories.map(category => clean(category, 120, false))]
    .filter(Boolean).join("\n").toLowerCase();
}

function collectGroups(
  summary: HealthSummary,
  options: HealthDisplayOptions,
  context: HealthRunContext,
  mappings: NormalizedCeoIssueMapping[],
  clean: CleanText
): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  const addTo = (key: string, create: () => Omit<IssueGroup, "key" | "count">): IssueGroup => {
    const group = groups.get(key) ?? { key, count: 0, ...create() };
    group.count += 1;
    groups.set(key, group);
    return group;
  };
  const categorize = (source: string, text: string, example: string, fromTest: boolean): void => {
    const rawLine = firstLine(text);
    const normalizedText = meaningfulDiagnostic(text);
    const line = firstLine(normalizedText);
    const named = normalizedText ? nameError(line) : { name: missingMessage };
    const hasMessage = Boolean(normalizedText);
    const key = hasMessage
      ? `error:${clipUnits(named.name.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " "), 100)}`
      : missingMessageKey;
    const label = clipText(named.name, 100);
    const mapping = mappings.find(rule => rule.errorGroupKeys !== undefined
      ? rule.errorGroupKeys.includes(key)
      : rule.match.some(term => source.includes(term.toLowerCase())));
    if (mapping) {
      addTo(`rule:${mapping.id}`, () => ({
        label: mapping.errorGroupKeys !== undefined && mapping.label === label
          ? label : clean(mapping.label, 160, false),
        rootCause: clean(mapping.rootCause, 500, false),
        action: clean(mapping.action, 500, false),
      }));
      return;
    }
    const group = addTo(key, () => ({
      label,
      rootCause: hasMessage ? notCategorized : missingMessageCause,
      action: reviewRunLog,
      ...(hasMessage ? { uncategorized: { error: clipText(rawLine, 300), examples: [] } } : {}),
    }));
    if (fromTest) group.action = reviewTestReport;
    const details = group.uncategorized;
    if (!details) return;
    if (details.examples.length < 3 && !details.examples.includes(example)) details.examples.push(example);
  };

  for (const failure of summary.failures) {
    // An unexpected outcome whose final attempt passed is an unexpected pass, not a failure to categorize.
    if (failure.result?.status === "passed") {
      addTo("unexpected:passed", () => ({
        label: "Unexpected passes",
        rootCause: "Tests marked as expected to fail passed.",
        action: "Review whether the expected failure is still correct.",
      }));
      continue;
    }
    const label = testLabel(failure.test, options, clean);
    const error = failure.result?.errors?.[0];
    const diagnostic = clean(error?.message ?? error?.value ?? "", 1200, false);
    const hasMessage = Boolean(meaningfulDiagnostic(diagnostic));
    categorize(failureSource(failure, label, hasMessage ? diagnostic : "", clean, hasMessage),
      diagnostic, label, true);
  }
  for (const [index, error] of context.errors.entries()) {
    if (context.errorsHaveMessages?.[index] === false) {
      categorize("", "", runErrorExample, false);
      continue;
    }
    // Stored runner errors are already sanitized and Markdown-escaped; unescape them instead of sanitizing twice.
    const text = context.errorsSanitized ? error.replace(/\\([\s\S])/g, "$1") : clean(error, 300, false);
    categorize(meaningfulDiagnostic(text) ? text.toLowerCase() : "", text, runErrorExample, false);
  }
  const omitted = context.errorsOmitted ?? 0;
  if (omitted > 0) {
    groups.set("run:omitted", {
      key: "run:omitted",
      label: "Run errors not recorded",
      rootCause: "The run reported more errors than the reporter keeps.",
      action: reviewRunLog,
      count: omitted,
    });
  }
  return [...groups.values()].sort((left, right) => right.count - left.count ||
    left.label.localeCompare(right.label, "en") || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

export function collectCeoReportGroups(
  summary: HealthSummary,
  options: HealthDisplayOptions,
  context: HealthRunContext,
  mappings: CeoIssueMapping[],
  webhookUrl?: string
): CeoReportGroup[] {
  return collectGroups(summary, options, context, normalizeMappings(mappings), cleaner(options, webhookUrl));
}

function normalizeMappings(mappings: CeoIssueMapping[]): NormalizedCeoIssueMapping[] {
  return mappings.map(rule => {
    const rootCause = rule.rootCause ?? rule.impact;
    if (rootCause === undefined || (!rule.match && !rule.errorGroupKeys?.length) ||
        (rule.match?.length === 0 && !rule.errorGroupKeys?.length)) {
      throw new Error("Invalid CEO mapping configuration");
    }
    return {
      id: rule.id,
      match: [...(rule.match ?? [])],
      ...(rule.errorGroupKeys ? { errorGroupKeys: [...rule.errorGroupKeys] } : {}),
      label: rule.label,
      rootCause,
      action: rule.action,
    };
  });
}

function rowsFor(groups: IssueGroup[], listed: number): IssueRow[] {
  const rest = groups.slice(listed);
  if (!rest.length) return groups;
  return [...groups.slice(0, listed), {
    label: "Other errors",
    rootCause: `${rest.length} more error group${rest.length === 1 ? "" : "s"}.`,
    action: reviewTestReport,
    count: rest.reduce((sum, group) => sum + group.count, 0),
  }];
}

function tableRow(texts: string[], header = false): CardElement {
  return {
    type: "TableRow",
    cells: texts.map(text => ({
      type: "TableCell",
      items: [{ type: "TextBlock", text, wrap: true, ...(header ? { weight: "Bolder" } : {}) }],
    })),
  };
}

function groupRow(row: IssueRow): CardElement {
  const suffix = ` \\(${row.count}\\)`;
  const withCount = (text: string) => escapeMarkdown(text.replace(/\{count\}/g, String(row.count)));
  return tableRow([`${escapeMarkdown(clipText(row.label, 160 - suffix.length))}${suffix}`, withCount(row.rootCause), withCount(row.action)]);
}

const tableColumns = [{ width: 2 }, { width: 3 }, { width: 3 }];
const toggleTargets = ["ceo-more-rows", "ceo-show-more", "ceo-show-less"];

function tableElements(rows: IssueRow[], visibleRows: number): CardElement[] {
  if (!rows.length) return [];
  const table = (tableRows: CardElement[], firstRowAsHeader: boolean): CardElement =>
    ({ type: "Table", columns: tableColumns, firstRowAsHeader, rows: tableRows });
  const visible = table([tableRow(["Error group", "Root cause", "Follow-up action"], true), ...rows.slice(0, visibleRows).map(row => groupRow(row))], true);
  if (rows.length <= visibleRows) return [visible];
  const toggle = (id: string, title: string, isVisible: boolean): CardElement => ({
    type: "ActionSet",
    id,
    ...(isVisible ? {} : { isVisible: false }),
    actions: [{ type: "Action.ToggleVisibility", title, targetElements: toggleTargets }],
  });
  return [
    visible,
    { type: "Container", id: "ceo-more-rows", isVisible: false, spacing: "None", items: [table(rows.slice(visibleRows).map(row => groupRow(row)), false)] },
    toggle("ceo-show-more", `Show all ${rows.length} rows`, true),
    toggle("ceo-show-less", "Show fewer", false),
  ];
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${remainingSeconds}s`;
  return `${remainingSeconds}s`;
}

function resultActions(options: HealthDisplayOptions, webhookUrl?: string): CardElement[] {
  const value = typeof options.linkToResultsUrl === "function" ? options.linkToResultsUrl() : options.linkToResultsUrl;
  if (typeof value !== "string" || !value || value.length > 2000) return [];
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        redactWebhookUrl(value, webhookUrl) !== value || redactWebhookUrl(url.href, webhookUrl) !== url.href) return [];
    if (options.resultsLinkPolicy !== "preserve") { url.search = ""; url.hash = ""; }
    if (url.href.length > 2000) return [];
    return [{ type: "Action.OpenUrl", title: sanitizeHealthText(options.linkToResultsText ?? "View test results", 100, webhookUrl, options.sanitizeText), url: url.href }];
  } catch {
    return [];
  }
}

function overviewEntries(summary: HealthSummary, options: HealthDisplayOptions, context: HealthRunContext, groupCount: number, clean: CleanText): CardElement[] {
  const total = summary.outcomes.expected + summary.outcomes.unexpected + summary.outcomes.flaky + summary.outcomes.skipped;
  const title = [options.environment, options.title ?? "Test Run Health"]
    .filter((value): value is string => Boolean(value)).map(value => clean(value, 160, true)).join(" - ");
  const hasSignalEvidence = summary.passedWithSignals > 0 || summary.recoveredWithSignals > 0 ||
    summary.flakyWithFinalSignals > 0 || summary.previousAttemptsWithSignals > 0;
  const entries: CardElement[] = [
    { type: "TextBlock", text: title, wrap: true, weight: "Bolder" },
    { type: "TextBlock", text: `${summary.outcomes.expected} expected; ${summary.outcomes.unexpected} unexpected; ${summary.outcomes.flaky} flaky; ${summary.outcomes.skipped} skipped; ${total} total. Run ${clean(context.status, 40, true)} in ${formatDuration(context.duration)}.`, wrap: true },
  ];
  if (groupCount === 0) {
    const passedCleanly = context.status === "passed" && context.errors.length === 0 && !context.errorsOmitted && !hasSignalEvidence;
    entries.push({
      type: "TextBlock",
      text: passedCleanly
        ? "No failed tests or reported issues."
        : hasSignalEvidence
          ? `Signal evidence observed: ${summary.passedWithSignals} passing, ${summary.recoveredWithSignals} recovered, ${summary.flakyWithFinalSignals} final-flaky, and ${summary.previousAttemptsWithSignals} prior-attempt test signals.`
          : "The run did not complete cleanly; review runner errors.",
      wrap: true,
      color: passedCleanly ? "good" : "attention",
    });
  }
  return entries;
}

function serializeCard(body: CardElement[], actions: CardElement[]): string {
  return JSON.stringify({
    type: "message",
    attachments: [{
      contentType: "application/vnd.microsoft.card.adaptive",
      contentUrl: null,
      content: {
        type: "AdaptiveCard",
        version: "1.6",
        $schema: "https://adaptivecards.io/schemas/adaptive-card.json",
        body,
        msteams: { width: "Full" },
        actions,
      },
    }],
  });
}

function largestFit(limit: number, attempt: (listed: number) => string | undefined): string | undefined {
  let low = 0;
  let high = limit;
  let best: string | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const serialized = attempt(middle);
    if (serialized) {
      best = serialized;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

export function buildCeoHealthMessage(
  summary: HealthSummary,
  options: CeoDisplayOptions,
  context: HealthRunContext,
  mappings: CeoIssueMapping[],
  webhookUrl?: string,
  collectedGroups?: CeoReportGroup[]
): string {
  const clean = cleaner(options, webhookUrl);
  const groups = collectedGroups ?? collectGroups(summary, options, context, normalizeMappings(mappings), clean);
  const overview = overviewEntries(summary, options, context, groups.length, clean);
  const results = resultActions(options, webhookUrl);
  const budget = options.maxPayloadBytes ?? 26000;
  const visibleRows = options.ceoVisibleRows ?? 7;
  const fitting = (body: CardElement[], actions: CardElement[]): string | undefined => {
    const serialized = serializeCard(body, actions);
    return Buffer.byteLength(serialized, "utf8") <= budget ? serialized : undefined;
  };
  const actionChoices = results.length ? [results, []] : [[]];
  // Merge the smallest groups into an "Other errors" row before dropping the results link.
  for (const actions of actionChoices) {
    const attempt = (listed: number) => fitting([...overview, ...tableElements(rowsFor(groups, listed), visibleRows)], actions);
    const serialized = attempt(groups.length) ?? largestFit(groups.length - 1, attempt);
    if (serialized) return serialized;
  }
  if (groups.length) {
    const note = `${groups.length} error group${groups.length === 1 ? "" : "s"} omitted to fit the message size limit; totals include all failures.`;
    for (const actions of actionChoices) {
      const serialized = fitting([...overview, { type: "TextBlock", text: note, wrap: true }], actions);
      if (serialized) return serialized;
    }
  }
  throw new Error("CEO health summary exceeds payload budget");
}

const unmappedInstructions = "These error groups matched no CEO mapping rule. To categorize one, copy its rule into the rules array of your " +
  "ceoMappingsFile and replace rootCause and action with the confirmed root cause and follow-up action. Generated rules use exact " +
  "errorGroupKeys selectors, so appending them preserves separate groups; combine related groups by listing their keys in one rule. " +
  "Existing rules with match strings retain substring matching and first-match precedence. Failures without an error message get a " +
  "separate row and are not listed here.";

export function buildCeoUnmappedReport(
  summary: HealthSummary,
  options: HealthDisplayOptions,
  context: HealthRunContext,
  mappings: CeoIssueMapping[],
  webhookUrl?: string,
  collectedGroups?: CeoReportGroup[]
): CeoUnmappedReport {
  const groups = collectedGroups ?? collectGroups(summary, options, context, normalizeMappings(mappings), cleaner(options, webhookUrl));
  // Built-in ids stay reserved even when disabled, so a pasted stub never collides with an override entry.
  const used = new Set([...defaultCeoMappings, ...normalizeMappings(mappings)].map(rule => rule.id.toLowerCase()));
  const nextSuffix = new Map<string, number>();
  const uncategorized = groups.flatMap(group => {
    const details = group.uncategorized;
    if (!details) return [];
    const base = group.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 60).replace(/-+$/, "") || "error";
    let id = base;
    if (used.has(id)) {
      let suffix = nextSuffix.get(base) ?? 2;
      do { id = `${base}-${suffix++}`; } while (used.has(id));
      nextSuffix.set(base, suffix);
    }
    used.add(id);
    return [{
      count: group.count,
      error: details.error,
      examples: details.examples,
      rule: {
        id,
        match: [],
        errorGroupKeys: [group.key],
        label: group.label,
        rootCause: notCategorized,
        action: group.action,
      },
    }];
  });
  return {
    instructions: unmappedInstructions,
    uncategorized,
  };
}
