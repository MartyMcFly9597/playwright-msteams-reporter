import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Suite } from "@playwright/test/reporter";
import { aggregateHealth, compileCategories } from "./aggregate";
import { buildCeoHealthMessage, buildCeoUnmappedReport, collectCeoReportGroups, loadCeoMappings } from "./ceoReport";
import type { HealthRunContext } from "./render";

interface TestOptions { outcome?: string; expectedStatus?: string; status?: string; annotations?: string[] }
interface CardElement {
  type: string;
  id?: string;
  isVisible?: boolean;
  text?: string;
  weight?: string;
  items?: CardElement[];
  columns?: unknown[];
  firstRowAsHeader?: boolean;
  rows?: { cells: { items: CardElement[] }[] }[];
  actions?: unknown[];
}

const failure = (id: string, message?: string, options: TestOptions = {}) => ({
  id,
  titlePath: () => ["Smoke", id],
  outcome: () => options.outcome ?? "unexpected",
  expectedStatus: options.expectedStatus ?? "passed",
  results: [{
    status: options.status ?? "failed",
    annotations: (options.annotations ?? []).map(type => ({ type })),
    errors: message === undefined ? [] : [{ message }],
  }],
});
const summaryOf = (...tests: ReturnType<typeof failure>[]) =>
  aggregateHealth({ allTests: () => tests } as unknown as Suite, compileCategories());
