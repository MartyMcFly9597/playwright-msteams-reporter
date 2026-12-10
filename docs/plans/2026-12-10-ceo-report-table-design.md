# CEO Report Table Design

## Goal

Make the CEO health card readable at a glance: one table row per error group with three columns, **Error group**, **Root cause**, and **Follow-up action**. Give teams a repeatable way to turn uncategorized errors into mapping rules.

## Problem

The first CEO card rendered each issue group as several paragraphs. Uncategorized failures appeared as raw error text (including locator details) with "Cause unconfirmed" and "Next:" lines. Only three groups were shown, so most groups were reduced to an "additional issue groups omitted" note, and the card offered no path to categorize them.

## Card

The title and outcome line are unchanged. A table follows:

| Error group | Root cause | Follow-up action |
| --- | --- | --- |
| Rule label (count) | Rule `rootCause` | Rule `action` |

- Each group is one row. Rows are sorted by count (largest first), then by label. Long text wraps inside its cell.
- The first `ceoVisibleRows` rows (default 7) are visible. The remaining rows sit in a hidden container. A "Show all N error groups" button (`Action.ToggleVisibility`) reveals them, and a "Show fewer" button hides them again. There is no row cap. When the Teams payload budget (`maxPayloadBytes`) cannot hold every row, the smallest groups merge into a final "Other errors (N)" row. If even that does not fit, the results link is dropped, then the card falls back to an omitted-groups note.
- The card uses Adaptive Card version 1.6, matching the main results card, because tables require 1.5 or later.
- `maxTests` continues to limit the developer card only.

## Rules Are Categories

A mapping rule defines a category: `label` is the Error group name, `rootCause` fills the Root cause column, and `action` fills the Follow-up action column. Several `match` strings can feed one category. `{count}` is still substituted in `rootCause` and `action`.

`rootCause` replaces `impact`. `impact` remains accepted as an alias when `rootCause` is absent, so existing mapping files keep working. The alias is normalized at load time, so an override that supplies only `impact` still replaces a built-in rule's `rootCause`. Built-in rules are reworded to describe causes.

## Uncategorized Errors

A failure that matches no rule gets a short name taken from the first line of its first error. That line has already been sanitized.

1. Leading `Error:`-style prefixes and leading symbols or emoji are removed.
2. If the line reads `<step message>: <Playwright call detail>`, only the step message is kept.
3. Otherwise, common Playwright messages get plain names, for example "Test timed out", "Page element did not appear in time", or "Expected page element was not visible".
4. Otherwise, the cleaned line is used, clipped to 100 characters.

Groups are keyed by the lowercased name with digit runs normalized, so values such as timeouts or IDs do not split groups. The Root cause column shows "Not yet categorized". The action is "Review the detailed test report.", or "Review the test run log." when a group contains only runner errors.

Runner errors (`onError`) use the same rules and naming, so they become rows like any other group. Runner errors beyond the stored limit appear as one "Run errors not recorded" row. Unexpected passes stay a separate group.

## Categorization Loop

The new option `ceoUnmappedFile` is a path resolved from the working directory. On every CEO run, the reporter overwrites that file with one entry per uncategorized group. Each entry holds its count, its first error line, up to three example test names, and a ready-to-paste `rule` (`id`, `match`, `label`, `rootCause`, `action`) that passes mapping validation. A run with no uncategorized groups writes an empty list, so stale entries do not linger. Unless `quiet` is set, the reporter logs one line with the number of groups and the path. A write failure is logged and does not block the card.

The team copies a rule into its `ceoMappingsFile`, writes the root cause and action, and merges related rules by combining their `match` strings. On the next run those failures appear as categorized rows and drop out of the file. The goal is an empty file.

Stub `match` strings come from the group name. For a plain Playwright name, the stub uses a stable fragment of the original message instead. Digits are avoided where possible so the rule keeps matching on later runs.

## Data and Safety

Error text is sanitized once with the built-in and custom sanitizers before naming, matching, or file output. Card text is Markdown-escaped at render time. Runner errors stored pre-sanitized and pre-escaped are unescaped and are not passed through the custom sanitizer a second time. No test data is sent to an external service. The unmapped file is opt-in and written locally.

## Validation

Unit tests cover:

- the table structure and header
- row order and the visible-row toggle
- payload-budget merging and fallbacks
- `rootCause` and the `impact` alias, including overrides
- uncategorized naming and digit normalization
- unexpected passes
- runner-error rows
- sanitization and escaping
- the unmapped file: stubs load as valid mappings and categorize the same failures on a second run

Reporter tests cover option validation and file writing. The full Jest suite, the build, and packaged-artifact tests run before release.
