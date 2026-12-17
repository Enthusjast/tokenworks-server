window.__ModuleLoader__.load({ id: "@ustc/dsh-export-pdf", factory: (require) => { var module = { exports: {} }; var exports = module.exports;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.ts
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(index_exports);

// src/client/controller.ts
var import_dsh_client_store = require("@deepseek-ai/dsh-client-store");

// src/client/print-css.ts
var PRINT_CSS = `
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
   the client's \u5B8C\u5168\u5C55\u5F00 mode renders. Tool output boxes nested inside stay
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
`;

// src/client/frame.ts
var FRAME_WIDTH_PX = 794;
var FRAME_OFFSET_PX = -2e4;
var SETTLE_TIMEOUT_MS = 8e3;
var DIALOG_CAP_MS = 3e5;
var REMOVAL_DELAY_MS = 1e3;
var DOC_CLASS = "dsh-export-doc";
var cloneSeq = 0;
async function printRegion(root) {
  const desktop = window.dshDesktop;
  if (desktop?.saveConversationPdf) {
    const transcript = buildRegion(document, root, `dsh-pdf-${++cloneSeq}-`);
    transcript.inert = true;
    const style = document.createElement("style");
    style.textContent = `
      @media screen { body > .dsh-export-doc { position: fixed; left: -20000px; width: 794px; pointer-events: none } }
      @media print {
        ${PRINT_CSS}
        html, body { display: block !important; position: static !important; max-height: none !important }
        body > :not(.dsh-export-doc) { display: none !important }
      }`;
    document.head.appendChild(style);
    document.body.appendChild(transcript);
    let dark = false;
    const printTheme = () => {
      dark = document.body.hasAttribute("data-ds-dark-theme");
      if (dark) document.body.removeAttribute("data-ds-dark-theme");
    };
    const restoreTheme = () => {
      if (dark) document.body.setAttribute("data-ds-dark-theme", "");
      dark = false;
    };
    window.addEventListener("beforeprint", printTheme, { once: true });
    window.addEventListener("afterprint", restoreTheme, { once: true });
    try {
      await settle(window, document, transcript);
      return await desktop.saveConversationPdf() ? "saved" : "cancelled";
    } finally {
      window.removeEventListener("beforeprint", printTheme);
      window.removeEventListener("afterprint", restoreTheme);
      restoreTheme();
      transcript.remove();
      style.remove();
    }
  }
  const frame = createFrame();
  let handedOff = false;
  try {
    const doc = await frameDocument(frame);
    const win = doc.defaultView;
    if (win === null) throw new Error("export-pdf: frame has no window");
    adoptDocument(document, doc);
    doc.body.appendChild(buildRegion(doc, root));
    doc.head.appendChild(printStyle(doc));
    await settle(win, doc);
    armTeardown(frame, win);
    handOff(win);
    handedOff = true;
    return "printed";
  } finally {
    if (!handedOff) removeLater(frame);
  }
}
function createFrame() {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("tabindex", "-1");
  frame.setAttribute("data-dsh-export-frame", "");
  frame.style.position = "fixed";
  frame.style.top = "0";
  frame.style.left = `${FRAME_OFFSET_PX}px`;
  frame.style.width = `${FRAME_WIDTH_PX}px`;
  frame.style.height = "1123px";
  frame.style.border = "0";
  frame.style.margin = "0";
  frame.style.padding = "0";
  document.body.appendChild(frame);
  return frame;
}
async function frameDocument(frame) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const doc = frame.contentDocument;
    if (doc !== null && doc.body !== null) return doc;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("export-pdf: frame document unavailable");
}
function adoptDocument(source, target) {
  const html = target.documentElement;
  for (const attribute of Array.from(source.documentElement.attributes)) {
    if (attribute.name === "style") continue;
    html.setAttribute(attribute.name, attribute.value);
  }
  html.style.colorScheme = "light";
  const body = target.body;
  for (const attribute of Array.from(source.body.attributes)) {
    if (attribute.name === "style" || attribute.name === "data-ds-dark-theme") continue;
    body.setAttribute(attribute.name, attribute.value);
  }
  const hostStyle = source.body.getAttribute("style");
  body.setAttribute("style", `${hostStyle === null ? "" : `${hostStyle};`}color-scheme: light`);
  const base = target.createElement("base");
  base.href = source.baseURI;
  target.head.appendChild(base);
  for (const node of Array.from(source.head.children)) {
    if (node.tagName === "STYLE" || node.tagName === "LINK" && node.getAttribute("rel") === "stylesheet") {
      target.head.appendChild(node.cloneNode(true));
    }
  }
}
function buildRegion(doc, root, idPrefix) {
  const container = doc.createElement("div");
  container.className = DOC_CLASS;
  const region = root.cloneNode(true);
  pruneToFlow(region);
  stripChrome(region);
  primeImages(region);
  if (idPrefix !== void 0) namespaceClonedIds(region, idPrefix);
  container.appendChild(region);
  return container;
}
function namespaceClonedIds(region, prefix) {
  const idMap = /* @__PURE__ */ new Map();
  const withIds = [];
  if (region.id) withIds.push(region);
  for (const el of Array.from(region.querySelectorAll("[id]"))) withIds.push(el);
  for (const el of withIds) {
    const oldId = el.getAttribute("id");
    if (!oldId) continue;
    const nextId = `${prefix}${oldId}`;
    idMap.set(oldId, nextId);
    el.setAttribute("id", nextId);
  }
  if (idMap.size === 0) return;
  const rewriteUrlRefs = (value) => value.replace(
    /url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/giu,
    (match, quote, id) => {
      const mapped = idMap.get(id);
      return mapped === void 0 ? match : `url(${quote}#${mapped}${quote})`;
    }
  );
  const elements = [region, ...Array.from(region.querySelectorAll("*"))];
  for (const el of elements) {
    for (const attr of Array.from(el.attributes)) {
      const name2 = attr.name;
      const value = attr.value;
      if ((name2 === "href" || name2 === "xlink:href") && value.startsWith("#")) {
        const mapped = idMap.get(value.slice(1));
        if (mapped !== void 0) {
          if (attr.namespaceURI) el.setAttributeNS(attr.namespaceURI, name2, `#${mapped}`);
          else el.setAttribute(name2, `#${mapped}`);
        }
      } else if (name2 === "for") {
        const mapped = idMap.get(value);
        if (mapped !== void 0) el.setAttribute(name2, mapped);
      } else if (name2 === "aria-labelledby" || name2 === "aria-describedby" || name2 === "headers") {
        const tokens = value.split(/\s+/u);
        let changed = false;
        const rewritten = tokens.map((token) => {
          const mapped = idMap.get(token);
          if (mapped === void 0) return token;
          changed = true;
          return mapped;
        });
        if (changed) el.setAttribute(name2, rewritten.join(" "));
      } else if (/url\(/iu.test(value)) {
        const rewritten = rewriteUrlRefs(value);
        if (rewritten !== value) el.setAttribute(name2, rewritten);
      }
    }
    if (el.tagName.toLowerCase() === "style" && el.textContent) {
      const nextCss = rewriteUrlRefs(el.textContent).replace(
        /#([^\s,.:>+~[\](){};'"/\\]+)/gu,
        (match, id) => {
          const mapped = idMap.get(id);
          return mapped === void 0 ? match : `#${mapped}`;
        }
      );
      if (nextCss !== el.textContent) el.textContent = nextCss;
    }
  }
}
function pruneToFlow(region) {
  const flow = region.querySelector("[data-chat-flow]");
  if (flow === null) return;
  let node = flow;
  while (node !== region) {
    const parent = node.parentElement;
    if (parent === null || !region.contains(parent)) return;
    for (const sibling of Array.from(parent.children)) {
      if (sibling !== node) sibling.remove();
    }
    node = parent;
  }
}
function stripChrome(region) {
  for (const node of Array.from(region.querySelectorAll('[role="tooltip"], [role="menu"], [data-chat-turn-spacer]'))) {
    node.remove();
  }
  for (const button of Array.from(region.querySelectorAll("button"))) {
    if (button.textContent.trim() !== "") continue;
    if (button.querySelector("img") !== null) continue;
    if (button.querySelector("svg") === null) continue;
    button.remove();
  }
}
function primeImages(region) {
  for (const image of Array.from(region.querySelectorAll("img"))) {
    if (image.getAttribute("loading") !== null) image.setAttribute("loading", "eager");
    image.setAttribute("decoding", "sync");
  }
}
function printStyle(doc) {
  const style = doc.createElement("style");
  style.setAttribute("data-dsh-export-style", "");
  style.textContent = PRINT_CSS;
  return style;
}
async function settle(win, doc, scope) {
  const cleanups = [];
  const targetImages = scope !== void 0 ? Array.from(scope.querySelectorAll("img")) : Array.from(doc.images);
  const images = targetImages.map((image) => image.complete ? Promise.resolve() : new Promise((resolve) => {
    const finish = () => {
      image.removeEventListener("load", finish);
      image.removeEventListener("error", finish);
      resolve();
    };
    cleanups.push(finish);
    image.addEventListener("load", finish);
    image.addEventListener("error", finish);
  }));
  const fonts = doc.fonts === void 0 ? Promise.resolve() : doc.fonts.ready;
  const work = Promise.all([fonts, ...images, frames(win, 2)]).then(() => "settled");
  let timer;
  const cap = new Promise((resolve) => {
    timer = win.setTimeout(() => {
      resolve("capped");
    }, SETTLE_TIMEOUT_MS);
  });
  try {
    if (await Promise.race([work, cap]) === "capped") {
      console.warn("[export-pdf] print document did not settle in time; fonts or images may be missing");
    }
  } finally {
    if (timer !== void 0) win.clearTimeout(timer);
    for (const cleanup of cleanups) cleanup();
  }
}
function frames(win, count) {
  return new Promise((resolve) => {
    let remaining = count;
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
        return;
      }
      win.requestAnimationFrame(step);
    };
    win.requestAnimationFrame(step);
  });
}
function handOff(win) {
  win.focus();
  win.print();
}
function armTeardown(frame, win) {
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    win.removeEventListener("afterprint", drop);
    setTimeout(() => {
      frame.remove();
    }, REMOVAL_DELAY_MS);
  };
  win.addEventListener("afterprint", drop);
  win.setTimeout(drop, DIALOG_CAP_MS);
}
function removeLater(frame) {
  setTimeout(() => {
    frame.remove();
  }, REMOVAL_DELAY_MS);
}