const run = (overrides: Partial<HealthRunContext> = {}): HealthRunContext => ({
  status: "failed", duration: 1000, errors: [], ...overrides,
});
// Letters keep generated messages distinct; digits would be normalized into one group.
const name = (index: number) => String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26));
const alphaName = (index: number) => {
  let value = index;
  let result = "";
  do {
    result = String.fromCharCode(97 + value % 26) + result;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return result;
};
const distinct = (count: number, prefix = "Distinct failure") =>
  Array.from({ length: count }, (_, index) => failure(`t-${name(index)}`, `${prefix} ${name(index)}`));

const contentOf = (body: string) => JSON.parse(body).attachments[0].content as { version: string; body: CardElement[]; actions: unknown[] };
const walk = (elements: CardElement[]): CardElement[] => elements.flatMap(element => [element, ...walk(element.items ?? [])]);
const tablesOf = (body: string) => walk(contentOf(body).body).filter(element => element.type === "Table");
const rowsOf = (body: string) => tablesOf(body).flatMap(table => (table.rows ?? [])
  .map(row => row.cells.map(cell => cell.items.map(item => item.text).join("\n"))));
const plain = (text: string) => text.replace(/\\([\s\S])/g, "$1");
const groupRows = (body: string) => rowsOf(body).slice(1).map(row => row.map(plain));
const textOf = (body: string) => contentOf(body).body
  .filter(element => element.type === "TextBlock").map(element => element.text).join("\n");
const countOf = (label: string) => Number(/\((\d+)\)$/.exec(label)?.[1]);

function withMappingsFile(document: unknown, check: (path: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "ceo-health-mappings-"));
  try {
    const path = join(directory, "mappings.json");
    writeFileSync(path, JSON.stringify(document));
    check(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function withMappingsContent(content: string, check: (path: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "ceo-health-mappings-"));
  try {
    const path = join(directory, "mappings.json");
    writeFileSync(path, content);
    check(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("CEO health report", () => {
  it("loads built-in root causes and accepts impact as an alias for rootCause", () => {
    const defaults = loadCeoMappings();
    for (const rule of defaults) {
      expect(rule.rootCause).toEqual(expect.any(String));
      expect(rule).not.toHaveProperty("impact");
    }
    withMappingsFile({ rules: [
      { id: defaults[0].id, impact: "Legacy impact wording." },
      { id: defaults[1].id, rootCause: "Updated root cause." },
      { id: defaults[2].id, enabled: false },
      { id: "new-root-cause", match: ["alpha"], label: "Alpha", rootCause: "Alpha cause.", action: "Fix alpha." },
      { id: "new-impact", match: ["beta"], label: "Beta", impact: "Beta cause.", action: "Fix beta." },
    ] }, path => {
      const mappings = loadCeoMappings(path);
      const byId = new Map(mappings.map(rule => [rule.id, rule]));
      expect(byId.get(defaults[0].id)?.rootCause).toBe("Legacy impact wording.");
      expect(byId.get(defaults[1].id)?.rootCause).toBe("Updated root cause.");
      expect(byId.has(defaults[2].id)).toBe(false);
      expect(byId.get("new-root-cause")?.rootCause).toBe("Alpha cause.");
      expect(byId.get("new-impact")?.rootCause).toBe("Beta cause.");
      expect(mappings.some(rule => "impact" in rule)).toBe(false);
    });
  });

  it.each([
    { id: "no-cause", match: ["gamma"], label: "Gamma", action: "Fix gamma." },
    { id: "empty-cause", match: ["gamma"], label: "Gamma", rootCause: " ", action: "Fix gamma." },
    { id: "bad-impact", match: ["gamma"], label: "Gamma", impact: 5, action: "Fix gamma." },
  ])("rejects rule $id without a valid root cause", rule => {
    withMappingsFile({ rules: [rule] }, path => {
      expect(() => loadCeoMappings(path)).toThrow("Invalid CEO mapping configuration");
    });
  });

  it("accepts more than 200 mapping rules below the aggregate work limit", () => {
    const rules = Array.from({ length: 201 }, (_, index) => ({
      id: `mapping-${index}`, match: [`token-${index}`], label: `Label ${index}`,
      rootCause: "Cause.", action: "Review.",
    }));

    withMappingsFile({ rules }, path => {
      expect(loadCeoMappings(path).filter(rule => rule.id.startsWith("mapping-"))).toHaveLength(201);
    });
  });

  it("rejects mapping files larger than 1 MiB", () => {
    const content = `${JSON.stringify({ rules: [] })}${" ".repeat(1024 * 1024)}`;

    withMappingsContent(content, path => {
      expect(() => loadCeoMappings(path)).toThrow("CEO mapping configuration exceeds 1 MiB");
    });
  });

  it("rejects more than 10,000 literal match terms", () => {
    const rules = Array.from({ length: 201 }, (_, index) => ({
      id: `mapping-${index}`, match: Array.from({ length: 50 }, () => "literal"),
      label: `Label ${index}`, rootCause: "Cause.", action: "Review.",
    }));

    withMappingsFile({ rules }, path => {
      expect(() => loadCeoMappings(path)).toThrow("CEO mapping configuration exceeds 10,000 literal match terms");
    });
  });

  it("does not charge exact group selectors against the literal match-term limit", () => {
    const rules = Array.from({ length: 201 }, (_, index) => ({
      id: `mapping-${index}`, match: [], errorGroupKeys: [`error:group-${index}`],
      label: `Label ${index}`, rootCause: "Cause.", action: "Review.",
    }));

    withMappingsFile({ rules }, path => {
      expect(loadCeoMappings(path).filter(rule => rule.id.startsWith("mapping-"))).toHaveLength(201);
    });
  });

  it("loads every generated starter rule for a report with over 200 groups", () => {
    const summary = summaryOf(...distinct(201));
    const report = buildCeoUnmappedReport(summary, {}, run(), []);

    expect(report.uncategorized).toHaveLength(201);
    withMappingsFile({ rules: report.uncategorized.map(entry => entry.rule) }, path => {
      expect(loadCeoMappings(path).filter(rule => rule.errorGroupKeys?.length).length).toBe(201);
    });
  });

  it("loads generated rules for network error tokens longer than the literal-match limit", () => {
    const summary = summaryOf(failure("network", `net::ERR_${"A".repeat(220)}`));
    const report = buildCeoUnmappedReport(summary, {}, run(), []);

    expect(report.uncategorized).toHaveLength(1);
    expect(report.uncategorized[0].rule.match).toEqual([]);
    withMappingsFile({ rules: report.uncategorized.map(entry => entry.rule) }, path => {
      expect(() => loadCeoMappings(path)).not.toThrow();
    });
  });

  it("renders one table row per error group with root cause and follow-up action", () => {
    const summary = summaryOf(
      failure("locked-1", "Test account is locked"),
      failure("locked-2", "Test account is locked"),
      failure("unknown", "Unexpected validation response: password=PRIVATE_VALUE"),
      failure("passed", undefined, { outcome: "expected", status: "passed" }),
    );
    const body = buildCeoHealthMessage(summary, { title: "Smoke", environment: "QA" }, run({ duration: 7_300 }), [{
      id: "locked-account", match: ["test account is locked"], label: "Locked test accounts",
      rootCause: "Test accounts were locked for {count} checks.", action: "Unlock or replace the test accounts.",
    }]);
    const content = contentOf(body);
    const [table] = tablesOf(body);

    expect(content.version).toBe("1.6");
    expect(textOf(body)).toContain("QA - Smoke");
    expect(textOf(body)).toContain("1 expected; 3 unexpected; 0 flaky; 0 skipped; 4 total. Run failed in 7s.");
    expect(table).toMatchObject({ firstRowAsHeader: true, columns: [{ width: 2 }, { width: 3 }, { width: 3 }] });
    expect(table.rows?.[0].cells.map(cell => cell.items[0].weight)).toEqual(["Bolder", "Bolder", "Bolder"]);
    expect(rowsOf(body).map(row => row.map(plain))).toEqual([
      ["Error group", "Root cause", "Follow-up action"],
      ["Locked test accounts (2)", "Test accounts were locked for 2 checks.", "Unlock or replace the test accounts."],
      ["Unexpected validation response: password: <redacted> (1)", "Not yet categorized", "Review the detailed test report."],
    ]);
    expect(body).not.toContain("PRIVATE_VALUE");
    expect(content.body.some(element => element.type === "ActionSet")).toBe(false);
  });

  it("groups unexpected passes in their own row instead of applying failure rules", () => {
    const summary = summaryOf(failure("login failed", undefined, { expectedStatus: "failed", status: "passed" }));
    const body = buildCeoHealthMessage(summary, {}, run(), [{
      id: "login", match: ["login failed"], label: "User sign-in", rootCause: "Sign-in failed.", action: "Reset the test account.",
    }]);

    expect(groupRows(body)).toEqual([
      ["Unexpected passes (1)", "Tests marked as expected to fail passed.", "Review whether the expected failure is still correct."],
    ]);
  });

  it.each([
    ["Error: Failed to open settings: locator.click: Timeout 30000ms exceeded.", "Failed to open settings"],
    ["Test timeout of 30000ms exceeded.", "Test timed out"],
    ["Error: expect(locator).toBeVisible() failed\n\nLocator: getByRole('button')", "Expected page element was not visible"],
    ["Error: Timed out 5000ms waiting for expect(locator).toBeVisible()", "Expected page element was not visible"],
    ["Error: expect(locator).not.toBeVisible() failed", "Page element was unexpectedly visible"],
    ["Error: expect(locator).toHaveText(expected) failed", "Page showed unexpected text"],
    ["Error: expect(page).toHaveURL(expected) failed", "Page was at an unexpected address"],
    ["Error: expect(received).toBe(expected) // Object.is equality", "Value check failed"],
    ["Error: expect(locator).toHaveAttribute(expected) failed", "Check failed (toHaveAttribute)"],
    ["TimeoutError: locator.waitFor: Timeout 15000ms exceeded.", "Page element did not appear in time"],
    ["Error: locator.click: Timeout 30000ms exceeded.", "Could not interact with a page element in time"],
    ["Error: locator.fill: Timeout 30000ms exceeded.", "Could not enter data into a page element in time"],
    ["Error: page.goto: Timeout 30000ms exceeded.", "Page did not load in time"],
    ["Error: page.waitForResponse: Timeout 30000ms exceeded.", "Expected network activity did not happen in time"],
    ["Error: page.goto: net::ERR_NAME_NOT_RESOLVED at https://app.acme.example/", "Page could not be reached (net::ERR_NAME_NOT_RESOLVED)"],
    ["Error: locator.click: Target page, context or browser has been closed", "Browser closed unexpectedly"],
    ["Error: locator.click: Error: strict mode violation: getByRole('button') resolved to 2 elements", "More than one page element matched"],
    ["Error: Checkout flow: expect.soft(locator).toBeVisible() failed", "Checkout flow"],
    ["Error: Polling value: expect.poll(() => response.status()).toBe(200) failed", "Polling value"],
    ["locator.click: Test timeout of 30000ms exceeded.", "Test timed out"],
    ["\u274C \uD83D\uDD25 Checkout total did not update.", "Checkout total did not update"],
    ["", "Failed without an error message"],
  ])("names uncategorized error %j as %j", (message, expected) => {
    const body = buildCeoHealthMessage(summaryOf(failure("a", message)), {}, run(), []);

    const rootCause = expected === "Failed without an error message"
      ? "Unknown; no error message was reported."
      : "Not yet categorized";
    expect(groupRows(body)).toEqual([[`${expected} (1)`, rootCause, "Review the detailed test report."]]);
  });

  it("keeps application closures separate from browser closures in generated rules", () => {
    const messages = [
      "Panel has been closed", "Page has been closed", "Context has been closed",
      "locator.click: Target page, context or browser has been closed", "Protocol error: Target closed.",
      "Browser has disconnected",
    ];
    const summary = summaryOf(...messages.map((message, index) => failure(`closure-${index}`, `Error: ${message}`)));
    const report = buildCeoUnmappedReport(summary, {}, run(), []);

    expect(report.uncategorized.map(({ count, rule }) => [rule.label, count, rule.errorGroupKeys])).toEqual([
      ["Browser closed unexpectedly", 5, ["error:browser closed unexpectedly"]],
      ["Panel has been closed", 1, ["error:panel has been closed"]],
    ]);
  });

  it.each(["Error:", "Error:   ", "TimeoutError: \t"])("treats a prefix-only diagnostic %j as missing", message => {
    const summary = summaryOf(failure("title", message));
    const body = buildCeoHealthMessage(summary, {}, run(), []);
    const report = buildCeoUnmappedReport(summary, {}, run(), []);

    expect(groupRows(body)).toEqual([
      ["Failed without an error message (1)", "Unknown; no error message was reported.", "Review the detailed test report."],
    ]);
    expect(report.uncategorized).toEqual([]);
  });

  it("keeps an actual Missing diagnostic separate from a missing message", () => {
    const summary = summaryOf(failure("empty", "Error:"), failure("real", "Error: Missing"));
    const body = buildCeoHealthMessage(summary, {}, run(), []);

    expect(groupRows(body).map(row => row[0])).toEqual(["Failed without an error message (1)", "Missing (1)"]);
  });

  it("keeps numbers in error messages from splitting groups", () => {
    const summary = summaryOf(failure("a", "Widget 12 not found"), failure("b", "Widget 345 not found"));

    expect(groupRows(buildCeoHealthMessage(summary, {}, run(), []))).toEqual([
      ["Widget 12 not found (2)", "Not yet categorized", "Review the detailed test report."],
    ]);
  });

  it("shows seven rows and reveals the rest with a toggle", () => {
    const body = buildCeoHealthMessage(summaryOf(...distinct(9)), {}, run(), []);
    const content = contentOf(body);
    const [visible, hidden] = tablesOf(body);
    const byId = (id: string) => content.body.find(element => element.id === id);
    const targetElements = ["ceo-more-rows", "ceo-show-more", "ceo-show-less"];

    expect(visible.rows).toHaveLength(8);
    expect(hidden).toMatchObject({ firstRowAsHeader: false, columns: visible.columns });
    expect(hidden.rows).toHaveLength(2);
    expect(byId("ceo-more-rows")).toMatchObject({ type: "Container", isVisible: false, items: [hidden] });
    expect(byId("ceo-show-more")).toEqual({ type: "ActionSet", id: "ceo-show-more", actions: [
      { type: "Action.ToggleVisibility", title: "Show all 9 rows", targetElements },
    ] });
    expect(byId("ceo-show-less")).toEqual({ type: "ActionSet", id: "ceo-show-less", isVisible: false, actions: [
      { type: "Action.ToggleVisibility", title: "Show fewer", targetElements },
    ] });
    expect(groupRows(body).map(row => row[0])).toEqual(Array.from({ length: 9 }, (_, index) => `Distinct failure ${name(index)} (1)`));
  });

  it("uses ceoVisibleRows and omits the toggle when every group is visible", () => {
    const custom = buildCeoHealthMessage(summaryOf(...distinct(4)), { ceoVisibleRows: 2 }, run(), []);
    const allVisible = buildCeoHealthMessage(summaryOf(...distinct(7)), {}, run(), []);

    expect(tablesOf(custom).map(table => table.rows?.length)).toEqual([3, 2]);
    expect(tablesOf(allVisible)).toHaveLength(1);
    expect(allVisible).not.toContain("Action.ToggleVisibility");
  });

  it("merges the smallest groups into an Other errors row to fit the payload budget", () => {
    const body = buildCeoHealthMessage(summaryOf(...distinct(40, "A long synthetic failure message that needs room in the card")), {
      maxPayloadBytes: 4096, linkToResultsUrl: "https://reports.acme.example/run",
    }, run(), []);
    const rows = groupRows(body);

    expect(Buffer.byteLength(body, "utf8")).toBeLessThanOrEqual(4096);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.at(-1)).toEqual([expect.stringMatching(/^Other errors \(\d+\)$/), expect.stringMatching(/^\d+ more error groups\.$/), "Review the detailed test report."]);
    expect(rows.reduce((sum, row) => sum + countOf(row[0]), 0)).toBe(40);
    expect(contentOf(body).actions).toHaveLength(1);
  });

  it("describes rendered rows in the toggle when overflow groups are aggregated", () => {
    const body = buildCeoHealthMessage(summaryOf(...distinct(40, "A long synthetic failure message that needs room in the card")), {
      maxPayloadBytes: 4096, ceoVisibleRows: 1,
    }, run(), []);
    const rows = groupRows(body);
    const toggle = contentOf(body).body.find(element => element.id === "ceo-show-more");
    const title = (toggle?.actions?.[0] as { title: string }).title;

    expect(rows.at(-1)?.[0]).toMatch(/^Other errors \(\d+\)$/);
    expect(title).toBe(`Show all ${rows.length} rows`);
  });

  it("keeps large configured texts within the payload budget", () => {
    const summary = summaryOf(...[0, 1, 2, 3].map(index => failure(`t-${index}`, `issue-${name(index)}`)));
    const mappings = [0, 1, 2, 3].map(index => ({
      id: `issue-${name(index)}`, match: [`issue-${name(index)}`], label: `Issue ${name(index)}`,
      rootCause: "\uD83D\uDE80".repeat(250), action: "\uD83E\uDDED".repeat(250),
    }));
    const body = buildCeoHealthMessage(summary, { maxPayloadBytes: 4096 }, run(), mappings);
    const rows = groupRows(body);

    expect(Buffer.byteLength(body, "utf8")).toBeLessThanOrEqual(4096);
    expect(rows.at(-1)?.[0]).toMatch(/^Other errors \(\d+\)$/);
    expect(rows.reduce((sum, row) => sum + countOf(row[0]), 0)).toBe(4);
  });

  it("uses Playwright expected and unexpected outcome names", () => {
    const summary = summaryOf(failure("expected-failure", "Expected failure", { outcome: "expected", expectedStatus: "failed" }));
    const text = textOf(buildCeoHealthMessage(summary, {}, run({ status: "passed" }), []));

    expect(text).toContain("1 expected; 0 unexpected");
    expect(text).not.toContain("1 passed; 0 failed");
  });

  it("reports signal evidence on passing tests instead of showing an all-clear", () => {
    const summary = summaryOf(failure("signal-on-pass", undefined, {
      outcome: "expected", status: "passed", annotations: ["env-signal:sso-denied"],
    }));
    const body = buildCeoHealthMessage(summary, {}, run({ status: "passed" }), []);

    expect(textOf(body)).toContain("Signal evidence observed");
    expect(textOf(body)).not.toContain("No failed tests or reported issues.");
    expect(tablesOf(body)).toHaveLength(0);
  });

  it("matches only prefixed, non-noise signal kinds", () => {
    const tests = [
      failure("wrong-prefix", undefined, { annotations: ["env-signal:http-5xx"] }),
      failure("noise", undefined, { annotations: ["signal:ambient"] }),
      failure("valid-prefix", undefined, { annotations: ["signal:http-5xx"] }),
    ];
    const summary = aggregateHealth({ allTests: () => tests } as unknown as Suite,
      compileCategories([{ name: "Ambient", kinds: ["ambient"], noise: true }]), "signal:");
    const body = buildCeoHealthMessage(summary, {}, run(), [
      { id: "http", match: ["http-5xx"], label: "Backend outage", rootCause: "Outage.", action: "Investigate." },
      { id: "ambient", match: ["signal:ambient"], label: "Ambient signal", rootCause: "Noise.", action: "Ignore." },
    ]);

    expect(groupRows(body)).toEqual([
      ["Failed without an error message (2)", "Unknown; no error message was reported.", "Review the detailed test report."],
      ["Backend outage (1)", "Outage.", "Investigate."],
    ]);
  });

  it("uses a fixed row for missing messages without matching test titles", () => {
    const summary = summaryOf(failure("Backend returned HTTP 500"));
    const context = run({ errors: [""] });
    const mappings = [{
      id: "title-match", match: ["backend returned http 500"], label: "Title match",
      rootCause: "Title.", action: "Ignore.",
    }];
    const body = buildCeoHealthMessage(summary, {}, context, mappings);
    const report = buildCeoUnmappedReport(summary, {}, context, mappings);
    const runnerOnly = buildCeoHealthMessage(summaryOf(), {}, run({ errors: [""] }), mappings);

    expect(groupRows(body)).toEqual([
      ["Failed without an error message (2)", "Unknown; no error message was reported.", "Review the detailed test report."],
    ]);
    expect(report.uncategorized).toEqual([]);
    expect(groupRows(runnerOnly)).toEqual([
      ["Failed without an error message (1)", "Unknown; no error message was reported.", "Review the test run log."],
    ]);
  });

  it("groups long error names when digit lengths differ", () => {
    const summary = summaryOf(
      failure("a", "Error: Item 7 could not be processed because the remote service rejected the request with a generic validation code after processing additional details"),
      failure("b", "Error: Item 999 could not be processed because the remote service rejected the request with a generic validation code after processing additional details"),
      failure("c", "Error: Item 12345 could not be processed because the remote service rejected the request with a generic validation code after processing additional details"),
    );
    const context = run();
    const body = buildCeoHealthMessage(summary, {}, context, []);
    const report = buildCeoUnmappedReport(summary, {}, context, []);

    expect(groupRows(body)).toHaveLength(1);
    expect(groupRows(body)[0][0]).toMatch(/\(3\)$/);
    expect(report.uncategorized).toHaveLength(1);
    expect(report.uncategorized[0].count).toBe(3);
  });

  it("keeps overlapping starter rules on their original error groups after reload", () => {
    const summary = summaryOf(
      failure("beta failure", "Error: alpha failure"),
      failure("alpha failure", "Error: beta failure"),
    );
    const report = buildCeoUnmappedReport(summary, {}, run(), []);

    expect(report.uncategorized).toHaveLength(2);
    withMappingsFile({ rules: report.uncategorized.map(entry => entry.rule) }, path => {
      const body = buildCeoHealthMessage(summary, {}, run(), loadCeoMappings(path));

      expect(groupRows(body).map(row => row[0])).toEqual(["alpha failure (1)", "beta failure (1)"]);
    });
  });

  it("keeps a large cyclic overlap set separate beyond one million comparisons", () => {
    const count = 1001;
    const summary = summaryOf(...Array.from({ length: count }, (_, index) =>
      failure(`failure ${alphaName((index + 1) % count)}`, `Error: failure ${alphaName(index)}`)));
    const report = buildCeoUnmappedReport(summary, {}, run(), []);

    expect(report.uncategorized).toHaveLength(count);
    withMappingsFile({ rules: report.uncategorized.map(entry => entry.rule) }, path => {
      const groups = collectCeoReportGroups(summary, {}, run(), loadCeoMappings(path));

      expect(groups).toHaveLength(count);
      expect(groups.every(group => group.key.startsWith("rule:") && group.count === 1)).toBe(true);
    });
  });

  it("covers every variant in a normalized group after reloading its starter rule", () => {
    const prefix = "A".repeat(110);
    const summary = summaryOf(...Array.from({ length: 51 }, (_, index) =>
      failure("same test", `Error: ${prefix} ${name(index)} specific suffix ${"B".repeat(20)}`)));
    const report = buildCeoUnmappedReport(summary, {}, run(), []);

    expect(report.uncategorized).toHaveLength(1);
    withMappingsFile({ rules: report.uncategorized.map(entry => entry.rule) }, path => {
      const body = buildCeoHealthMessage(summary, {}, run(), loadCeoMappings(path));
      const rows = groupRows(body);

      expect(rows).toHaveLength(1);
      expect(countOf(rows[0][0])).toBe(51);
    });
  });

  it("allows an exact-selector rule to intentionally combine selected groups", () => {
    const summary = summaryOf(failure("alpha", "Error: alpha failure"), failure("beta", "Error: beta failure"));
    withMappingsFile({ rules: [{
      id: "combined", errorGroupKeys: ["error:alpha failure", "error:beta failure"],
      label: "Combined failures", rootCause: "Shared cause.", action: "Review together.",
    }] }, path => {
      const body = buildCeoHealthMessage(summary, {}, run(), loadCeoMappings(path));

      expect(groupRows(body)).toEqual([["Combined failures (2)", "Shared cause.", "Review together."]]);
    });
  });

  it("sanitizes configured texts and escapes Markdown in every cell", () => {
    const summary = summaryOf(failure("mapped", "match-rule"), failure("unmapped", "[Open report](https://example.test)"));
    const body = buildCeoHealthMessage(summary, {
      sanitizeText: value => value.replace(/private/gi, "masked"),
    }, run(), [{
      id: "mapped", match: ["match-rule"], label: "private [label]", rootCause: "Private *cause*", action: "Review.",
    }]);
    const cells = rowsOf(body).flat();

    expect(cells).toContain("masked \\[label\\] \\(1\\)");
    expect(cells).toContain("masked \\*cause\\*");
    expect(cells.some(cell => cell.startsWith("\\[Open report\\]\\(https://example.test"))).toBe(true);
    expect(cells.join("\n")).not.toContain("[Open report](");
    expect(body.toLowerCase()).not.toContain("private");
  });

  it("does not sanitize a generated exact-selector label again after reload", () => {
    const sanitizer = (value: string) => value === "Error: generated label" ? "Generated label"
      : value === "Generated label" ? "Generated label!" : value;
    const summary = summaryOf(failure("case", "Error: generated label"));
    const starter = buildCeoUnmappedReport(summary, { sanitizeText: sanitizer }, run(), []).uncategorized[0].rule;

    expect(starter.label).toBe("Generated label");
    withMappingsFile({ rules: [starter] }, path => {
      const body = buildCeoHealthMessage(summary, { sanitizeText: sanitizer }, run(), loadCeoMappings(path));

      expect(groupRows(body)[0][0]).toBe("Generated label (1)");
    });
  });

  it("keeps the count suffix when a rule label reaches its maximum length", () => {
    const body = buildCeoHealthMessage(summaryOf(failure("mapped", "match-rule")), {}, run(), [{
      id: "mapped", match: ["match-rule"], label: "L".repeat(160), rootCause: "Cause.", action: "Review.",
    }]);
    const label = rowsOf(body)[1][0];

    expect(label).toHaveLength(160);
    expect(label).toMatch(/\\\(1\\\)$/);
  });

  it("adds runner errors to matching rules and lists the rest as rows", () => {
    const summary = summaryOf(failure("a", "Backend returned HTTP 500"));
    const body = buildCeoHealthMessage(summary, {}, run({
      errors: ["Worker crashed after HTTP 500", "Global setup failed: seed script exited"], errorsOmitted: 3,
    }), [{ id: "backend", match: ["http 500"], label: "Backend errors", rootCause: "Server error.", action: "Check the service." }]);

    expect(groupRows(body)).toEqual([
      ["Run errors not recorded (3)", "The run reported more errors than the reporter keeps.", "Review the test run log."],
      ["Backend errors (2)", "Server error.", "Check the service."],
      ["Global setup failed: seed script exited (1)", "Not yet categorized", "Review the test run log."],
    ]);
  });

  it("does not sanitize stored runner errors again", () => {
    const sanitizer = jest.fn((value: string) => value.replace("worker", "changed"));
    const body = buildCeoHealthMessage(summaryOf(), { sanitizeText: sanitizer }, run({
      errors: ["worker \\[1\\]"], errorsSanitized: true,
    }), []);

    expect(rowsOf(body)[1][0]).toBe("worker \\[1\\] \\(1\\)");
    expect(sanitizer.mock.calls.some(([value]) => value.includes("worker"))).toBe(false);
  });

  it("keeps large runner errors within the payload budget", () => {
    const errors = Array.from({ length: 20 }, (_, index) => `${name(index)} ${"\uD83E\uDDE8".repeat(290)}`);
    const body = buildCeoHealthMessage(summaryOf(), {
      title: "\uD83D\uDE80".repeat(160), environment: "\uD83E\uDDED".repeat(160), maxPayloadBytes: 4096,
    }, run({ errors }), []);
    const rows = groupRows(body);

    expect(Buffer.byteLength(body, "utf8")).toBeLessThanOrEqual(4096);
    expect(rows.at(-1)?.[0]).toMatch(/^Other errors \(\d+\)$/);
    expect(rows.reduce((sum, row) => sum + countOf(row[0]), 0)).toBe(20);
  });

  it("lists uncategorized groups with rules that categorize them on the next run", () => {
    const summary = summaryOf(
      failure("a", "Error: Failed to open settings: locator.click: Timeout 30000ms exceeded."),
      failure("b", "Error: Failed to open settings: locator.click: Timeout 15000ms exceeded."),
      failure("c", "TimeoutError: locator.waitFor: Timeout 15000ms exceeded."),
      failure("d", "Widget 12 not found"),
      failure("e"),
      failure("f", "Backend returned HTTP 500"),
      failure("g", "TimeoutError: locator.click: Timeout 30000ms exceeded."),
      failure("h", "TimeoutError: locator.click: Timeout 15000ms exceeded."),
      failure("i", "Error: Settings page did not open\n\nexpect(locator).toBeVisible() failed"),
      failure("j", "Error: expect(locator).toBeVisible() failed"),
    );
    const context = run({ errors: ["Global setup failed: seed script exited"] });
    const mappings = loadCeoMappings();
    const report = buildCeoUnmappedReport(summary, {}, context, mappings);

    expect(report.instructions).toContain("ceoMappingsFile");
    expect(report.uncategorized.find(entry => entry.rule.label === "Failed to open settings")).toEqual({
      count: 2,
      error: "Error: Failed to open settings: locator.click: Timeout 30000ms exceeded.",
      examples: ["Smoke > a", "Smoke > b"],
      rule: {
        id: "failed-to-open-settings", match: [], errorGroupKeys: ["error:failed to open settings"], label: "Failed to open settings",
        rootCause: "Not yet categorized", action: "Review the detailed test report.",
      },
    });
    const ruleLabels = report.uncategorized.map(entry => entry.rule.label);
    expect(ruleLabels).not.toContain("Failed without an error message");
    expect(report.uncategorized.find(entry => entry.rule.label === "Global setup failed: seed script exited"))
      .toMatchObject({ examples: ["(test run error)"], rule: { action: "Review the test run log." } });

    const edited = report.uncategorized.map(entry => ({ ...entry.rule, rootCause: `Known cause of ${entry.rule.label}.` }));
    withMappingsFile({ rules: edited }, path => {
      const next = loadCeoMappings(path);
      const before = groupRows(buildCeoHealthMessage(summary, {}, context, mappings)).map(row => row[0]);
      const after = groupRows(buildCeoHealthMessage(summary, {}, context, next)).map(row => row[0]);

      expect(buildCeoUnmappedReport(summary, {}, context, next).uncategorized).toEqual([]);
      expect(after).toEqual(before);
      expect(groupRows(buildCeoHealthMessage(summary, {}, context, next)).some(row => row[1] === "Not yet categorized")).toBe(false);
    });
  });

  it("gives stub rules unique ids that pass mapping validation", () => {
    const summary = summaryOf(failure("a", "Widget failed!"), failure("b", "Widget failed?"), failure("c", "\uD83E\uDDE8\uD83E\uDDE8"));
    const report = buildCeoUnmappedReport(summary, {}, run(), [
      { id: "widget-failed", match: ["unrelated"], label: "Unrelated", rootCause: "Unrelated.", action: "Ignore." },
    ]);
    const ids = report.uncategorized.map(entry => entry.rule.id);

    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids).toEqual(expect.arrayContaining(["widget-failed-2", "widget-failed-3", "error"]));
    withMappingsFile({ rules: report.uncategorized.map(entry => entry.rule) }, path => {
      expect(() => loadCeoMappings(path)).not.toThrow();
    });
  });

  it("allocates colliding starter IDs with a linear number of lookups, skipping reserved suffixes", () => {
    const count = 128;
    const summary = summaryOf(...Array.from({ length: count }, (_, index) =>
      failure(`case-${index}`, String.fromCharCode(0x4e00 + index))));
    const mappings = [{ id: "ERROR-3", match: ["unrelated"], label: "Other", rootCause: "Other.", action: "Review." }];
    const context = run();
    const groups = collectCeoReportGroups(summary, {}, context, mappings);
    // Measure collision probes, not wall-clock time; don't include grouping or assertions.
    const lookups = jest.spyOn(Set.prototype, "has");
    let report;
    let probes;
    try {
      report = buildCeoUnmappedReport(summary, {}, context, mappings, undefined, groups);
      probes = lookups.mock.calls.length;
    } finally {
      lookups.mockRestore();
    }

    const ids = report.uncategorized.map(entry => entry.rule.id);
    expect(ids).toEqual(["error", "error-2", ...Array.from({ length: count - 2 }, (_, index) => `error-${index + 4}`)]);
    expect(probes).toBeLessThanOrEqual(3 * count);
  });
});
