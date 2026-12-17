# dsh-export-pdf

[简体中文](README.md)

Export the whole conversation from the composer’s “+” menu. The Windows desktop application generates a PDF with selectable text using Electron.

## Usage

1. Open the conversation to export.
2. Choose "+" → "指令" → "打印 PDF", or type `/printpdf`.
3. The status banner reports that earlier records are loading; a save dialog opens when loading finishes.
4. Choose where to save the PDF. In a browser, choose “Save as PDF” in the print dialog.

## How it works

On Windows the print layout contains just the cloned conversation. Saving or cancelling removes the clone. Browsers use the separate print frame described below.

- **Backfill first**: every earlier page is loaded through `loadOlder()` before printing, so the export is always the whole conversation. Export is refused while a turn is still running.
- **Clone into an off-screen frame**: the rendered conversation region (`[data-conversation-region="chat"]`) is cloned into a same-origin iframe (A4, 794×1123) together with its `<link>`/`<style>`, fonts and theme attributes, then `window.print()` runs on that frame. The live page is untouched: scroll position, composer and expanded rows stay as they were.
- **Print stylesheet**: A4 with 14mm/12mm margins; buttons, overlays and process-row toolbars hidden; collapsed process bodies expanded; wide tables and long code wrap; short blocks avoid page breaks.
- **Images**: kept at their rendered size (`loading="lazy"` is switched to `eager`, otherwise an off-screen frame never loads them).

## Known limitations

- **Whole conversation only**: no "recent N" or "selected range" export. Long sessions need a moment to backfill; history is capped at 200 pages, beyond that the export stops with "conversation too long".
- Only available in the conversation view; fork/trajectory views ask you to switch back.
- Pagination belongs to the browser: no page numbers, no table of contents, no merging several conversations.
- You can cancel in the save or print dialog.
- Depends on DSH's conversation DOM anchors (`data-conversation-region`, `data-chat-flow`, `data-step-process-body`, …) and runtime class names; re-test on every DSH upgrade.

## Development

```sh
npm install --no-save esbuild@0.28.2
node build.mjs        # writes lib/index.js and lib/client.js
npm test              # smoke test: module id, injected modules, command row, status seat
```

`src/` is the only source of truth; `lib/` is the shipped artifact and both are committed. `lib/client.js` stays unminified — audit reports cite it by line.

## License

MIT. See [LICENSE](LICENSE).
