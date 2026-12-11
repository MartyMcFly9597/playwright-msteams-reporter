# Microsoft Teams reporter for Playwright

[![npm version](https://img.shields.io/npm/v/@martymcfly9597/playwright-msteams-reporter)](https://www.npmjs.com/package/@martymcfly9597/playwright-msteams-reporter)
[![Downloads](https://img.shields.io/npm/dt/@martymcfly9597/playwright-msteams-reporter)](https://www.npmjs.com/package/@martymcfly9597/playwright-msteams-reporter)
![License](https://img.shields.io/github/license/MartyMcFly9597/playwright-msteams-reporter)

This reporter for Playwright allows you to send the test results to a Microsoft Teams channel and mention users on failure.

This package is a fork of [estruyf/playwright-msteams-reporter](https://github.com/estruyf/playwright-msteams-reporter) by Elio Struyf. It was forked to add [supplementary health reports](#optional-test-run-health-report) that give details on test failures, posted alongside the original results card.

Here you can see an example card for successful test results:

![Microsoft Teams card for successful test results](./assets/success.png)

Here you can see an example card for failed test results:

![Microsoft Teams card for failed test results](./assets/failure.png)

## Prerequisites

To use this reporter, provide a webhook URL from a Power Automate workflow using the **When a Teams webhook request is received** trigger.

The legacy Office 365 Connector incoming webhooks have been retired. This does not retire webhook-triggered Workflows; use the Power Automate workflow trigger for new integrations.

> **Important**: You need to copy the `webhook URL` from the configuration, as you will need it to configure the reporter.

> **Info**: See Microsoft's [retirement notice for Office 365 Connectors](https://devblogs.microsoft.com/microsoft365dev/retirement-of-office-365-connectors-within-microsoft-teams/) for details about the legacy connector retirement.

### Microsoft Teams Power Automate webhook

To create a Power Automate webhook for Microsoft Teams, you can follow these steps:

- Start with the following [Post to a channel when a webhook request is received](https://make.preview.powerautomate.com/galleries/public/templates/d271a6f01c2545a28348d8f2cddf4c8f/post-to-a-channel-when-a-webhook-request-is-received) template
- Click continue to use the template
- Click on the **Post your own adaptive card as the Flow bot to a channel** action
- Configure the action with the following settings:
  - **Team**: Select the team where you want to post the message
  - **Channel**: Select the channel where you want to post the message

![Power Automate connector configuration](./assets/powerautomate-settings.png)

- Click on the **Save** button
- Click on **When a Teams webhook request is received** and copy the **HTTP URL**

> [!WARNING]
> When using the PowerAutomate template, a template footer will automatically be included like: `<name> used a Workflow template to send this card. Get template`.
> You can remove this footer by creating a copy of the flow, and use the new one instead.
> You can find more information about this procedure in the following blog post: [How to remove "<Name> used a Workflow template to send this card. Get template"](https://docs.hetrixtools.com/microsoft-teams-how-to-remove-name-used-a-workflow-template-to-send-this-card-get-template/).

## Installation

Install from npm:

```bash
npm install @martymcfly9597/playwright-msteams-reporter
```

## Usage

You can configure the reporter by adding it to `playwright.config.ts`:

```typescript
import { defineConfig } from '@playwright/test';
import type { MsTeamsReporterOptions } from "@martymcfly9597/playwright-msteams-reporter";

export default defineConfig({
  reporter: [
    ['list'],
    ['@martymcfly9597/playwright-msteams-reporter', {
      webhookType: "powerautomate", // or "msteams"
    } satisfies MsTeamsReporterOptions]
  ],
});
```

> More information on how to use reporters can be found in the [Playwright documentation](https://playwright.dev/docs/test-reporters).

Set `MSTEAMS_WEBHOOK_URL` through your shell or CI secret store. The reporter
resolves it internally; do not put the secret value in the configuration above.

> [!WARNING]
> Playwright's JSON reporter serializes reporter configuration options. Writing
> `webhookUrl: process.env.MSTEAMS_WEBHOOK_URL` in the config still publishes the
> resolved secret when that JSON artifact is uploaded. Omit `webhookUrl` entirely
> for environment-based configuration. The HTML reporter's embedded data is a
> separate format; this warning concerns JSON-reporter output and pipelines that
> publish it alongside other artifacts.

### Webhook destination precedence

- An explicit `webhookUrl` takes precedence over environment variables.
- `webhookUrl: ""` disables delivery, even if the environment variable is set.
- When `webhookUrl` is omitted or `undefined`, the reporter reads the variable
  named by `webhookUrlEnv`, defaulting to `MSTEAMS_WEBHOOK_URL`, at construction.
- A custom variable name replaces the default; an unset or empty selected
  variable does not fall back to another variable and produces the existing
  missing-webhook diagnostic when reporting is attempted.
- Variable names must match `[A-Za-z_][A-Za-z0-9_]*`; invalid names are rejected
  without echoing their contents, including when an explicit URL is supplied.

For a custom secret variable, keep only its name in reporter options:

```javascript
reporter: [['@martymcfly9597/playwright-msteams-reporter', {
  webhookUrlEnv: 'ACME_TEAMS_WEBHOOK',
  webhookType: 'powerautomate',
}]]
```

An inherited `MSTEAMS_WEBHOOK_URL` enables delivery for an already registered
reporter with an omitted destination. Use `webhookUrl: ""` or omit the reporter
itself when sending is not intended. No reporter is registered automatically.

## Configuration

The reporter supports the following configuration options:

| Option                 | Description                                                     | Type                     | Required | Default                                        |
| ---------------------- | --------------------------------------------------------------- | ------------------------ | -------- | ---------------------------------------------- |
| `webhookUrl`           | Explicit destination; empty string disables environment fallback | `string`                 | `false`  | Selected environment variable                  |
| `webhookUrlEnv`        | Name of the environment variable containing the destination      | `string`                 | `false`  | `MSTEAMS_WEBHOOK_URL`                           |
| `webhookTimeoutMs`     | Deadline in milliseconds for request and response body           | `number`                 | `false`  | `10000`                                        |
| `webhookType`          | The type of the webhook (`msteams` or `powerautomate`)          | `string`                 | `false`  | `powerautomate`                                |
| `title`                | The notification title                                          | `string`                 | `false`  | `Playwright Test Results`                      |
| `linkToResultsUrl`     | Link to the test results                                        | `string \| () => string` | `false`  | `undefined`                                    |
| `linkToResultsText`    | Text for the link to the test results                           | `string`                 | `false`  | `View test results`                            |
| `linkUrlOnFailure`     | Link to page where you can view, trigger, etc. the failed tests | `string \| () => string` | `false`  | `undefined`                                    |
| `linkTextOnFailure`    | Text for the failed tests link action                           | `string`                 | `false`  | `View failed tests`                            |
| `links`                | Additional named link buttons                                  | `Link[]`                 | `false`  | `undefined`                                    |
| `notifyOnSuccess`      | Notify on success                                               | `boolean`                | `false`  | `true`                                         |
| `mentionOnFailure`     | Mention users on failure (comma separated list)                 | `string`                 | `false`  | `undefined`                                    |
| `mentionOnFailureText` | Text to mention users on failure                                | `string`                 | `false`  | `{mentions} please validate the test results.` |
| `enableEmoji`          | Show an emoji based on the test status                          | `boolean`                | `false`  | `false`                                        |
| `quiet`                | Suppress test output forwarding and success chatter             | `boolean`                | `false`  | `false`                                        |
| `debug`                | Show debug information                                          | `boolean`                | `false`  | `false`                                        |
| `shouldRun`            | Conditional reporting                                           | ` Suite => boolean`      | `false`  | `true`                                         |
| `reportOnEmpty`        | Send a report when no tests are run                              | `boolean`                | `false`  | `false`                                        |
| `enableDuration`       | Show the test run duration                                      | `boolean`                | `false`  | `false`                                        |
| `mentionAuthors`       | Use available Playwright git metadata to mention commit authors on failure | `boolean`       | `false`  | `false`                                        |

### Optional Test Run Health Report

The independent health reporter is available at the `@martymcfly9597/playwright-msteams-reporter/healthReporter`
subpath. Register it after the original reporter so its webhook request follows
the original summary:

```javascript
reporter: [
  ["@martymcfly9597/playwright-msteams-reporter", { webhookType: "powerautomate" }],
  ["@martymcfly9597/playwright-msteams-reporter/healthReporter", {
    webhookType: "powerautomate",
    webhookUrlEnv: "MSTEAMS_WEBHOOK_URL",
  }],
]
```

The second reporter sends a health card only when there are failures, actionable
signal evidence, runner errors, or an explicitly enabled empty-run report. A
clean signal-free run produces no follow-up. Its notification gates are
independent of the original reporter. Submission order is sequential; the
receiving service may still display messages in a different order.

The health reporter always sends the same Adaptive Card payload format; its
`webhookType` option is validated for compatibility but does not change the card.

#### CEO error-group report

The health reporter can also send a one-table summary for a leadership
audience. It uses the live Playwright suite and results supplied to the
reporter; it does not read or require the JSON reporter's output. `reportType`
defaults to `"dev"`, preserving the existing health card. Set it to `"ceo"` to
show the title, a one-line outcome summary, and a table with one row per error
group:

| Error group | Root cause | Follow-up action |
| --- | --- | --- |
| Authentication/access issues (3) | Sign-in or access was denied (SSO, HTTP 401/403). | Review identity-provider and gateway access policies. |
| Page element did not appear in time (2) | Not yet categorized | Review the detailed test report. |

Each failed test and runner error is counted in one row, and rows are sorted
by count. Failures that match a mapping rule use that rule's label, root cause,
and follow-up action. Other failures are grouped under a short, plain-language
name derived from the first line of the error, such as `Page element did not
appear in time` for a `locator.waitFor` timeout, and are marked `Not yet
categorized`. Unexpected passes get a separate row.

The first `ceoVisibleRows` rows (default 7) are shown, and a **Show all N rows**
button reveals the rest. If the card would exceed `maxPayloadBytes`, the
smallest groups merge into an **Other errors** row; the toggle counts rendered
rows, and the outcome totals still include every failure. `maxTests` applies
only to the developer card.

The package's starter rules are in [`ceo-report-mappings.json`](./ceo-report-mappings.json).
An app can pass its own JSON file with `ceoMappingsFile`; its path is resolved
from the Playwright process working directory. App rules with an existing `id`
update only the supplied fields of that built-in rule, new IDs add rules, and `{ "id": "...", "enabled": false }`
disables a built-in rule. Substring rules match case-insensitive literal text
in the sanitized test title, error, signal kinds, or categories. The first
matching rule is used for each failed test. Generated starter rules instead
use exact `errorGroupKeys` selectors, which match only their normalized error
group and avoid substring overlap. When `errorGroupKeys` is present, `match`
is ignored. Use `{count}` in `rootCause` or `action` to insert the number of
matched tests.

For example, both styles can be posted independently after the standard result
card, or register only the CEO entry (or neither health entry):

```javascript
reporter: [
  ["@martymcfly9597/playwright-msteams-reporter", { webhookType: "powerautomate" }],
  ["@martymcfly9597/playwright-msteams-reporter/healthReporter", {
    webhookType: "powerautomate",
    reportType: "dev",
  }],
  ["@martymcfly9597/playwright-msteams-reporter/healthReporter", {
    webhookType: "powerautomate",
    reportType: "ceo",
    environment: "QA",
    ceoMappingsFile: "./config/ceo-report-mappings.json",
    ceoUnmappedFile: "./test-results/ceo-unmapped.json",
    linkToResultsUrl: process.env.RESULTS_URL,
  }],
]
```

App mapping files use the same structure as the package defaults. Keep
application-specific rules in your own project's mapping file; the package
defaults stay domain-neutral. A typical file adds a rule, adjusts a built-in
rule by `id`, and disables a built-in rule:

```json
{
  "rules": [
    {
      "id": "locked-test-account",
      "match": ["test account is locked", "account locked"],
      "label": "Locked test accounts",
      "rootCause": "A locked test account blocked {count} sign-in checks.",
      "action": "Unlock or replace the affected test accounts."
    },
    { "id": "backend-error", "action": "Check the service dashboard and recent deployments." },
    { "id": "test-script-data", "enabled": false }
  ]
}
```

| Field | New rule | Notes |
| --- | --- | --- |
| `id` | Required | Up to 80 letters, digits, `.`, `_`, or `-`, starting with a letter or digit. An existing built-in `id` updates only the supplied fields. |
| `match` | Required for a new substring rule | Up to 50 case-insensitive literal substrings (up to 200 characters each). An empty array is allowed only with `errorGroupKeys`; may be omitted for exact-selector rules and built-in overrides when unchanged. |
| `errorGroupKeys` | Optional | 1–50 exact normalized group keys (up to 200 characters each). A match does not use substring matching; list multiple keys to intentionally combine groups. |
| `label` | Required | Error-group name shown in the first column (up to 160 characters). |
| `rootCause` | Required | Why the matched tests failed (up to 500 characters); `{count}` is replaced by the number of matched tests. `impact`, the field name before 0.7.0, is still accepted as an alias. |
| `action` | Required | One concrete follow-up action (up to 500 characters); `{count}` is replaced as in `rootCause`. |
| `enabled` | Optional | `false` disables the built-in rule with that `id`. |

To write a substring rule, copy a stable phrase from a failure message or
signal kind into `match`, avoiding volatile values such as IDs or timestamps.
Exact `errorGroupKeys` are preferred for generated starters. State the
confirmed cause in `rootCause` and give one next step in `action`. Built-in
rules are checked first (an override keeps its rule's position), then new
rules in file order; the first matching rule owns a failed test. Mapping files
are limited to 1 MiB and 10,000 literal substring terms; there is no fixed
rule-count limit. Exact selectors do not use the literal-term budget. A disable
entry for an unknown `id`, or a new rule missing a required field, fails
reporter startup.

##### Categorizing new errors

Set `ceoUnmappedFile` to have each CEO run write the error groups that matched
no rule to a JSON file, each with a ready-to-paste starter rule:

```json
{
  "instructions": "These error groups matched no CEO mapping rule. ...",
  "uncategorized": [
    {
      "count": 2,
      "error": "Error: Failed to open settings",
      "examples": ["Settings > opens the settings page", "Settings > saves changes"],
      "rule": {
        "id": "failed-to-open-settings",
        "match": [],
        "errorGroupKeys": ["error:failed to open settings"],
        "label": "Failed to open settings",
        "rootCause": "Not yet categorized",
        "action": "Review the detailed test report."
      }
    }
  ]
}
```

To categorize a group, copy its `rule` into the `rules` array of your
`ceoMappingsFile` and replace `rootCause` and `action` with the confirmed root
cause and follow-up action; you can also rename `label`. To show related groups
as one row, list their `errorGroupKeys` in a single rule and leave `match` as
an empty array. On the next run, those failures use your wording and leave the
file. The card and sidecar use the same classification for a run. The file is
rewritten on every CEO run, including clean runs, so it lists only the latest
run's uncategorized errors. Missing directories are created. If the sidecar
refers to either the custom or bundled mappings, even through a symbolic link,
linked directory, or hard link, the reporter skips the write without blocking
the card. Other write failures are logged and do not block the card either.
Missing-message failures have a separate row and are not listed in this
file; a real diagnostic such as `Error: Missing` remains its own group.
Application errors such as `Panel has been closed` also keep their own group;
they are not reported as browser closures.

Append copied rules after existing rules to preserve first-match precedence
for substring rules. Exact selectors match only their listed group keys and
do not depend on rule ordering relative to other generated selectors.
Failures without a meaningful error message get their own row and are not
included in this file.

Keep mappings factual and action-oriented. Unmapped error text is sanitized
before it is displayed, and the report does not send test details to an AI
service.

To disable one health-card style, remove that reporter entry; remove all health reporter entries to disable the health report. To stop automatic evidence capture without changing reporting, remove or disable the consumer fixture that calls `captureEnvSignals()`. Removing `record()` calls stops only manually added signals; the original reporter remains independent.

Signals are consumer-provided Playwright annotations using the
`env-signal:<kind>` prefix by default. The reporter does not capture browser or
network activity. `TestResult.annotations` requires Playwright 1.52 or later;
older versions show evidence as unavailable and do not infer a cause. Signal
capture is optional and separate from reporter setup; see the helper below.

### Optional Environment Signal Capture

The opt-in helper is available from
`@martymcfly9597/playwright-msteams-reporter/healthCapture`. It composes with the fixture
exports already used by a project; it does not replace `page`, `context`, or
other fixtures. Each consumer creates its own capture instance and policy.

```typescript
import { test as base } from "@playwright/test";
import { captureEnvSignals } from "@martymcfly9597/playwright-msteams-reporter/healthCapture";

type Fixtures = { environmentEvidence: void };

export const test = base.extend<Fixtures>({
  environmentEvidence: async ({ page, context }, use, testInfo) => {
    const capture = captureEnvSignals({
      page,
      context,
      testInfo,
      options: {
        includeHosts: ["app.acme.example", "api.acme.example"],
        excludeUrls: ["https://api.acme.example/health"],
      },
    });
    try {
      await use(undefined);
    } finally {
      capture.dispose();
    }
  },
});
```

Tests must import this extended `test` and request the lazy fixture:

```typescript
import { expect } from "@playwright/test";
import { test } from "./fixtures";

test("records environment evidence", async ({ environmentEvidence }) => {
  expect(environmentEvidence).toBeUndefined();
});
```

JavaScript and BDD-style fixture modules can compose the same helper using
CommonJS without replacing their existing fixture exports:

```javascript
const { test: base } = require("@playwright/test");
const { captureEnvSignals } = require("@martymcfly9597/playwright-msteams-reporter/healthCapture");

exports.test = base.extend({
  environmentEvidence: async ({ page, context }, use, testInfo) => {
    const capture = captureEnvSignals({ page, context, testInfo });
    try {
      await use(undefined);
    } finally {
      capture.dispose();
    }
  },
});
```

Request the fixture from the exported `test` to start capture for that test:

```javascript
const { expect } = require("@playwright/test");
const { test } = require("./fixtures");

test("records environment evidence", async ({ environmentEvidence }) => {
  expect(environmentEvidence).toBeUndefined();
});
```

By default, capture is limited to the starting page's host, or the project's
`baseURL` when the page is still `about:blank`. If neither is available, the
helper discovers the host from the first main-frame navigation. Configure
`includeHosts` for additional exact hostnames. `excludeHosts` excludes exact hostnames and
`excludeUrls` excludes a URL path and its descendants. Defaults ignore HTTP
401/403 responses, unrelated hosts, and abort/cancel request failures. HTTP
5xx, remaining request failures, page errors, and console errors become generic
signals. An optional `classifiers` list can add application-owned kinds, such
as a visible service-busy message; no application-specific classifiers or host
rules are built in. Browser-generated resource-load console errors correlated
with ignored 401/403 responses are suppressed; application console errors remain
eligible evidence.

Each capture instance has independent filters, classifiers, sanitization, and
retention limits. Descriptions are sanitized before being retained or appended
to `testInfo.annotations`; kinds must be safe identifier-like values. The
defaults cap evidence at 20 events, 5 per kind, and 300 characters per
description. Passing-test evidence is omitted unless `retainOnPass` is enabled.
The helper observes page errors, console errors, browser-context responses and
request failures, including pages opened later as popups. It does not change
requests, routing, authentication, assertions, outcomes, or test timeouts. On
test-budget exhaustion it adds `env-signal:test-timeout` without altering the
test result.

Capture options:

| Option | Default | Meaning |
| --- | --- | --- |
| `annotationPrefix` | `env-signal:` | Safe annotation prefix; coordinate it with the health reporter's `annotationPrefix`. |
| `includeHosts` | Starting page host, project `baseURL` host, or first main-frame navigation host | Exact hostnames to observe; configure additional app/API hosts per consumer. |
| `excludeHosts` / `excludeUrls` | `[]` | Exact host exclusions and URL path-prefix exclusions. |
| `ignoredHttpStatuses` | `[401, 403]` | Response statuses ignored before custom classification; matching browser-generated resource-load console errors are also suppressed. |
| `classifiers` | `[]` | Ordered event classifiers; return `{ kind, description? }` or `undefined`. Returning `undefined` allows generic rules to run. |
| `sanitizeText` | Built-in sanitizer | Consumer sanitizer applied after built-in masking to retained descriptions. A thrown or non-string result omits the detail. |
| `maxEvents` / `maxEventsPerKind` | `20` / `5` | Total and per-kind retained signal caps; each must be an integer from `1` to `200`. |
| `maxDescriptionLength` | `300` | Retained description limit; integer from `1` to `2000` characters. |
| `retainOnPass` | `false` | Keep evidence from passing tests. |

The helper does not automatically observe `APIRequestContext`. For an existing
structured API logger, call `record()`; its supplied URL is subject to the host
filter and retention caps:

```typescript
capture.record({
  kind: "api-timeout",
  url: "https://api.acme.example/orders",
  description: "Synthetic API request exceeded its budget",
});
```

Built-in masking covers common bearer/JWT and signed-URL forms, but cannot
identify arbitrary application secrets or personal data. Provide `sanitizeText`
for domain-specific values and keep classifier and sanitizer callbacks pure and
side-effect free: a candidate browser diagnostic may be classified and
sanitized before a matching response suppresses it. Do not place raw traces,
private URLs, or unbounded logger output in annotations.
The helper creates no attachments and writes no output itself.

### Package and Sharded-Run Verification

Run `npm run test:package` to build and pack the artifact, then exercise its
CommonJS/ESM entry points, TypeScript declarations, and fixture composition in
temporary consumers. The command uses only a local HTTP receiver and synthetic
tests; it does not contact a Teams endpoint or inspect application reports. The
release gate covers Playwright 1.45 and the repository's locked version.

Blob-report merging is outside this release gate. In a sharded workflow, send
notifications from the final merge run rather than every shard, and verify
that your Playwright version preserves the annotations needed by the health
report before relying on signal classifications. Older versions may report
evidence as unavailable. This package-level gate does not validate adoption in
any particular application.

Health reporter options:

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Set `false` to disable this reporter. |
| `annotationPrefix` | `env-signal:` | Annotation prefix; the non-empty prefix is removed before category matching. |
| `categories` | Built-in categories | Replaces, rather than merges with, the built-in taxonomy. `[]` disables all known-kind mappings; signals still count in `Other signals`. |
| `errorPatternsFile` | Built-in patterns | Path to a JSON file `{ "errorPatterns": [...] }` that replaces the built-in failure-text patterns (see below). |
| `title` / `environment` | `Test Run Health` / none | Card title and optional environment label. |
| `reportType` | `dev` | `dev` sends the developer card; `ceo` sends the [CEO error-group report](#ceo-error-group-report). |
| `ceoMappingsFile` | Built-in rules | CEO report only. JSON file whose rules extend or override the built-in mappings. |
| `ceoVisibleRows` | `7` | CEO report only. Error-group rows shown before the **Show all** button (`1` to `100`). |
| `ceoUnmappedFile` | none | CEO report only. JSON file rewritten on each run with uncategorized error groups and starter rules. |
| `maxTests` | `5` | Developer card only. Maximum failed-test detail groups (`0` to `100`); aggregate counts are not capped. |
| `maxPayloadBytes` | `26000` | Complete serialized envelope limit (`4096` to `26000` UTF-8 bytes). Details are omitted deterministically before counts are changed. |
| `testLabel` | Test title path | Optional function mapping a test to its displayed label. Invalid/throwing labels fall back to the title path. |
| `sanitizeText` | Built-in sanitizer | Optional function applied after built-in sanitization and before output clipping. It receives the complete text for a detail, including newlines; its output is sanitized again. Throwing or non-string results omit that detail. |
| `resultsLinkPolicy` | `strip-query` | `strip-query` removes query and fragment; `preserve` intentionally retains them. |
| `notifyOnSuccess` | `true` | `false` suppresses passing runs, including signal-only all-pass runs. It does not suppress failed runs or runner errors. |
| `reportOnEmpty` | `false` | Allows a card for an empty run; runner errors are reported even when no suite began. |
| `shouldRun` | always | Optional suite predicate. A false result suppresses this health card only. |
| `quiet` / `debug` | `false` / `false` | `quiet` suppresses the one-line health summary; `debug` logs the card after sanitization. Neither forwards test stdout/stderr. |
| `webhookUrl`, `webhookUrlEnv`, `webhookTimeoutMs`, `webhookType` | Same as the original reporter | Destination precedence and timeout validation are shared with the original reporter. `webhookType` is validated but does not change the health card payload. |

### Failure-text patterns

Some failures leave no signal annotation, such as a first `page.goto` that cannot
resolve the app's host. The health reporter therefore also tests the first error
of each failed test against patterns. The built-in pattern matches Chromium
navigation errors (`net::ERR_NAME_NOT_RESOLVED`, `ERR_CONNECTION_REFUSED`,
`ERR_CONNECTION_TIMED_OUT`, `ERR_ADDRESS_UNREACHABLE`, `ERR_INTERNET_DISCONNECTED`)
and reports `🌐 Network: App unreachable from this network` as environment-suspect.

To replace the built-in patterns, set `errorPatternsFile` to a JSON file:

```json
{
  "errorPatterns": [
    {
      "match": "Gateway Timeout",
      "category": "Gateway",
      "assessment": "environment",
      "message": "Gateway timed out"
    }
  ]
}
```

`match` is a regular expression source, `assessment` is `environment`, `regression`
or `undetermined` (default), and `message` is a short line shown on the card. Each
match keeps its own category and assessment. A pattern whose `category` has the same
name as a signal category is grouped with it, and is treated as noise when that
category is marked `noise`. An invalid entry throws a configuration error naming its
index.

Categories are ordered; the first category with a matching kind pattern wins.
Patterns match the entire kind, case-sensitively. `*` is the only wildcard;
other characters are literal. Category names must be unique, and `Other signals`
is reserved. A noise category cannot also specify an assessment. Custom
categories replace the defaults. For example:

```javascript
categories: [
  { name: "Service availability", kinds: ["http-5xx", "net-fail"], assessment: "environment" },
  { name: "Known background noise", kinds: ["sso-ambient-*"], noise: true },
]
```

Built-in kinds are `sso-*`, `http-auth`, `auth-*`, `http-5xx`, `net-fail`,
`test-timeout`, `page-error`, and `console-error`. Authentication/backend kinds
are labeled **environment-suspect**, not proven causes. Timeouts and application
errors are undetermined by default. A failure with both assessed and undetermined
signals is mixed; no evidence, unknown-only evidence, and unsupported annotations
remain undetermined. Noise is context, never a failure cause.

Failure assessments use exactly the tests whose Playwright `outcome()` is
`unexpected`; these four assessments partition that failed-test count. Category
and kind counts are evidence counts and may overlap across categories, but a test
counts once within each category/kind. Signals from superseded retry attempts are
shown separately and do not change final-failure assessments. A recovered flaky
test is counted as recovered, not as an expected pass.

The default category assessments are best-effort heuristics, not proof of root
cause. Authentication and backend/network observations are environment-suspect;
timeouts, application errors, unknown signals, missing evidence, and conflicting
assessments remain undetermined or mixed. Consumers can supply ordered categories
to change the assessment policy or mark known ambient signals as noise. Do not
classify a signal as noise unless that policy is appropriate for the application.

Text and assertion details are sanitized and bounded, but the renderer cannot
guarantee removal of arbitrary application-specific secrets or personal data.
Consumers should provide `sanitizeText` for domain-specific secrets and should
not use `resultsLinkPolicy: "preserve"` for signed URLs unless sharing them in the
card is intended. The card payload is bounded to at most 26,000 UTF-8 bytes;
detail rows may be omitted while aggregate counts remain complete.

### Delivery timeout and failures

Each notification has a `webhookTimeoutMs` deadline covering the HTTP request
and any response-body consumption. The default is `10000` milliseconds when omitted
or `undefined`. Values must be integers from `1` through `2147483647`; zero,
negative, fractional, non-finite, and out-of-range values are configuration errors.
There is no unbounded or zero-disables-timeout mode.

Request failures, timeouts, and response-body failures settle without changing
test outcomes. Failures always log `Failed to send message`; redacted error and
response details are logged only with `debug: true` and are limited to 1000
characters after redaction. Successful response bodies are not read by default.
With `debug: true` and `quiet: false`, the body is read within the timeout and
success details are logged. No delivery retries are made, avoiding duplicate
notifications when an endpoint accepted a message before failing.

Invalid configuration and errors in `shouldRun` or result-link callbacks are not
swallowed by transport handling.

Playwright awaits reporters in configuration order. A timed-out delivery settles
before the next reporter begins; each delivery has its own deadline. Ordered HTTP
submission does not guarantee Teams or Power Automate display order.

### Logging and privacy

Diagnostic options and card dumps require `debug: true`. Setting
`NODE_ENV=development` alone does not enable them.

| Output | `quiet: false` | `quiet: true` |
| --- | --- | --- |
| Reporter startup banner | Shown | Shown |
| Forwarded test stdout/stderr | Shown | Suppressed |
| Success message and response text | Only with `debug: true` | Suppressed |
| Concise failure message | Shown | Shown |
| Failure details and response text | Only with `debug: true` | Only with `debug: true` |
| Options and card dumps | Only with `debug: true` | Only with `debug: true` |

The configured webhook URL and its canonical `URL.href` form (including removal
of default ports and hostname normalization) are replaced with `<redacted>` in diagnostic dumps,
response text, and individual forwarded test-output chunks. The destination and
delivered card are not modified. Matching also covers their JSON-string-escaped
forms. This is not a general secret or PII filter: other encoded or partial URL
forms, fragments split across output chunks,
signed results links, and application-provided content require consumer-side
sanitization. Other reporters and Playwright artifacts are outside this logging
filter; avoid putting webhook secrets in published configuration artifacts.

### Mention users

With the `mentionOnFailure` option, you can mention users in the Microsoft Teams channel when a test fails. Provide email addresses as a comma-separated string.

### Mention users with the Power Automate connector

You can mention users by providing their email addresses when using the Power Automate connector. The reporter will replace the `{mentions}` placeholder in the `mentionOnFailureText` with the mentioned users.

```javascript
{
  mentionOnFailure: "qa1@example.com,qa2@example.com",
  mentionOnFailureText: "{mentions} check those failed tests!"
}
```

### Mention users with a Teams webhook

The format can be either the full name and email (`"Full name <email>"`) or just the email address (`email`). The reporter will replace the `{mentions}` placeholder in the `mentionOnFailureText` with the mentioned users.

```javascript
{
  mentionOnFailure: "QA Team <qa@example.com>,qa@example.com",
  mentionOnFailureText: "{mentions} check those failed tests!"
}
```

### Link to the results

With the `linkToResultsUrl` option, you can provide a link to the test results. For example, you can view the test results on your CI/CD platform.

Use the optional `links` array to add more buttons, such as a CI run and a
published HTML report. Each link needs non-empty `text` and an absolute HTTP(S)
`url`, provided as a string or a function returning a URL. Extra link buttons
appear after the results link and before the failure-only link. The reporter
does not publish or host the linked report.

```typescript
{
  linkToResultsUrl: "https://ci.example/runs/123",
  links: [
    { text: "CI run", url: "https://ci.example/runs/123" },
    { text: "HTML report", url: () => process.env.REPORT_URL ?? "" },
  ],
  linkUrlOnFailure: "https://ci.example/runs/123/failures",
}
```

### Conditional reporting (shouldRun)

Example (report only from jenkins runs - project name set as 'dev\_\_jenkins'):

```javascript
shouldRun: (suite) => {
  if (suite.suites[0].project()?.name.includes("_jenkins")) return true;

  return false;
};
```

#### Github

```javascript
{
  // The link to your GitHub Actions workflow run
  linkToResultsUrl: `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
}
```

#### Azure Devops

```javascript
{
  // The link to your Azure DevOps pipeline run (add &view=artifacts&type=publishedArtifacts to access linked artifacts directly)
  linkToResultsUrl: `${process.env.AZURE_SERVER_URL}/${process.env.AZURE_PROJECT}/_build/results?buildId=${process.env.AZURE_RUN_ID}`,
}
```

Make sure to provide the environment variables in your Azure DevOps pipeline:

```yaml
- script: npx playwright test
  displayName: "Run Playwright tests"
  name: "playwright"
  env:
    CI: "true"
    AZURE_SERVER_URL: $(System.CollectionUri)
    AZURE_PROJECT: $(System.TeamProject)
    AZURE_RUN_ID: $(Build.BuildId)
```

### Combine the reporter with the Playwright Azure Reporter

You can combine the Microsoft Teams reporter with the Playwright Azure Reporter to link to the test plan results on Azure DevOps. The following example shows how you can combine both reporters:

```typescript
import { defineConfig } from "@playwright/test";
import type { AzureReporterOptions } from "@alex_neo/playwright-azure-reporter";
import type { MsTeamsReporterOptions } from "@martymcfly9597/playwright-msteams-reporter";

export default defineConfig({
  reporter: [
    ["list"],
    // First define the Azure reporter
    [
      "@alex_neo/playwright-azure-reporter",
      {
        ...
      },
    ],
    // Then define the Microsoft Teams reporter
    [
      '@martymcfly9597/playwright-msteams-reporter',
      {
        webhookUrl: "<webhookUrl>",
        // Instead of providing the URL directly, you need to provide a function that returns the URL.
        // The AZURE_PW_TEST_RUN_ID variable is only available once the Azure reporter has run.
        linkToResultsUrl: () => `${process.env.AZURE_SERVER_URL}/${process.env.AZURE_PROJECT}/_testManagement/runs?runId=${process.env.AZURE_PW_TEST_RUN_ID}&_a=runCharts`,
        linkToResultsText: "View test plan results",
      }
    ]
  ]
});
```

Make sure to provide the environment variables in your Azure DevOps pipeline:

```yaml
- script: npx playwright test
  displayName: "Run Playwright tests"
  name: "playwright"
  env:
    CI: "true"
    AZURE_SERVER_URL: $(System.CollectionUri)
    AZURE_PROJECT: $(System.TeamProject)
    AZURE_RUN_ID: $(Build.BuildId)
```

<br />

[![Visitors](https://api.visitorbadge.io/api/visitors?path=https%3A%2F%2Fgithub.com%2FMartyMcFly9597%2Fplaywright-msteams-reporter&countColor=%23263759)](https://visitorbadge.io/status?path=https%3A%2F%2Fgithub.com%2FMartyMcFly9597%2Fplaywright-msteams-reporter)
