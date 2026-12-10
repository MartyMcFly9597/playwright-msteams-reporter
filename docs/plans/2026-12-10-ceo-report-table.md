# CEO Report Table Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Render the CEO health card as one table row per error group (Error group | Root cause | Follow-up action), with an expandable row list and a file that turns uncategorized errors into ready-to-paste mapping rules.

**Architecture:** `src/health/ceoReport.ts` builds a single list of issue groups from test failures and runner errors. It applies mapping rules first and falls back to a short error name. The list is rendered as an Adaptive Card 1.6 table: a visible table, a hidden table behind `Action.ToggleVisibility`, and an "Other errors" merge row when the payload budget requires it. The same grouping feeds `buildCeoUnmappedReport`, which `HealthReporter` writes to `ceoUnmappedFile`.

**Tech Stack:** TypeScript, Playwright Reporter API, Jest, Adaptive Cards 1.6, Node.js `fs`.

Design: [2026-12-10-ceo-report-table-design.md](./2026-12-10-ceo-report-table-design.md). All fixtures use synthetic, domain-neutral data.

---

### Task 1: `rootCause` field with the `impact` alias

**Files:**
- Modify: `src/health/ceoReport.ts` (`CeoIssueMapping`, `validateRule`, `loadCeoMappings`)
- Modify: `ceo-report-mappings.json`
- Test: `src/health/ceoReport.test.ts`

**Steps:**
1. Update the loader test.
   - An override that supplies only `impact` replaces the built-in `rootCause`.
   - A new rule may use `rootCause` or `impact`.
   - A new rule without either fails.
2. Run `npx jest src/health/ceoReport.test.ts --runInBand --coverage=false` and confirm the failure.
3. Add `rootCause` to `CeoIssueMapping` and remove `impact` from it.
   - `validateRule` validates both fields: a non-empty string of at most 500 characters.
   - It normalizes `rootCause ?? impact` into `rootCause`.
   - New rules require `rootCause`.
4. Rewrite the built-in rules with `rootCause` wording that describes causes.
5. Rerun the focused test.

### Task 2: Error-group table, visible rows, and payload merging

**Files:**
- Modify: `src/health/ceoReport.ts` (grouping, rendering, budget)
- Modify: `src/health/render.ts` (export `escapeMarkdown`)
- Test: `src/health/ceoReport.test.ts`

**Steps:**
1. Write failing tests. Add a helper that walks the card body and collects `Table` rows, including rows inside the hidden container.
   - The header row and one row per group read `Label (count) | rootCause | action`; the card version is `1.6`.
   - Uncategorized rows show "Not yet categorized" and "Review the detailed test report."
   - Unexpected passes form their own row.
   - With 9 groups and `ceoVisibleRows: 7`, 7 rows are visible. 2 rows sit in the hidden container (`isVisible: false`). A "Show all 9 error groups" toggle and a hidden "Show fewer" toggle target the container and both action sets.
   - With 7 or fewer groups, there is no toggle.
   - Under a 4096-byte budget, the card fits. The tail merges into "Other errors (N)", and the row counts still sum to all failures.
   - Configured labels are sanitized and Markdown-escaped. The count suffix survives a 160-character label.
2. Run the focused tests and confirm they fail.
3. Implement the grouping.
   - Sanitize the first error once with `clean(text, 1200, false)`.
   - Match rules against `failureText`.
   - Group texts stay plain; rendering clips, substitutes `{count}` in `rootCause` and `action`, and applies `escapeMarkdown` (configured rule texts are sanitized once when their group is created).
4. Implement the table.
   - Columns use widths 2, 3, and 3. The visible table has `firstRowAsHeader: true` and a bold header row; the hidden table has `firstRowAsHeader: false`.
   - Wrap the hidden table in `Container` `ceo-more-rows`. Add two `ActionSet` toggles, `ceo-show-more` and `ceo-show-less`.
5. Implement the budget.
   - Binary-search the largest number of listed groups K that fits, merging the rest into an "Other errors" row.
   - Then step down while the card still does not fit.
   - Then drop the results action.
   - Then fall back to the omitted-groups text.
   - Then throw.
