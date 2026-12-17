/**
 * Paper styles for the print document.
 *
 * The document is a clone of the rendered conversation inside a hidden frame,
 * so the host's own stylesheets already apply. These rules undo the screen
 * layout (a clipped scrollport), reveal what the screen folds away, and keep
 * short atomic blocks off a page boundary.
 *
 * Attributes are matched exactly as the web client renders them, so the rules
 * survive a class-hash change; `[class*=]` appears only where the client
 * exposes no attribute at all.
 */
export const PRINT_CSS = `
@page { size: A4; margin: 14mm 12mm; }

html, body {
  margin: 0 !important;
  padding: 0 !important;
  height: auto !important;
  overflow: visible !important;
  background: #ffffff !important;
  color-scheme: light !important;
}

.dsh-export-doc {
  width: 100%;
}

/* The on-screen transcript is one clipped scrollport; on paper it is a column. */
.dsh-export-doc [data-conversation-region],
.dsh-export-doc [data-conversation-content],
.dsh-export-doc [data-conversation-scroll],
.dsh-export-doc [data-chat-flow] {
  height: auto !important;
  max-height: none !important;
  min-height: 0 !important;
  overflow: visible !important;
}

/* Finished steps are folded with hidden="until-found", which Chrome implements
   as content-visibility rather than display. Revealing only display leaves a
   blank page; both properties have to be reset. */
.dsh-export-doc [data-chat-flow] [hidden] {
  content-visibility: visible !important;
  contain-intrinsic-size: auto !important;
}
.dsh-export-doc [data-chat-flow] [hidden]:not([hidden='until-found']) {
  display: block !important;
}

/* A Turn's step group is capped on screen at min(400px, 50vh) with its own
   scrollbar. On paper it has to grow to its full height, which is exactly what
   the client's 完全展开 mode renders. Tool output boxes nested inside stay
   capped: they are per-command excerpts, not the group's own height. */
.dsh-export-doc [data-step-process-body] {
  max-height: none !important;
  overflow-y: visible !important;
  scrollbar-gutter: auto !important;
}

/* A printed page cannot open a details element. */
.dsh-export-doc details:not([open]) > *:not(summary) {
  display: block !important;
}

/* Background fills carry meaning in code blocks and callouts. */
.dsh-export-doc * {
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}

/* Pointer chrome has no meaning on paper. */
.dsh-export-doc [data-chat-turn-spacer],
.dsh-export-doc [role='tooltip'],
.dsh-export-doc [role='menu'] {
  display: none !important;
}

/* Disclosure headers are buttons; keep their text and drop the control skin. */
.dsh-export-doc button {
  background: none !important;
  border: 0 !important;
  padding: 0 !important;
  color: inherit !important;
  font: inherit !important;
  text-align: left !important;
}

/* Wide tables and command lines were clipped horizontally on screen. */
.dsh-export-doc table {
  width: 100% !important;
  table-layout: auto !important;
}
.dsh-export-doc td,
.dsh-export-doc th {
  white-space: normal !important;
  overflow-wrap: anywhere;
}
.dsh-export-doc [class*='_tableScroll'],
.dsh-export-doc .md-table-wide {
  overflow: visible !important;
  max-width: none !important;
}
.dsh-export-doc pre,
.dsh-export-doc code {
  white-space: pre-wrap !important;
  overflow-wrap: anywhere;
}

/* Keep atomic blocks whole; let long code flow so an oversized block cannot
   leave half a page empty. */
.dsh-export-doc table,
.dsh-export-doc blockquote,
.dsh-export-doc img {
  break-inside: avoid;
}
.dsh-export-doc pre {
  break-inside: auto;
}
.dsh-export-doc h1,
.dsh-export-doc h2,
.dsh-export-doc h3,
.dsh-export-doc h4 {
  break-after: avoid;
}
.dsh-export-doc img {
  max-width: 100% !important;
  max-height: 220mm !important;
}
`
