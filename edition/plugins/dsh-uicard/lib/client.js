window.__ModuleLoader__.load({ id: "@ustc/dsh-uicard", factory: (require) => { var module = { exports: {} }; var exports = module.exports;
"use strict";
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
  UicardFenceLayer: () => UicardFenceLayer,
  apply: () => apply,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(index_exports);

// src/model.ts
var ICON_NAMES = [
  "chip",
  "cpu",
  "database",
  "image",
  "code",
  "search",
  "shield",
  "box",
  "users",
  "git-branch",
  "file",
  "clock",
  "arrow-right",
  "check",
  "alert",
  "info",
  "trending-up",
  "trending-down",
  "calendar",
  "table",
  "chart",
  "star",
  "flag"
];
var TONES = ["neutral", "info", "success", "warn", "danger"];
var DENSITIES = ["compact", "comfortable"];
var iconSet = new Set(ICON_NAMES);
var toneSet = new Set(TONES);
var densitySet = new Set(DENSITIES);
var types = /* @__PURE__ */ new Set([
  "flow-h",
  "flow-v",
  "tree",
  "compare",
  "kv",
  "chart",
  "table",
  "timeline",
  "metric",
  "callout"
]);
function isCardType(value) {
  return typeof value === "string" && types.has(value);
}
function normalizeIcon(value) {
  if (value === void 0) return void 0;
  return typeof value === "string" && iconSet.has(value) ? value : "box";
}
function record(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("\u5E94\u4E3A JSON \u5BF9\u8C61");
  return value;
}
function text(value, path, allowEmpty = false, maxLength = 200) {
  if (typeof value !== "string" || !allowEmpty && value.trim() === "") throw new Error(`${path} \u5E94\u4E3A${allowEmpty ? "" : "\u975E\u7A7A"}\u5B57\u7B26\u4E32`);
  if (value.length > maxLength) throw new Error(`${path} \u957F\u5EA6\u4E0D\u80FD\u8D85\u8FC7 ${maxLength}`);
  return value;
}
function optionalText(value, path, maxLength = 500) {
  return value === void 0 ? void 0 : text(value, path, true, maxLength);
}
function semanticTone(value, path) {
  if (value === void 0) return "neutral";
  if (typeof value !== "string" || !toneSet.has(value)) throw new Error(`${path} \u5E94\u4E3A ${TONES.join(" / ")}`);
  return value;
}
function density(value) {
  if (value === void 0) return "comfortable";
  if (typeof value !== "string" || !densitySet.has(value)) throw new Error(`density \u5E94\u4E3A ${DENSITIES.join(" / ")}`);
  return value;
}
function envelope(raw) {
  const title = optionalText(raw.title, "title", 200);
  const cap = optionalText(raw.cap, "cap", 500);
  const icon = normalizeIcon(raw.icon);
  const badge = raw.badge === void 0 ? void 0 : text(raw.badge, "badge", false, 40);
  return {
    ...title === void 0 ? {} : { title },
    ...cap === void 0 ? {} : { cap },
    tone: semanticTone(raw.tone, "tone"),
    ...icon === void 0 ? {} : { icon },
    ...badge === void 0 ? {} : { badge },
    density: density(raw.density)
  };
}
function item(value, path) {
  const raw = record(value);
  const t = text(raw.t, `${path}.t`);
  const s = optionalText(raw.s, `${path}.s`);
  const icon = normalizeIcon(raw.icon);
  return { t, ...s === void 0 ? {} : { s }, ...icon === void 0 ? {} : { icon } };
}
function point(value, path) {
  if (typeof value === "string") return { t: text(value, path) };
  const raw = record(value);
  const t = text(raw.t, `${path}.t`);
  const s = optionalText(raw.s, `${path}.s`);
  return { t, ...s === void 0 ? {} : { s } };
}
function array(value, path, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new Error(`${path} \u5E94\u5305\u542B ${min}\u2013${max} \u9879`);
  return value;
}
function points(value, path) {
  return array(value, path, 1, 4).map((entry, index) => point(entry, `${path}[${index}]`));
}
function column(value, path) {
  const raw = record(value);
  const t = text(raw.t, `${path}.t`);
  const s = optionalText(raw.s, `${path}.s`);
  const icon = normalizeIcon(raw.icon);
  return {
    t,
    ...s === void 0 ? {} : { s },
    ...icon === void 0 ? {} : { icon },
    points: points(raw.points, `${path}.points`)
  };
}
function finiteNumber(value, path) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${path} \u5E94\u4E3A\u6709\u9650\u6570\u503C`);
  if (Math.abs(value) > 1e12) throw new Error(`${path} \u7EDD\u5BF9\u503C\u4E0D\u80FD\u8D85\u8FC7 1e12`);
  return value;
}
function tableCell(value, path, allowEmpty = true) {
  if (typeof value === "number") return finiteNumber(value, path);
  return text(value, path, allowEmpty, 500);
}
function chart(value, base) {
  if (value.kind !== "bar" && value.kind !== "line") throw new Error("chart.kind \u5E94\u4E3A bar / line");
  const labels = array(value.labels, "chart.labels", 1, 12).map((entry, index) => text(entry, `labels[${index}]`, false, 80));
  const series = array(value.series, "chart.series", 1, 4).map((entry, seriesIndex) => {
    const raw = record(entry);
    const path = `series[${seriesIndex}]`;
    const tone = raw.tone === void 0 ? void 0 : semanticTone(raw.tone, `${path}.tone`);
    const data = array(raw.data, `${path}.data`, labels.length, labels.length).map((number, dataIndex) => finiteNumber(number, `${path}.data[${dataIndex}]`));
    return {
      name: text(raw.name, `${path}.name`, false, 80),
      data,
      ...tone === void 0 ? {} : { tone }
    };
  });
  const unit = optionalText(value.unit, "chart.unit", 24);
  return { ...base, type: "chart", kind: value.kind, labels, series, ...unit === void 0 ? {} : { unit } };
}
function table(value, base) {
  const headers = array(value.headers, "table.headers", 1, 8).map((entry, index) => text(entry, `headers[${index}]`, false, 80));
  const rows2 = array(value.rows, "table.rows", 1, 50).map((entry, rowIndex) => {
    return array(entry, `rows[${rowIndex}]`, headers.length, headers.length).map((cell, columnIndex) => tableCell(cell, `rows[${rowIndex}][${columnIndex}]`));
  });
  return { ...base, type: "table", headers, rows: rows2 };
}
function timeline(value, base) {
  const events = array(value.events, "timeline.events", 1, 20).map((entry, index) => {
    const raw = record(entry);
    const path = `events[${index}]`;
    const s = optionalText(raw.s, `${path}.s`);
    const icon = normalizeIcon(raw.icon);
    return {
      time: text(raw.time, `${path}.time`, false, 80),
      t: text(raw.t, `${path}.t`),
      ...s === void 0 ? {} : { s },
      ...icon === void 0 ? {} : { icon },
      tone: semanticTone(raw.tone, `${path}.tone`)
    };
  });
  return { ...base, type: "timeline", events };
}
function metric(value, base) {
  const items = array(value.items, "metric.items", 1, 8).map((entry, index) => {
    const raw = record(entry);
    const path = `items[${index}]`;
    const delta = raw.delta === void 0 ? void 0 : text(raw.delta, `${path}.delta`, false, 40);
    const icon = normalizeIcon(raw.icon);
    return {
      label: text(raw.label, `${path}.label`, false, 80),
      value: tableCell(raw.value, `${path}.value`, false),
      ...delta === void 0 ? {} : { delta },
      tone: semanticTone(raw.tone, `${path}.tone`),
      ...icon === void 0 ? {} : { icon }
    };
  });
  return { ...base, type: "metric", items };
}
function validate(rawValue) {
  const raw = record(rawValue);
  const type = text(raw.type, "type");
  if (!isCardType(type)) throw new Error(`\u672A\u77E5 type\uFF1A${type}`);
  const base = envelope(raw);
  if (type === "flow-h" || type === "flow-v") {
    const steps = array(raw.steps, "steps", 1, 6).map((entry, index) => item(entry, `steps[${index}]`));
    return { ...base, type, steps };
  }
  if (type === "tree") {
    const root = record(raw.root);
    const children = array(raw.children, "tree.children", 1, 24).map((entry, index) => {
      const child = record(entry);
      if (child.children !== void 0) throw new Error(`children[${index}] \u4E0D\u5141\u8BB8\u518D\u542B children\uFF1Atree \u4E25\u683C\u4E24\u5C42`);
      return item(child, `children[${index}]`);
    });
    const icon = normalizeIcon(root.icon);
    return { ...base, type, root: { t: text(root.t, "root.t"), ...icon === void 0 ? {} : { icon } }, children };
  }
  if (type === "compare") {
    return { ...base, type, left: column(raw.left, "left"), right: column(raw.right, "right") };
  }
  if (type === "kv") {
    if (Array.isArray(raw.items) && raw.items.length === 0) throw new Error("kv.items \u4E0D\u5E94\u4E3A\u7A7A");
    const items = array(raw.items, "kv.items", 1, 32).map((entry, index) => {
      const row = record(entry);
      const s = optionalText(row.s, `items[${index}].s`);
      return { k: text(row.k, `items[${index}].k`), v: text(row.v, `items[${index}].v`, true), ...s === void 0 ? {} : { s } };
    });
    return { ...base, type, items };
  }
  if (type === "chart") return chart(raw, base);
  if (type === "table") return table(raw, base);
  if (type === "timeline") return timeline(raw, base);
  if (type === "metric") return metric(raw, base);
  return { ...base, type, text: text(raw.text, "callout.text", false, 1e3) };
}
var MAX_SOURCE = 262144;
var MAX_FALLBACK = 8192;
function preview(source) {
  return source.length > MAX_FALLBACK ? source.slice(0, MAX_FALLBACK - 1) + "\u2026" : source;
}
function inline(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? preview(value).replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("*", "\\*").replaceAll("`", "\\`").replace(/[\r\n]+/g, " ") : "";
}
function itemLabel(value) {
  if (typeof value === "string") return inline(value);
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "";
  const row = value;
  const title = inline(row.t);
  const subtitle = inline(row.s);
  return subtitle ? `${title}${title ? " \u2014 " : ""}${subtitle}` : title;
}
function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function rows(value) {
  if (!Array.isArray(value)) return [];
  if (value.length > 50) throw new RangeError("fallback row limit");
  return value;
}
function gfm(headers, body) {
  return `| ${headers.join(" | ")} |
| ${headers.map(() => "---").join(" | ")} |
${body.map((row) => `| ${row.join(" | ")} |`).join("\n")}`;
}
function fallbackMarkdown(source, parsed) {
  if (source.length > MAX_SOURCE) return preview(source);
  try {
    return preview(projectMarkdown(source, parsed));
  } catch {
    return preview(source);
  }
}
function projectMarkdown(source, parsed) {
  if (parsed === void 0) return `~~~text
${source}
~~~`;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return `~~~json
${source}
~~~`;
  const raw = parsed;
  if (raw.type === "flow-h" || raw.type === "flow-v") {
    const steps = rows(raw.steps);
    return steps.map((step, index) => `${index + 1}. ${itemLabel(step) || "\uFF08\u65E0\u6548\u6B65\u9AA4\uFF09"}`).join("\n") || "1. \uFF08\u65E0\u53EF\u7528\u6B65\u9AA4\uFF09";
  }
  if (raw.type === "tree") {
    const root = inline(object(raw.root).t);
    return [`- ${root || "\uFF08\u65E0\u6548\u6839\u8282\u70B9\uFF09"}`, ...rows(raw.children).map((child) => `  - ${itemLabel(child) || "\uFF08\u65E0\u6548\u5B50\u8282\u70B9\uFF09"}`)].join("\n");
  }
  if (raw.type === "compare") {
    const left = object(raw.left);
    const right = object(raw.right);
    const leftPoints = rows(left.points);
    const rightPoints = rows(right.points);
    const count = Math.max(leftPoints.length, rightPoints.length, 1);
    const body = Array.from({ length: count }, (_, index) => [itemLabel(leftPoints[index]), itemLabel(rightPoints[index])]);
    return gfm([inline(left.t) || "\u5DE6\u5217", inline(right.t) || "\u53F3\u5217"], body);
  }
  if (raw.type === "kv") {
    const body = rows(raw.items).map((value) => {
      const row = object(value);
      const subtitle = inline(row.s);
      return [inline(row.k), `${inline(row.v)}${subtitle ? ` \u2014 ${subtitle}` : ""}`];
    });
    return gfm(["\u952E", "\u503C"], body.length ? body : [["\uFF08\u65E0\u53EF\u7528\u9879\uFF09", ""]]);
  }
  if (raw.type === "chart") {
    if (rows(raw.labels).length > 12 || rows(raw.series).length > 4) return preview(source);
    const series = rows(raw.series).map(object);
    const unit = inline(raw.unit);
    const headers = [unit ? `\u6807\u7B7E\uFF08${unit}\uFF09` : "\u6807\u7B7E", ...series.map((entry, index) => inline(entry.name) || `\u5E8F\u5217 ${index + 1}`)];
    const body = rows(raw.labels).map((label, labelIndex) => [inline(label), ...series.map((entry) => inline(rows(entry.data)[labelIndex]))]);
    return gfm(headers, body.length ? body : [["\uFF08\u65E0\u53EF\u7528\u6570\u636E\uFF09", ...series.map(() => "")]]);
  }
  if (raw.type === "table") {
    if (rows(raw.headers).length > 8 || rows(raw.rows).some((row) => rows(row).length > 8)) return preview(source);
    const headers = rows(raw.headers).map(inline);
    const body = rows(raw.rows).map((row) => rows(row).map(inline));
    return headers.length ? gfm(headers, body) : `~~~json
${source}
~~~`;
  }
  if (raw.type === "timeline") {
    return rows(raw.events).map((entry) => {
      const event = object(entry);
      return `- ${[inline(event.time), itemLabel(event)].filter(Boolean).join(" \u2014 ") || "\uFF08\u65E0\u6548\u4E8B\u4EF6\uFF09"}`;
    }).join("\n") || "- \uFF08\u65E0\u53EF\u7528\u4E8B\u4EF6\uFF09";
  }
  if (raw.type === "metric") {
    const body = rows(raw.items).map((entry) => {
      const item2 = object(entry);
      return [inline(item2.label), inline(item2.value), inline(item2.delta)];
    });
    return gfm(["\u6307\u6807", "\u503C", "\u53D8\u5316"], body.length ? body : [["\uFF08\u65E0\u53EF\u7528\u6307\u6807\uFF09", "", ""]]);
  }
  if (raw.type === "callout") {
    const title = inline(raw.title);
    return `${title ? `> ${title}
` : ""}> ${inline(raw.text) || "\uFF08\u65E0\u53EF\u7528\u5185\u5BB9\uFF09"}`;
  }
  return `~~~json
${source}
~~~`;
}
function parseUicard(source) {
  if (source.length > MAX_SOURCE) {
    return { ok: false, error: { code: "invalid-schema", message: "\u56F4\u680F\u8FC7\u957F\uFF0C\u4EC5\u663E\u793A\u6E90\u7801\u5F00\u5934" }, markdown: preview(source) };
  }
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    return {
      ok: false,
      error: { code: "invalid-json", message: `JSON \u89E3\u6790\u5931\u8D25\uFF1A${error instanceof Error ? error.message.slice(0, 200) : "\u8F93\u5165\u65E0\u6548"}` },
      markdown: fallbackMarkdown(source)
    };
  }
  const type = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.type : void 0;
  if (typeof type !== "string" || !isCardType(type)) {
    return {
      ok: false,
      error: { code: "unknown-type", message: `\u672A\u77E5 type\uFF1A${typeof type === "string" ? type.slice(0, 80) : "\u5E94\u4E3A\u5B57\u7B26\u4E32"}` },
      markdown: fallbackMarkdown(source, parsed)
    };
  }
  try {
    return { ok: true, value: validate(parsed) };
  } catch (error) {
    return {
      ok: false,
      error: { code: "invalid-schema", message: error instanceof Error ? error.message : String(error) },
      markdown: fallbackMarkdown(source, parsed)
    };
  }
}

// src/client/Uicard.tsx
var import_jsx_runtime = require("react/jsx-runtime");
function Icon({ name: name2 }) {
  const resolved = normalizeIcon(name2) ?? "box";
  const shapes = {
    chip: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "5", y: "5", width: "14", height: "14", rx: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M9 1v4m6-4v4M9 19v4m6-4v4M1 9h4m-4 6h4m14-6h4m-4 6h4" })
    ] }),
    cpu: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "6", y: "6", width: "12", height: "12", rx: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "9", y: "9", width: "6", height: "6" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M9 1v5m6-5v5M9 18v5m6-5v5M1 9h5m-5 6h5m12-6h5m-5 6h5" })
    ] }),
    database: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ellipse", { cx: "12", cy: "5", rx: "8", ry: "3" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5m-16 7v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7" })
    ] }),
    image: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "8.5", cy: "8.5", r: "1.5" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m3 17 5-5 4 4 3-3 6 6" })
    ] }),
    code: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 20" }),
    search: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "10.5", cy: "10.5", r: "6.5" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m16 16 5 5" })
    ] }),
    shield: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 2 4 5v6c0 5 3.4 9.2 8 11 4.6-1.8 8-6 8-11V5l-8-3Zm-4 10 2.5 2.5L16 9" }),
    box: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m12 2 9 5-9 5-9-5 9-5Z" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m3 7 9 5 9-5v10l-9 5-9-5V7Zm9 5v10" })
    ] }),
    users: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "9", cy: "8", r: "4" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M2 22v-3c0-4 3-7 7-7s7 3 7 7v3m1-17c3 0 5 2 5 5s-2 5-5 5m1 2c2 1 4 3 4 6" })
    ] }),
    "git-branch": /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "6", cy: "4", r: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "18", cy: "6", r: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "6", cy: "20", r: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M6 6v12m0-8c0-3 3-4 6-4h4M18 8v3c0 3-3 4-6 4H6" })
    ] }),
    file: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M5 2h9l5 5v15H5V2Z" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M14 2v6h5M8 13h8m-8 4h6" })
    ] }),
    clock: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "9" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 6v6l4 2" })
    ] }),
    "arrow-right": /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M3 12h17m-6-6 6 6-6 6" }),
    check: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m4 12 5 5L20 6" }),
    alert: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 3 2 21h20L12 3Z" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 9v5m0 3v.1" })
    ] }),
    info: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "12", cy: "12", r: "9" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M12 11v6m0-10v.1" })
    ] }),
    "trending-up": /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m3 17 6-6 4 4 8-9m-6 0h6v6" }),
    "trending-down": /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m3 7 6 6 4-4 8 9m-6 0h6v-6" }),
    calendar: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3", y: "5", width: "18", height: "16", rx: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M7 2v6m10-6v6M3 10h18" })
    ] }),
    table: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M3 9h18M9 4v16m6-16v16" })
    ] }),
    chart: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_jsx_runtime.Fragment, { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M4 20V10m6 10V4m6 16v-7m5 7H2" }) }),
    star: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m12 2 3 6 7 .9-5 4.8 1.3 7-6.3-3.4-6.3 3.4 1.3-7-5-4.8L9 8l3-6Z" }),
    flag: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_jsx_runtime.Fragment, { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M5 22V3m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0" }) })
  };
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("svg", { className: "ustc-uicard__icon", "data-icon": resolved, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.7", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false", children: shapes[resolved] });
}
function Badge({ children, tone = "neutral" }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: `ustc-uicard__badge ustc-uicard__badge--${tone}`, "data-tone": tone, children });
}
function Header({ card }) {
  if (card.title === void 0 && card.cap === void 0 && card.icon === void 0 && card.badge === void 0) return null;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "ustc-uicard__header", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__heading", children: [
      card.type !== "callout" && card.icon !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: card.icon }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__heading-text", children: [
        card.title !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { className: "ustc-uicard__title", children: card.title }),
        card.cap !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ustc-uicard__cap", children: card.cap })
      ] })
    ] }),
    card.badge !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Badge, { tone: card.tone, children: card.badge })
  ] });
}
function ItemBody({ value }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__text", children: value.t }),
    value.s !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__sub", children: value.s })
  ] });
}
function Flow({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ol", { className: `ustc-uicard__steps ustc-uicard__steps--${card.type === "flow-h" ? "horizontal" : "vertical"}`, children: card.steps.map((step, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "ustc-uicard__step", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ustc-uicard__step-top", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: step.icon }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__index", children: index + 1 })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ItemBody, { value: step })
  ] }, `${index}-${step.t}`)) });
}
function Tree({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__tree", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__tree-root", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: card.root.icon }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__text", children: card.root.t })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "ustc-uicard__tree-children", children: card.children.map((child, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: child.icon }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ItemBody, { value: child })
    ] }, `${index}-${child.t}`)) })
  ] });
}
function CompareColumn({ value, side }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: `ustc-uicard__column ustc-uicard__column--${side}`, "aria-label": value.t, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__column-title", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: value.icon }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ItemBody, { value })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "ustc-uicard__points", children: value.points.map((point2, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ItemBody, { value: point2 }) }, `${index}-${point2.t}`)) })
  ] });
}
function Compare({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__compare", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(CompareColumn, { value: card.left, side: "left" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(CompareColumn, { value: card.right, side: "right" })
  ] });
}
function KeyValues({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dl", { className: "ustc-uicard__kv", children: card.items.map((row, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__kv-row", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: row.k }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: row.v }),
      row.s !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__sub", children: row.s })
    ] })
  ] }, `${index}-${row.k}`)) });
}
var SERIES_TONES = ["info", "success", "warn", "danger"];
function seriesTone(series, index) {
  return series.tone ?? SERIES_TONES[index % SERIES_TONES.length] ?? "neutral";
}
function shortLabel(value) {
  const characters = Array.from(value);
  return characters.length > 10 ? `${characters.slice(0, 9).join("")}\u2026` : value;
}
function formatNumber(value) {
  return String(Number(value.toPrecision(5)));
}
function Chart({ card }) {
  const width = 640;
  const height = 270;
  const left = 52;
  const top = 18;
  const plotWidth = 568;
  const plotHeight = 196;
  const values = card.series.flatMap((series) => series.data);
  const maximum = Math.max(...values, 0);
  const minimum = Math.min(...values, 0);
  const range = maximum - minimum || 1;
  const yFor = (value) => top + (maximum - value) / range * plotHeight;
  const xFor = (index) => left + (index + 0.5) / card.labels.length * plotWidth;
  const zeroY = yFor(0);
  const groupWidth = plotWidth / card.labels.length;
  const barGroupWidth = groupWidth * 0.72;
  const barWidth = barGroupWidth / card.series.length;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("figure", { className: "ustc-uicard__chart", children: [
    card.series.length > 1 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ustc-uicard__legend", children: card.series.map((series, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `ustc-uicard__series--${seriesTone(series, index)}`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { "aria-hidden": "true" }),
      series.name
    ] }, `${index}-${series.name}`)) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { className: "ustc-uicard__chart-svg", viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": card.title ?? "\u6570\u636E\u56FE\u8868", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("title", { children: card.title ?? "\u6570\u636E\u56FE\u8868" }),
      Array.from({ length: 5 }, (_, tick) => {
        const y = top + tick / 4 * plotHeight;
        const value = maximum - tick / 4 * range;
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("g", { className: "ustc-uicard__grid", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("line", { x1: left, x2: left + plotWidth, y1: y, y2: y }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("text", { x: left - 8, y: y + 3, textAnchor: "end", children: formatNumber(value) })
        ] }, tick);
      }),
      card.kind === "bar" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("line", { className: "ustc-uicard__axis", x1: left, x2: left + plotWidth, y1: zeroY, y2: zeroY }),
      card.labels.map((label, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("text", { className: "ustc-uicard__chart-label", x: xFor(index), y: top + plotHeight + 25, textAnchor: "middle", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("title", { children: label }),
        shortLabel(label)
      ] }, `${index}-${label}`)),
      card.series.map((series, seriesIndex) => {
        const tone = seriesTone(series, seriesIndex);
        if (card.kind === "line") {
          const points2 = series.data.map((value, index) => ({ x: xFor(index), y: yFor(value) }));
          const path = points2.map((point2, index) => `${index === 0 ? "M" : "L"}${point2.x},${point2.y}`).join(" ");
          return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("g", { className: `ustc-uicard__chart-series ustc-uicard__series--${tone}`, "data-series": series.name, children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { className: "ustc-uicard__line", d: path }),
            points2.map((point2, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: point2.x, cy: point2.y, r: "3", fill: "currentColor" }, index))
          ] }, `${seriesIndex}-${series.name}`);
        }
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("g", { className: `ustc-uicard__chart-series ustc-uicard__series--${tone}`, "data-series": series.name, children: series.data.map((value, index) => {
          const x = left + index * groupWidth + (groupWidth - barGroupWidth) / 2 + seriesIndex * barWidth;
          const y = yFor(value);
          return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x, y: Math.min(y, zeroY), width: Math.max(1, barWidth - 2), height: Math.max(1, Math.abs(zeroY - y)), rx: "2", fill: "currentColor", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("title", { children: `${card.labels[index] ?? ""} \xB7 ${series.name}: ${value}${card.unit ?? ""}` }) }, index);
        }) }, `${seriesIndex}-${series.name}`);
      })
    ] }),
    card.unit !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("figcaption", { className: "ustc-uicard__chart-cap", children: [
      "\u5355\u4F4D\uFF1A",
      card.unit
    ] })
  ] });
}
function DataTable({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ustc-uicard__table-scroll", role: "region", "aria-label": card.title ?? "\u6570\u636E\u8868", tabIndex: 0, children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("table", { className: "ustc-uicard__table", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("caption", { className: "ustc-uicard__sr-only", children: card.title ?? "\u6570\u636E\u8868" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("tr", { children: card.headers.map((header, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { scope: "col", children: header }, `${index}-${header}`)) }) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("tbody", { children: card.rows.map((row, rowIndex) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("tr", { children: row.map((cell, columnIndex) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { children: cell }, columnIndex)) }, rowIndex)) })
  ] }) });
}
function Timeline({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ol", { className: "ustc-uicard__timeline", children: card.events.map((event, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: `ustc-uicard__timeline-event ustc-uicard__series--${event.tone}`, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__timeline-dot", "aria-hidden": "true" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__timeline-content", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__timeline-heading", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("time", { children: event.time }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: event.icon }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__text", children: event.t })
      ] }),
      event.s !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ustc-uicard__sub", children: event.s })
    ] })
  ] }, `${index}-${event.time}-${event.t}`)) });
}
function MetricTile({ item: item2, index }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: `ustc-uicard__metric ustc-uicard__metric--${item2.tone}`, "aria-label": item2.label, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__metric-label", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: item2.icon }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: item2.label })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { className: "ustc-uicard__metric-value", children: item2.value }),
    item2.delta !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Badge, { tone: item2.tone, children: item2.delta })
  ] }, `${index}-${item2.label}`);
}
function Metrics({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ustc-uicard__metrics", children: card.items.map((item2, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(MetricTile, { item: item2, index }, `${index}-${item2.label}`)) });
}
function Callout({ card }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ustc-uicard__callout", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Icon, { name: card.icon ?? "info" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: card.text })
  ] });
}
var CSS = `
.ustc-uicard{--uicard-accent:var(--dsw-alias-label-secondary);--uicard-soft:var(--dsw-alias-bg-layer-3);--uicard-padding:14px 16px;--uicard-gap:10px;box-sizing:border-box;max-width:100%;min-width:0;padding:var(--uicard-padding);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.ustc-uicard--tone-info{--uicard-accent:var(--dsw-alias-brand-primary);--uicard-soft:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent)}.ustc-uicard--tone-success{--uicard-accent:var(--dsw-alias-state-success-primary);--uicard-soft:color-mix(in srgb,var(--dsw-alias-state-success-primary) 9%,transparent)}.ustc-uicard--tone-warn{--uicard-accent:var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary));--uicard-soft:color-mix(in srgb,var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary)) 10%,transparent)}.ustc-uicard--tone-danger{--uicard-accent:var(--dsw-alias-state-error-primary);--uicard-soft:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent)}
.ustc-uicard--density-compact{--uicard-padding:10px 12px;--uicard-gap:7px;font-size:12px}.ustc-uicard *{box-sizing:border-box}.ustc-uicard__header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin:0 0 var(--uicard-gap)}.ustc-uicard__heading{display:flex;align-items:flex-start;gap:8px;min-width:0}.ustc-uicard__heading-text{min-width:0}.ustc-uicard__title{margin:0;font-size:14px;font-weight:600}.ustc-uicard__cap{margin:3px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px}
.ustc-uicard__badge{display:inline-flex;align-items:center;flex:0 0 auto;max-width:100%;padding:1px 7px;border:1px solid color-mix(in srgb,currentColor 24%,transparent);border-radius:999px;background:color-mix(in srgb,currentColor 9%,transparent);font-size:11px;font-weight:600;line-height:1.6;overflow-wrap:anywhere}.ustc-uicard__badge--neutral{color:var(--dsw-alias-label-secondary)}.ustc-uicard__badge--info,.ustc-uicard__series--info{color:var(--dsw-alias-brand-primary)}.ustc-uicard__badge--success,.ustc-uicard__series--success{color:var(--dsw-alias-state-success-primary)}.ustc-uicard__badge--warn,.ustc-uicard__series--warn{color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary))}.ustc-uicard__badge--danger,.ustc-uicard__series--danger{color:var(--dsw-alias-state-error-primary)}.ustc-uicard__series--neutral{color:var(--dsw-alias-label-secondary)}
.ustc-uicard__icon{width:18px;height:18px;flex:0 0 auto;color:var(--uicard-accent)}.ustc-uicard__text{display:block;min-width:0;font-weight:500}.ustc-uicard__sub{display:block;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:400}
.ustc-uicard__steps{list-style:none;margin:0;padding:0;gap:var(--uicard-gap)}.ustc-uicard__steps--horizontal{display:flex;max-width:100%;overflow-x:auto;padding-bottom:6px;scrollbar-gutter:stable}.ustc-uicard__steps--vertical{display:grid}.ustc-uicard__step{position:relative;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3)}
.ustc-uicard__steps--horizontal .ustc-uicard__step{flex:1 0 132px;max-width:220px}.ustc-uicard__step-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}.ustc-uicard__index{color:var(--dsw-alias-label-tertiary);font-size:11px}
.ustc-uicard__tree-root{display:flex;align-items:center;gap:8px}.ustc-uicard__tree-children{list-style:none;margin:8px 0 0 8px;padding:0 0 0 20px;border-left:1px solid var(--dsw-alias-border-l2)}.ustc-uicard__tree-children li{display:grid;grid-template-columns:18px minmax(0,1fr);gap:8px;padding:5px 0}
.ustc-uicard__compare{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.ustc-uicard__column{min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg)}.ustc-uicard__column-title{display:flex;align-items:flex-start;gap:8px}.ustc-uicard__points{margin:8px 0 0;padding:0 0 0 18px;color:var(--dsw-alias-label-secondary)}.ustc-uicard__points li{padding:3px 0}.ustc-uicard__points .ustc-uicard__text{color:var(--dsw-alias-label-primary)}
.ustc-uicard__kv{margin:0}.ustc-uicard__kv-row{display:grid;grid-template-columns:minmax(72px,1fr) minmax(0,2fr);gap:12px;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.ustc-uicard__kv-row:last-child{border-bottom:0}.ustc-uicard__kv dt{color:var(--dsw-alias-label-secondary)}.ustc-uicard__kv dd{min-width:0;margin:0}
.ustc-uicard__chart{min-width:0;max-width:100%;margin:0}.ustc-uicard__chart-svg{display:block;width:100%;max-width:100%;height:auto;min-width:0;overflow:hidden}.ustc-uicard__grid line{stroke:var(--dsw-alias-border-l2);stroke-width:1}.ustc-uicard__grid text,.ustc-uicard__chart-label{fill:var(--dsw-alias-label-secondary);font-size:10px}.ustc-uicard__axis{stroke:var(--dsw-alias-label-tertiary);stroke-width:1}.ustc-uicard__line{fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}.ustc-uicard__legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin:0 0 6px;font-size:11px}.ustc-uicard__legend span{display:inline-flex;align-items:center;gap:5px}.ustc-uicard__legend i{width:8px;height:8px;border-radius:2px;background:currentColor}.ustc-uicard__chart-cap{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:11px;text-align:right}
.ustc-uicard__table-scroll{width:100%;max-width:100%;min-width:0;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);overscroll-behavior:contain}.ustc-uicard__table{width:max-content;min-width:100%;border-collapse:collapse;text-align:left}.ustc-uicard__table th,.ustc-uicard__table td{min-width:88px;max-width:280px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);vertical-align:top;white-space:normal;overflow-wrap:anywhere}.ustc-uicard__table th{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}.ustc-uicard__table tr:last-child td{border-bottom:0}.ustc-uicard__sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.ustc-uicard__timeline{list-style:none;margin:0;padding:0}.ustc-uicard__timeline-event{position:relative;display:grid;grid-template-columns:14px minmax(0,1fr);gap:9px;padding:0 0 14px}.ustc-uicard__timeline-event:last-child{padding-bottom:0}.ustc-uicard__timeline-event:not(:last-child):before{content:"";position:absolute;left:5px;top:13px;bottom:0;width:1px;background:var(--dsw-alias-border-l2)}.ustc-uicard__timeline-dot{position:relative;z-index:1;width:11px;height:11px;margin-top:4px;border:2px solid var(--dsw-alias-bg-layer-2);border-radius:50%;background:currentColor;box-shadow:0 0 0 1px currentColor}.ustc-uicard__timeline-content{min-width:0}.ustc-uicard__timeline-heading{display:flex;align-items:center;flex-wrap:wrap;gap:6px}.ustc-uicard__timeline-heading time{color:var(--dsw-alias-label-secondary);font-size:11px}.ustc-uicard__timeline-heading .ustc-uicard__icon{width:15px;height:15px;color:currentColor}
.ustc-uicard__metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr));gap:var(--uicard-gap)}.ustc-uicard__metric{display:flex;align-items:flex-start;flex-direction:column;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3)}.ustc-uicard__metric-label{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px}.ustc-uicard__metric-label .ustc-uicard__icon{width:16px;height:16px}.ustc-uicard__metric-value{max-width:100%;margin:4px 0;font-size:22px;line-height:1.25;overflow-wrap:anywhere}.ustc-uicard__metric--info{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 30%,var(--dsw-alias-border-l2))}.ustc-uicard__metric--success{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 30%,var(--dsw-alias-border-l2))}.ustc-uicard__metric--warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary)) 30%,var(--dsw-alias-border-l2))}.ustc-uicard__metric--danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,var(--dsw-alias-border-l2))}
.ustc-uicard--callout{border-left:3px solid var(--uicard-accent);background:var(--uicard-soft)}.ustc-uicard__callout{display:flex;align-items:flex-start;gap:9px}.ustc-uicard__callout .ustc-uicard__icon{margin-top:1px}.ustc-uicard__callout p{min-width:0;margin:0;white-space:pre-wrap}
.ustc-uicard--fallback{border-color:var(--dsw-alias-border-l1)}.ustc-uicard__diagnostic{margin:0 0 8px;color:var(--dsw-alias-label-secondary);font-size:12px}.ustc-uicard__markdown{max-width:100%;margin:0;overflow-x:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);font:12px/1.55 var(--dsw-font-mono)}
@media(max-width:480px){.ustc-uicard{--uicard-padding:12px}.ustc-uicard--density-compact{--uicard-padding:9px 10px}.ustc-uicard__header{gap:8px}.ustc-uicard__compare{grid-template-columns:minmax(0,1fr)}.ustc-uicard__kv-row{grid-template-columns:minmax(0,1fr);gap:2px}.ustc-uicard__steps--horizontal .ustc-uicard__step{flex-basis:124px}.ustc-uicard__metrics{grid-template-columns:repeat(auto-fit,minmax(min(120px,100%),1fr))}}
`;
function CardBody({ card }) {
  if (card.type === "flow-h" || card.type === "flow-v") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Flow, { card });
  if (card.type === "tree") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Tree, { card });
  if (card.type === "compare") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Compare, { card });
  if (card.type === "kv") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(KeyValues, { card });
  if (card.type === "chart") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Chart, { card });
  if (card.type === "table") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(DataTable, { card });
  if (card.type === "timeline") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Timeline, { card });
  if (card.type === "metric") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metrics, { card });
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Callout, { card });
}
function UicardFenceLayer({ code, streaming, children }) {
  if (streaming) return children;
  const result = parseUicard(code);
  if (!result.ok) return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "ustc-uicard ustc-uicard--fallback", "data-uicard-error": result.error.code, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "ustc-uicard__diagnostic", role: "alert", children: [
      "uicard \u5DF2\u56DE\u9000\u4E3A Markdown\uFF1A",
      result.error.message
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "ustc-uicard__markdown", children: result.markdown })
  ] });
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: `ustc-uicard ustc-uicard--${result.value.type} ustc-uicard--tone-${result.value.tone} ustc-uicard--density-${result.value.density}`, "data-uicard": result.value.type, "data-tone": result.value.tone, "data-density": result.value.density, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Header, { card: result.value }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(CardBody, { card: result.value })
  ] });
}

// src/client/index.ts
var name = "uicard";
var inject = ["slots"];
function apply(ctx) {
  ctx.slots.inject("conversation.chat.markdown.fence", () => ctx.slots.register({
    name: "conversation.chat.markdown.fence",
    key: "uicard",
    id: "@ustc/dsh-uicard/fence/uicard"
  }, UicardFenceLayer));
}
return module.exports; } });
//# sourceMappingURL=client.js.map