// src/client/controller.ts
var MAX_HISTORY_PAGES = 200;
var MAX_STALLED_PAGES = 3;
var ExportFailure = class extends Error {
  /**
   * @param key - copy key describing the cause.
   */
  constructor(key) {
    super(key);
    this.key = key;
  }
  key;
};
var ExportPdfController = class {
  /**
   * @param ctx - client context carrying the Session Controller.
   */
  constructor(ctx) {
    this.ctx = ctx;
  }
  ctx;
  /** Live run status consumed by the overlay. */
  status = (0, import_dsh_client_store.createSnapshotStore)({
    phase: "idle",
    key: "busy.building",
    seq: 0
  });
  busy = false;
  seq = 0;
  /**
   * Export the whole Session behind `sessionId`.
   *
   * Silently ignores a second invocation while one is running: the command row
   * stays clickable, so a double click must not queue two print dialogs.
   * @param sessionId - Session addressed by the invoking command.
   */
  async run(sessionId) {
    if (this.busy) return;
    this.busy = true;
    try {
      const binding = this.ctx.sessions.binding(sessionId);
      if (binding === void 0) throw new ExportFailure("error.noSession");
      if (binding.session.getSnapshot().running) throw new ExportFailure("error.running");
      await this.backfill(sessionId, binding);
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure("error.noSession");
      const root = document.querySelector('[data-conversation-region="chat"]');
      if (root === null || root.querySelector("[data-chat-flow]") === null) throw new ExportFailure("error.noView");
      this.publish("building", "busy.building");
      await frames2(2);
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure("error.noSession");
      const liveRoot = document.querySelector('[data-conversation-region="chat"]');
      if (liveRoot === null || liveRoot.querySelector("[data-chat-flow]") === null) throw new ExportFailure("error.noView");
      const outcome = await printRegion(liveRoot);
      if (outcome === "cancelled") this.dismiss();
      else this.publish("done", outcome === "saved" ? "done.saved" : "done.printed");
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy = false;
    }
  }
  isSessionStillActive(sessionId, binding) {
    if (this.ctx.sessions.binding(sessionId) !== binding) return false;
    const list = this.ctx.sessions.list;
    if (typeof list?.getSnapshot === "function") {
      const snap = list.getSnapshot();
      if (snap?.current !== void 0 && snap.current !== sessionId) return false;
      const mainView = snap?.byId?.[sessionId]?.retainedBy?.mainView;
      if (typeof mainView === "number" && mainView <= 0) return false;
    }
    return true;
  }
  /**
   * Drop the current banner, returning the overlay to rest.
   *
   * Allowed while a run is in flight: the banner reports progress, it is not a
   * lock. A run that is still working republishes its phase at the next step.
   */
  dismiss() {
    this.status.set({ phase: "idle", key: "busy.building", seq: this.seq });
  }
  /**
   * Load every older page, so the print document starts at the first message.
   * @param sessionId - Session being exported.
   * @param binding - the Session binding being exported.
   */
  async backfill(sessionId, binding) {
    if (!binding.session.getSnapshot().hasMore) return;
    this.publish("loading", "busy.loading");
    let stalled = 0;
    for (let page = 0; binding.session.getSnapshot().hasMore; page += 1) {
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure("error.noSession");
      if (page >= MAX_HISTORY_PAGES) throw new ExportFailure("error.tooLong");
      const before = binding.eventSource.getSnapshot().entries.length;
      await binding.session.loadOlder();
      await frames2(2);
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure("error.noSession");
      const after = binding.eventSource.getSnapshot().entries.length;
      stalled = after > before ? 0 : stalled + 1;
      if (stalled >= MAX_STALLED_PAGES) throw new ExportFailure("error.stalled");
    }
  }
  /**
   * Publish one phase with its copy key.
   * @param phase - phase to publish.
   * @param key - copy key describing the phase.
   */
  publish(phase, key) {
    this.seq += 1;
    this.status.set({ phase, key, seq: this.seq });
  }
  /**
   * Report a failed run.
   * @param error - the failure that ended the run.
   */
  fail(error) {
    if (error instanceof ExportFailure) {
      this.publish("error", error.key);
      return;
    }
    console.error("[export-pdf] export failed:", error);
    this.publish("error", "error.print");
  }
};
function frames2(count) {
  return new Promise((resolve) => {
    let remaining = count;
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
        return;
      }
      window.requestAnimationFrame(step);
    };
    window.requestAnimationFrame(step);
  });
}

