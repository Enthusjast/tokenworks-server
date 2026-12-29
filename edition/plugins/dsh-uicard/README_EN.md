# USTC uicard fence plugin

Renders settled ```` ```uicard ```` fences in place through DSH's official `conversation.chat.markdown.fence` HOC slot. It does not scan private DOM, patch the Markdown renderer, or enable raw HTML. Text is emitted as React children and SVG is generated only from validated numbers; `dangerouslySetInnerHTML` is not used.

## Input contract

The fence body is one JSON object. `type` is required. Every card accepts this shared envelope:

| Field | Type and constraints | Default / purpose |
| --- | --- | --- |
| `title` | Optional string, at most 200 characters | Card title |
| `cap` | Optional string, at most 500 characters | Supporting caption |
| `tone` | `neutral` / `info` / `success` / `warn` / `danger` | `neutral`; semantic card tone |
| `icon` | String from the icon whitelist | Optional heading icon; unknown values degrade locally to `box` |
| `badge` | Optional non-empty string, at most 40 characters | Heading label/badge using the card tone |
| `density` | `compact` / `comfortable` | `comfortable`; spacing density |

These fields work on every old and new card type. Colors reference DSH theme variables or derive from them with `color-mix`; the JSON does not change between light and dark themes.

```json
{
  "type": "flow-v",
  "title": "Release checks",
  "cap": "Ready to merge after completion",
  "tone": "success",
  "icon": "shield",
  "badge": "Verified",
  "density": "compact",
  "steps": [
    { "t": "Unit tests", "s": "49 passing", "icon": "check" },
    { "t": "Real-client review", "icon": "arrow-right" }
  ]
}
```

## Card types

### Existing types (backward compatible)

- `flow-h` / `flow-v`: `steps` contains 1–6 `{t,s?,icon?}` items.
- `tree`: `root` is `{t,icon?}` and `children` contains 1–24 `{t,s?,icon?}` items; exactly two levels.
- `compare`: `left` and `right` are `{t,s?,icon?,points}` with 1–4 points per side; a point is a string or `{t,s?}`.
- `kv`: `items` contains 1–32 `{k,v,s?}` rows; `v` may be an empty string.

### `chart`: bar and line charts

`kind` is `bar` or `line`; `labels` contains 1–12 non-empty strings (up to 80 characters each); `series` contains 1–4 `{name,data,tone?}` objects; optional `unit` is at most 24 characters. Every `data` array must have exactly the same length as `labels`. Values must be finite numbers with an absolute value no greater than `1e12`. A single series omits the legend; multiple series display one. Unspecified series tones use a fixed semantic palette order. The SVG scales to its container and supports negative values.

```json
{
  "type": "chart",
  "kind": "bar",
  "title": "Quarterly visits",
  "tone": "info",
  "icon": "chart",
  "badge": "2026",
  "labels": ["Q1", "Q2", "Q3"],
  "series": [
    { "name": "Web", "data": [12, 18, 16], "tone": "info" },
    { "name": "Desktop", "data": [8, 11, 15], "tone": "success" }
  ],
  "unit": "10k"
}
```

A line chart uses the same structure with `kind` set to `line`:

```json
{
  "type": "chart",
  "kind": "line",
  "labels": ["Mon", "Tue", "Wed"],
  "series": [{ "name": "Latency", "data": [42, 36, 39] }],
  "unit": "ms"
}
```

### `table`: data table

`headers` contains 1–8 non-empty strings. `rows` contains 1–50 rows, each an array with exactly as many cells as `headers`. A cell is a string of at most 500 characters or a finite number with an absolute value no greater than `1e12`; empty strings are allowed. Wide tables scroll inside the card instead of widening the message page, and long cell text wraps.

```json
{
  "type": "table",
  "title": "Check results",
  "tone": "info",
  "density": "compact",
  "headers": ["Check", "Result", "Notes"],
  "rows": [
    ["Type check", "Passed", "No errors"],
    ["Tests", 49, "All passed"]
  ]
}
```

### `timeline`: ordered events

`events` contains 1–20 `{time,t,s?,icon?,tone?}` items. `time` is non-empty display text (up to 80 characters), `t` is the title, and `s` is supporting text. Item `tone` defaults to `neutral`. Events retain array order.

```json
{
  "type": "timeline",
  "title": "Release progress",
  "events": [
    { "time": "09:00", "t": "Build complete", "s": "Artifacts generated", "icon": "check", "tone": "success" },
    { "time": "10:30", "t": "Awaiting review", "icon": "clock", "tone": "warn" }
  ]
}
```

### `metric`: KPI grid

`items` contains 1–8 `{label,value,delta?,tone?,icon?}` objects. `label` is at most 80 characters; `value` is a non-empty string or finite number; optional `delta` is non-empty display text of at most 40 characters, such as `+12%`; item `tone` defaults to `neutral`. Grid columns wrap with the container.

```json
{
  "type": "metric",
  "title": "Service overview",
  "density": "comfortable",
  "items": [
    { "label": "Success rate", "value": "99.9%", "delta": "+1.2%", "tone": "success", "icon": "trending-up" },
    { "label": "Mean latency", "value": 42, "delta": "-8ms", "tone": "info", "icon": "clock" },
    { "label": "Alerts", "value": 0, "tone": "neutral", "icon": "shield" }
  ]
}
```

### `callout`: semantic note

`text` is required and limited to 1000 characters. Envelope fields such as `title`, `icon`, and `badge` are optional. The card `tone` controls the border, icon, badge, and background and defaults to `neutral`; an omitted icon defaults to `info`.

```json
{
  "type": "callout",
  "title": "Before upgrading",
  "text": "Back up conversation data before installing the new version.",
  "tone": "warn",
  "icon": "alert",
  "badge": "Important",
  "density": "compact"
}
```

## Icons, limits, and fallback

The icon whitelist is `chip`, `cpu`, `database`, `image`, `code`, `search`, `shield`, `box`, `users`, `git-branch`, `file`, `clock`, `arrow-right`, `check`, `alert`, `info`, `trending-up`, `trending-down`, `calendar`, `table`, `chart`, `star`, and `flag`. Unknown icons become `box` without invalidating otherwise useful content.

Ordinary titles/text are limited to 200 characters and supporting text to 500. Array sizes, chart numbers, and table shape use the per-type limits above. Invalid JSON, unknown `type`, missing required fields, empty arrays, non-finite numbers, excessive counts, and overlong input produce a visible diagnostic plus readable Markdown: numbered lists for flow, indented lists for tree, GFM tables for compare/kv/chart/table/metric, lists for timeline, quotes for callout, and the original source when no projection is possible.

Each fence accepts up to 262,144 UTF-16 code units. Oversized input, charts or tables exceeding their dimension limits show a source preview. Fallbacks are limited to 8,192 code units with an ellipsis for truncated text.

Streaming fences retain the official source block and are parsed only after they settle.

## Build and test

```bash
npm install
npm run check
npm run lint
npm test
```

`lib/` contains packaged build artifacts. `npm test` rebuilds first, then runs schema tests, real React server rendering, SVG/responsive-CSS structural checks, streaming gates, and registration tests. In-client two-card placement, light/dark appearance, and 390px visual acceptance remain separate steps; unit tests do not replace them.
