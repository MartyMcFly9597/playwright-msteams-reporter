import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FullConfig, FullResult, Suite } from "@playwright/test/reporter";
import * as ceoReport from "./health/ceoReport";
import HealthReporter from "./healthReporter";

describe("optional health reporter", () => {
  const originalFetch = global.fetch;
  const webhookUrl = "https://acme.example/webhook?sig=secret";
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation();
    jest.spyOn(console, "error").mockImplementation();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, text: async () => "1" });
  });
  afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });
  const suite = (outcome: string, kinds: string[] = []) => ({ allTests: () => [{
    id: "example", titlePath: () => ["ACME", "example"], outcome: () => outcome,
    results: [{ status: outcome === "unexpected" ? "failed" : "passed",
      annotations: kinds.map(kind => ({ type: `env-signal:${kind}` })), errors: [] }],
  }] }) as unknown as Suite;
  const failingSuite = (message: string) => ({ allTests: () => [{
    id: "failing", titlePath: () => ["ACME", "failing"], outcome: () => "unexpected",
    results: [{ status: "failed", annotations: [], errors: [{ message }] }],
  }] }) as unknown as Suite;
  const result = { status: "passed", duration: 1000 } as FullResult;
  const withTempDir = async (run: (directory: string) => Promise<void>) => {
    const directory = mkdtempSync(join(tmpdir(), "health-reporter-"));
    try {
      await run(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  it.each(["msteams", "powerautomate"] as const)("sends a separate inconclusive failure report for %s", async (webhookType) => {
    const reporter = new HealthReporter({ webhookUrl, webhookType, quiet: true });
    reporter.onBegin({} as FullConfig, suite("unexpected"));
    await reporter.onEnd({ ...result, status: "failed" });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(webhookUrl, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const request = jest.mocked(global.fetch).mock.calls[0][1];
    expect(String(request?.body)).toContain("Cause undetermined");
    expect(String(request?.body)).not.toContain("sig=secret");
    expect(console.log).not.toHaveBeenCalled();
    expect(reporter.printsToStdio()).toBe(false);
    expect("onStdOut" in reporter).toBe(false);
  });

  it("does not post a clean signal-free run", async () => {
    const reporter = new HealthReporter({ webhookUrl });
    reporter.onBegin({} as FullConfig, suite("expected"));
    await reporter.onEnd(result);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("keeps the developer report as the default style", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true });
    reporter.onBegin({} as FullConfig, suite("unexpected"));
    await reporter.onEnd({ ...result, status: "failed" });
    const body = String(jest.mocked(global.fetch).mock.calls[0][1]?.body);
    expect(body).toContain("Cause undetermined");
    expect(body).not.toContain("Next:");
  });

  it("sends the CEO error-group table from the live test results", async () => {
    const reporter = new HealthReporter({ webhookUrl, reportType: "ceo", environment: "QA", title: "Smoke", quiet: true });
    reporter.onBegin({} as FullConfig, suite("unexpected", ["sso-auth"]));
    await reporter.onEnd({ ...result, status: "failed" });
    const texts: string[] = [];
    JSON.parse(jest.mocked(global.fetch).mock.calls[0][1]?.body as string, (key, value) => {
      if (key === "text" && typeof value === "string") texts.push(value);
      return value;
    });
    expect(texts).toContain("QA - Smoke");
    expect(texts).toContain("Authentication/access issues \\(1\\)");
    expect(texts).toContain("Review identity-provider and gateway access policies.");
  });

  it("rewrites the CEO uncategorized errors file on every run", async () => {
    await withTempDir(async directory => {
      const file = join(directory, "reports", "nested", "ceo-unmapped.json");
      const reporter = new HealthReporter({ webhookUrl, reportType: "ceo", ceoUnmappedFile: file });
      reporter.onBegin({} as FullConfig, failingSuite("Error: Failed to open settings"));
      await reporter.onEnd({ ...result, status: "failed" });
      const report = JSON.parse(readFileSync(file, "utf8"));
      expect(report.instructions).toContain("ceoMappingsFile");
      expect(report.uncategorized).toEqual([{
        count: 1, error: "Error: Failed to open settings", examples: ["ACME > failing"],
        rule: {
          id: "failed-to-open-settings", match: [], errorGroupKeys: ["error:failed to open settings"], label: "Failed to open settings",
          rootCause: "Not yet categorized", action: "Review the detailed test report.",
        },
      }]);
      expect(console.log).toHaveBeenCalledWith(`CEO report: 1 uncategorized error group written to ${file}`);
      expect(global.fetch).toHaveBeenCalledTimes(1);

      const clean = new HealthReporter({ webhookUrl, reportType: "ceo", ceoUnmappedFile: file, quiet: true });
      clean.onBegin({} as FullConfig, suite("expected"));
      await clean.onEnd(result);
      expect(JSON.parse(readFileSync(file, "utf8")).uncategorized).toEqual([]);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  it("uses one CEO classification for the card and uncategorized sidecar", async () => {
    await withTempDir(async directory => {
      let sanitizedDiagnostics = 0;
      const file = join(directory, "ceo-unmapped.json");
      const reporter = new HealthReporter({
        webhookUrl, reportType: "ceo", ceoUnmappedFile: file, quiet: true,
        sanitizeText: value => value === "Error: unstable"
          ? `Failure ${++sanitizedDiagnostics}` : value,
      });
      reporter.onBegin({} as FullConfig, failingSuite("Error: unstable"));

      await reporter.onEnd({ ...result, status: "failed" });

      const sidecar = JSON.parse(readFileSync(file, "utf8"));
      const card = JSON.parse(jest.mocked(global.fetch).mock.calls[0][1]?.body as string);
      const texts: string[] = [];
      JSON.stringify(card, (key, value) => {
        if (key === "text" && typeof value === "string") texts.push(value);
        return value;
      });
      expect(sidecar.uncategorized[0].rule.errorGroupKeys).toEqual(["error:failure #"]);
      expect(texts).toContain("Failure 1 \\(1\\)");
      expect(sanitizedDiagnostics).toBe(1);
    });
  });

  it.each([
    "same path", "hard link", "linked directory", ...(process.platform === "win32" ? [] : ["file symlink"]),
  ])("does not overwrite mappings via a %s", async kind => {
    await withTempDir(async directory => {
      const source = join(directory, "config");
      mkdirSync(source);
      const mappingsFile = join(source, "rules.json");
      const original = JSON.stringify({ rules: [{
        id: "synthetic-rule", match: ["synthetic"], label: "Synthetic", rootCause: "Synthetic cause.", action: "Review.",
      }] });
      writeFileSync(mappingsFile, original);
      let sidecarFile = mappingsFile;
      if (kind === "linked directory") {
        const alias = join(directory, "alias");
        symlinkSync(source, alias, process.platform === "win32" ? "junction" : "dir");
        sidecarFile = join(alias, "rules.json");
      } else if (kind !== "same path") {
        sidecarFile = join(directory, "sidecar.json");
        if (kind === "hard link") linkSync(mappingsFile, sidecarFile);
        else symlinkSync(mappingsFile, sidecarFile, "file");
      }
      const reporter = new HealthReporter({
        webhookUrl, reportType: "ceo", ceoMappingsFile: mappingsFile, ceoUnmappedFile: sidecarFile, quiet: true,
      });
      reporter.onBegin({} as FullConfig, failingSuite("Error: Unmapped failure"));

      await reporter.onEnd({ ...result, status: "failed" });

      expect(readFileSync(mappingsFile, "utf8")).toBe(original);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("may refer to a CEO mappings file"));
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  it("protects the bundled mappings even when custom mappings are configured", async () => {
    await withTempDir(async directory => {
      const bundled = join(directory, "bundled.json");
      const custom = join(directory, "custom.json");
      const original = '{"rules":[]}';
      writeFileSync(bundled, original);
      writeFileSync(custom, original);
      // Use a disposable stand-in; a failing test must never write to the package's real mappings.
      jest.spyOn(ceoReport, "resolveCeoMappingsPath").mockImplementation((path = bundled) => path);
      const reporter = new HealthReporter({
        webhookUrl, reportType: "ceo", ceoMappingsFile: custom, ceoUnmappedFile: bundled, quiet: true,
      });
      reporter.onBegin({} as FullConfig, suite("expected"));
      await reporter.onEnd(result);

      expect(readFileSync(bundled, "utf8")).toBe(original);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("may refer to a CEO mappings file"));
    });
  });

  it("classifies an empty onError as missing for CEO output and keeps the developer fallback", async () => {
    await withTempDir(async directory => {
      const file = join(directory, "ceo-unmapped.json");
      const reporter = new HealthReporter({ webhookUrl, reportType: "ceo", ceoUnmappedFile: file, quiet: true });
      reporter.onBegin({} as FullConfig, { allTests: () => [] } as unknown as Suite);
      reporter.onError({});

      await reporter.onEnd({ ...result, status: "failed" });

      const card = String(jest.mocked(global.fetch).mock.calls[0][1]?.body);
      expect(card).toContain("Failed without an error message");
      expect(card).not.toContain("Runner error");
      expect(JSON.parse(readFileSync(file, "utf8")).uncategorized).toEqual([]);

      jest.mocked(global.fetch).mockClear();
      const developer = new HealthReporter({ webhookUrl, quiet: true });
      developer.onBegin({} as FullConfig, { allTests: () => [] } as unknown as Suite);
      developer.onError({});
      await developer.onEnd({ ...result, status: "failed" });

      expect(String(jest.mocked(global.fetch).mock.calls[0][1]?.body)).toContain("Runner error: Runner error");
    });
  });

  it("still sends the CEO card when the uncategorized errors file cannot be written", async () => {
    await withTempDir(async directory => {
      const blocker = join(directory, "blocker");
      writeFileSync(blocker, "");
      const reporter = new HealthReporter({
        webhookUrl, reportType: "ceo", ceoUnmappedFile: join(blocker, "ceo-unmapped.json"), quiet: true,
      });
      reporter.onBegin({} as FullConfig, failingSuite("Error: Failed to open settings"));
      await reporter.onEnd({ ...result, status: "failed" });
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("could not write the CEO uncategorized errors file"));
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  it("reports signal evidence on the final successful flaky attempt", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true });
    const flakySuite = { allTests: () => [{
      id: "flaky-final-signal", titlePath: () => ["flaky-final-signal"], outcome: () => "flaky", expectedStatus: "passed",
      results: [
        { status: "failed", annotations: [], errors: [] },
        { status: "passed", annotations: [{ type: "env-signal:http-5xx" }], errors: [] },
      ],
    }] } as unknown as Suite;
    reporter.onBegin({} as FullConfig, flakySuite);
    await reporter.onEnd(result);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const body = String(jest.mocked(global.fetch).mock.calls[0][1]?.body);
    expect(body).toContain("Recovered flaky tests with signal evidence: 1");
  });

  it("reports final signals on flaky tests without labeling them recovered", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true });
    reporter.onBegin({} as FullConfig, { allTests: () => [{
      id: "flaky-final-failed", titlePath: () => ["flaky-final-failed"], outcome: () => "flaky", expectedStatus: "passed",
      results: [
        { status: "passed", annotations: [], errors: [] },
        { status: "failed", annotations: [{ type: "env-signal:http-5xx" }], errors: [] },
      ],
    }] } as unknown as Suite);
    await reporter.onEnd(result);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const body = String(jest.mocked(global.fetch).mock.calls[0][1]?.body);
    expect(body).toContain("Flaky tests with final-attempt signals: 1");
    expect(body).not.toContain("Recovered flaky tests with signal evidence: 1");
  });

  it("does not post a clean run containing only known noise", async () => {
    const reporter = new HealthReporter({
      webhookUrl,
      categories: [{ name: "Ambient", kinds: ["ambient"], noise: true }],
    });
    reporter.onBegin({} as FullConfig, suite("expected", ["ambient"]));
    await reporter.onEnd(result);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("allows signal-carrying all-pass reports to be disabled independently", async () => {
    const reporter = new HealthReporter({ webhookUrl, notifyOnSuccess: false });
    reporter.onBegin({} as FullConfig, suite("expected", ["page-error"]));
    await reporter.onEnd(result);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("reports runner errors without failed tests and explicitly enabled empty runs", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true });
    reporter.onBegin({} as FullConfig, { allTests: () => [] } as unknown as Suite);
    reporter.onError({ message: "ACME worker startup failed" });
    await reporter.onEnd({ ...result, status: "failed" });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    jest.mocked(global.fetch).mockClear();
    const empty = new HealthReporter({ webhookUrl, reportOnEmpty: true });
    empty.onBegin({} as FullConfig, { allTests: () => [] } as unknown as Suite);
    await empty.onEnd(result);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("reports setup or collection failures received before onBegin", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true });
    reporter.onError({ message: "ACME global setup failed" });
    await reporter.onEnd({ ...result, status: "failed" });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(jest.mocked(global.fetch).mock.calls[0][1]?.body as string);
    expect(body.attachments[0].content.body.some((entry: { text?: string }) => entry.text?.includes("global setup failed"))).toBe(true);
    const texts = body.attachments[0].content.body.map((entry: { text: string }) => entry.text);
    expect(texts.some((text: string) => text.includes("No failures"))).toBe(false);
    expect(texts.some((text: string) => text.startsWith("⚠️ No failed tests, but the run did not complete cleanly (failed)"))).toBe(true);
  });

  it("includes value-only Playwright runner errors in the health card", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true });
    reporter.onBegin({} as FullConfig, { allTests: () => [] } as unknown as Suite);
    reporter.onError({ value: "backend unavailable" });
    await reporter.onEnd({ ...result, status: "failed" });
    const body = String(jest.mocked(global.fetch).mock.calls[0][1]?.body);
    expect(body).toContain("backend unavailable");
  });

  it("sanitizes and bounds runner errors when they are received", () => {
    const reporter = new HealthReporter({
      webhookUrl,
      sanitizeText: text => text.replace(/PRIVATE\[[\s\S]*?\]/g, "[redacted]"),
    });
    reporter.onError({ message: `PRIVATE[${"x".repeat(10000)}]` });
    expect((reporter as any).runnerErrors).toEqual(["\\[redacted\\]"]);
  });

  it("counts runner errors beyond the detail cap and keeps them near the summary", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true, maxPayloadBytes: 4096 });
    for (let index = 0; index < 23; index += 1) reporter.onError({ message: `Runner error ${index}` });
    await reporter.onEnd({ ...result, status: "failed" });
    const card = JSON.parse(jest.mocked(global.fetch).mock.calls[0][1]?.body as string).attachments[0].content;
    expect(card.body.some((entry: { text: string }) => entry.text === "3 additional runner errors omitted.")).toBe(true);
    expect(card.body.findIndex((entry: { text: string }) => entry.text.startsWith("Runner error:"))).toBe(4);
  });

  it("honors enabled and shouldRun gates without altering other reporters", async () => {
    for (const options of [{ enabled: false }, { shouldRun: () => false }]) {
      const reporter = new HealthReporter({ webhookUrl, ...options });
      reporter.onBegin({} as FullConfig, suite("unexpected"));
      await reporter.onEnd({ ...result, status: "failed" });
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("reports pre-onBegin errors and isolates invalid display callbacks", async () => {
    const beforeBegin = new HealthReporter({ webhookUrl, quiet: true });
    beforeBegin.onError({ message: "setup failed" });
    await beforeBegin.onEnd({ ...result, status: "failed" });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(String(jest.mocked(global.fetch).mock.calls[0][1]?.body)).toContain("setup failed");
    jest.mocked(global.fetch).mockClear();

    const invalidLabel = new HealthReporter({ webhookUrl, quiet: true, testLabel: (() => 3) as never });
    invalidLabel.onBegin({} as FullConfig, suite("unexpected"));
    await expect(invalidLabel.onEnd({ ...result, status: "failed" })).resolves.toBeUndefined();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const card = JSON.parse(jest.mocked(global.fetch).mock.calls[0][1]?.body as string).attachments[0].content;
    expect(card.body.some((entry: { text: string }) => entry.text === "ACME \\> example")).toBe(true);
  });

  it("drops an invalid results action without losing the card", async () => {
    const reporter = new HealthReporter({ webhookUrl, quiet: true, linkToResultsUrl: "relative/path" });
    reporter.onBegin({} as FullConfig, suite("unexpected"));
    await expect(reporter.onEnd({ ...result, status: "failed" })).resolves.toBeUndefined();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(jest.mocked(global.fetch).mock.calls[0][1]?.body as string).attachments[0].content.actions).toEqual([]);
  });

  it("reports throwing results-link callbacks instead of silently omitting the action", async () => {
    const reporter = new HealthReporter({
      webhookUrl,
      quiet: true,
      linkToResultsUrl: () => { throw new Error(`results callback failed ${webhookUrl}`); },
    });
    reporter.onBegin({} as FullConfig, suite("unexpected"));
    await expect(reporter.onEnd({ ...result, status: "failed" })).resolves.toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
    const diagnostic = jest.mocked(console.error).mock.calls.flat().join(" ");
    expect(diagnostic).toContain("results callback failed");
    expect(diagnostic).not.toContain("sig=secret");
  });

  it.each([
    { annotationPrefix: "" }, { reportType: "executive" }, { ceoMappingsFile: 5 },
    { ceoUnmappedFile: 5 }, { ceoUnmappedFile: " " },
    { ceoVisibleRows: 0 }, { ceoVisibleRows: 1.5 }, { ceoVisibleRows: 101 },
    { maxTests: -1 }, { maxTests: 1.5 }, { maxPayloadBytes: 4095 },
    { maxPayloadBytes: 26001 }, { resultsLinkPolicy: "unknown" }, { webhookType: "unknown" },
  ])("rejects invalid options without echoing values", (options) => {
    expect(() => new HealthReporter({ webhookUrl, ...options } as never)).toThrow(/Invalid health|webhook/);
  });
});