6. Rerun the focused tests.

### Task 3: Uncategorized naming and runner-error rows

**Files:**
- Modify: `src/health/ceoReport.ts` (`summarizeError`, runner-error grouping)
- Test: `src/health/ceoReport.test.ts`

**Steps:**
1. Write failing table-driven tests through `buildCeoHealthMessage`.
   - `Error: Failed to open settings: locator.click: Timeout 30000ms exceeded.` becomes `Failed to open settings`.
   - `Test timeout of 30000ms exceeded.` becomes `Test timed out`.
   - `expect(locator).toBeVisible() failed` and `Timed out 5000ms waiting for expect(locator).toBeVisible()` become `Expected page element was not visible`.
   - `locator.waitFor: Timeout 15000ms exceeded.` becomes `Page element did not appear in time`.
   - A leading emoji is stripped.
   - `Widget 12 not found` and `Widget 345 not found` form one group with a count of 2.
   - An empty error becomes `Failed without an error message`.
2. Write failing runner-error tests.
   - A runner error that matches a rule counts in that rule's row.
   - An unmatched runner error gets its own row with "Review the test run log."
   - `errorsOmitted` adds a "Run errors not recorded" row.
   - Pre-sanitized runner errors are unescaped and never passed to `sanitizeText` again.
3. Implement `summarizeError(line)`, which returns `{ name, key, match }`.
   - Strip prefixes and leading symbols.
   - Detect a step message before a Playwright call marker.
   - Apply plain names for test timeouts, `expect(...)` matchers, `<api>.<method>: Timeout`, `net::ERR_*`, browser-closed, and strict-mode messages.
   - Otherwise fall back to the cleaned line.
   - Clip to 100 characters. Build the key by normalizing digits.
4. Group runner errors by the same rules and names. Unescape pre-escaped runner errors with `/\\([\s\S])/g`.
5. Rerun the focused tests.

### Task 4: `ceoUnmappedFile` categorization loop

**Files:**
- Modify: `src/health/ceoReport.ts` (`buildCeoUnmappedReport`)
- Modify: `src/healthReporter.ts` (options, validation, file write, log line)
- Test: `src/health/ceoReport.test.ts`, `src/healthReporter.test.ts`

**Steps:**
1. Write failing tests.
   - `buildCeoUnmappedReport` lists only uncategorized groups. Each entry has a count, an error line, up to 3 examples, and a `rule`.
   - Writing the stub rules to a mappings file and loading it succeeds.
   - Rebuilding the card with those mappings shows no "Not yet categorized" rows.
   - The reporter writes the file, including an empty list on a clean run. It logs the count unless `quiet` is set, and it still sends the card when the write fails.
   - Invalid `ceoVisibleRows` (`0`, `1.5`, `101`) and `ceoUnmappedFile` (`5`, `""`) are rejected.
2. Run the focused tests and confirm they fail.
3. Implement stub rules.
   - `id`: a slug of the name, unique and valid against the id pattern.
   - `match`: a stable lowercase fragment.
   - `label`: the name.
   - Placeholder `rootCause` and `action`.
4. In `HealthReporter.report`, write the file after aggregation for CEO runs. Create parent directories, write UTF-8 JSON, log, and catch write errors.
5. Rerun the focused tests.

### Task 5: Docs, version, and verification

**Files:**
- Modify: `README.md` (CEO section, rule fields, categorization loop, options table)
- Modify: `CHANGELOG.md`, `package.json`, `package-lock.json` (0.7.0)

**Steps:**
1. Update the README.
   - Describe the table and the 7-row toggle.
   - Use `rootCause` in examples and keep `impact` as an alias.
   - Add a "Categorizing new errors" subsection.
   - Add `ceoVisibleRows` and `ceoUnmappedFile` to the options table.
   - Mark `maxTests` as developer-card only.
2. Run `npm version 0.7.0 --no-git-tag-version` and add the CHANGELOG entry.
3. Run `npm run test:jest -- --runInBand`, `npm run build`, and `npm run test:package`. Run the banned-term scan.
4. Commit, open a PR, wait for green CI, merge, and publish the v0.7.0 release.