// src/client/printer-icon.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var STROKE = 1;
function IconPrinterOutlineRegular({ size = 16, className }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    "svg",
    {
      width: size,
      height: size,
      className,
      viewBox: "0 0 16 16",
      fill: "none",
      xmlns: "http://www.w3.org/2000/svg",
      "aria-hidden": "true",
      strokeWidth: STROKE,
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M4.7 6.4V4.2C4.7 3.75 5.05 3.4 5.5 3.4H10.5C10.95 3.4 11.3 3.75 11.3 4.2V6.4", stroke: "currentColor" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M3.5 6.4H12.5C13.16 6.4 13.7 6.94 13.7 7.6V9.9C13.7 10.56 13.16 11.1 12.5 11.1H3.5C2.84 11.1 2.3 10.56 2.3 9.9V7.6C2.3 6.94 2.84 6.4 3.5 6.4Z", stroke: "currentColor" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M4.7 11.1V13C4.7 13.55 5.15 14 5.7 14H10.3C10.85 14 11.3 13.55 11.3 13V11.1", stroke: "currentColor" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M10.4 8.55H11.6", stroke: "currentColor" })
      ]
    }
  );
}

// src/client/StatusOverlay.tsx
var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
var import_jsx_runtime2 = require("react/jsx-runtime");
var PERSISTENT_HOLD_MS = 6e5;
var FAILURE_HOLD_MS = 8e3;
function ExportPdfStatus({ useStatus, dismiss, t }) {
  const status = useStatus((value) => value);
  if (status.phase === "idle") return null;
  const success = status.phase === "done";
  const working = status.phase === "loading" || status.phase === "building";
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
    import_dsh_client_ui_primitives.Toast,
    {
      text: t(status.key),
      ...success ? { tone: "success" } : {},
      holdMs: working ? PERSISTENT_HOLD_MS : FAILURE_HOLD_MS,
      onDone: dismiss
    },
    status.seq
  );
}

