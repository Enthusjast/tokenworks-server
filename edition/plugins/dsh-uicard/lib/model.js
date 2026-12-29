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
export {
  DENSITIES,
  ICON_NAMES,
  TONES,
  fallbackMarkdown,
  normalizeIcon,
  parseUicard
};