// src/client/locales.ts
var NS = "exportPdf";
var zh = {
  "command.label": "\u6253\u5370 PDF",
  "command.description": "\u5C06\u5B8C\u6574\u4F1A\u8BDD\u4FDD\u5B58\u4E3A PDF",
  "busy.loading": "\u6B63\u5728\u52A0\u8F7D\u66F4\u65E9\u7684\u8BB0\u5F55\u2026",
  "busy.building": "\u6B63\u5728\u51C6\u5907\u6253\u5370\u2026",
  "done.printed": "\u5DF2\u4EA4\u7ED9\u6D4F\u89C8\u5668\u6253\u5370",
  "done.saved": "\u4F1A\u8BDD PDF \u5DF2\u4FDD\u5B58",
  "error.noSession": "\u65E0\u6CD5\u5B9A\u4F4D\u5F53\u524D\u4F1A\u8BDD",
  "error.running": "\u672C\u8F6E\u5BF9\u8BDD\u4ECD\u5728\u751F\u6210\uFF0C\u8BF7\u7ED3\u675F\u540E\u518D\u5BFC\u51FA",
  "error.noView": "\u5F53\u524D\u89C6\u56FE\u4E0D\u652F\u6301\u5BFC\u51FA\uFF0C\u8BF7\u5207\u56DE\u300C\u5BF9\u8BDD\u300D",
  "error.stalled": "\u4F1A\u8BDD\u5386\u53F2\u6CA1\u6709\u7EE7\u7EED\u52A0\u8F7D\uFF0C\u5BFC\u51FA\u5DF2\u505C\u6B62",
  "error.tooLong": "\u4F1A\u8BDD\u8FC7\u957F\uFF0C\u8D85\u51FA\u5355\u6B21\u5BFC\u51FA\u4E0A\u9650",
  "error.frame": "\u65E0\u6CD5\u521B\u5EFA\u6253\u5370\u89C6\u56FE",
  "error.print": "\u6253\u5370\u5931\u8D25"
};
var en = {
  "command.label": "Print PDF",
  "command.description": "Save the whole conversation as a PDF",
  "busy.loading": "Loading earlier records\u2026",
  "busy.building": "Preparing the print view\u2026",
  "done.printed": "Sent to the browser print dialog",
  "done.saved": "Conversation PDF saved",
  "error.noSession": "The current session could not be located",
  "error.running": "This turn is still running; export when it settles",
  "error.noView": "This view cannot be exported; switch back to the conversation",
  "error.stalled": "Session history stopped loading; export aborted",
  "error.tooLong": "This session is too long for one export",
  "error.frame": "The print view could not be created",
  "error.print": "Printing failed"
};

// src/client/index.ts
var name = "export-pdf";
var inject = ["commandUi", "locale", "sessions", "slots"];
var COMMAND_NAME = "printpdf";
function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "export-pdf: dictionaries");
  const t = ctx.locale.bind(NS);
  const controller = new ExportPdfController(ctx);
  ctx.effect(() => ctx.commandUi.register({
    name: COMMAND_NAME,
    label: () => t("command.label"),
    description: () => t("command.description"),
    icon: IconPrinterOutlineRegular,
    // The row is offered only while the addressed Session has a retained
    // binding: without one there is no history to complete and no region to
    // clone, so the row would only be able to fail.
    available: (session) => ctx.sessions.binding(session.sessionId) !== void 0,
    ui: {
      kind: "action",
      run: (session) => {
        void controller.run(session.sessionId);
      }
    }
  }), "export-pdf: composer command");
  ctx.slots.inject("shell.overlay", () => ctx.slots.register({
    name: "shell.overlay",
    id: "export-pdf-status",
    locale: NS,
    inject: () => ({
      hooks: { status: controller.status },
      dismiss: () => {
        controller.dismiss();
      }
    })
  }, ExportPdfStatus));
}
return module.exports; } });
//# sourceMappingURL=client.js.map
