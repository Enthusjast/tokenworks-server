# 词元工坊 uicard 围栏插件

在聊天消息中原位渲染 ```` ```uicard ```` 围栏。插件只注册 DSH 官方 `conversation.chat.markdown.fence` HOC 槽位，不扫描私有 DOM，不修改核心 Markdown 渲染器，也不开放 HTML。所有文本都是 React 子节点；SVG 由受控数值生成，不使用 `dangerouslySetInnerHTML`。

## 输入契约

围栏正文是一个 JSON 对象。`type` 必填；所有卡型共用下列 envelope 字段：

| 字段 | 类型与约束 | 默认值 / 用途 |
| --- | --- | --- |
| `title` | 可选字符串，最长 200 | 标题 |
| `cap` | 可选字符串，最长 500 | 标题下说明 |
| `tone` | `neutral` / `info` / `success` / `warn` / `danger` | `neutral`；整卡语义色调 |
| `icon` | 图标白名单中的字符串 | 可选卡片标题图标；未知值局部回退为 `box` |
| `badge` | 可选非空字符串，最长 40 | 标题右侧标签 / 徽标，使用整卡 `tone` |
| `density` | `compact` / `comfortable` | `comfortable`；紧凑或舒适密度 |

样式字段适用于全部新旧卡型。颜色只引用 DSH 主题变量，或由这些变量通过 `color-mix` 派生；浅 / 深色主题不切换字段。

```json
{
  "type": "flow-v",
  "title": "发布检查",
  "cap": "完成后即可合并",
  "tone": "success",
  "icon": "shield",
  "badge": "已验证",
  "density": "compact",
  "steps": [
    { "t": "单元测试", "s": "49 项通过", "icon": "check" },
    { "t": "真实客户端复验", "icon": "arrow-right" }
  ]
}
```

## 卡型

### 既有卡型（保持兼容）

- `flow-h` / `flow-v`：`steps` 为 1–6 项，每项 `{t,s?,icon?}`。
- `tree`：`root` 为 `{t,icon?}`，`children` 为 1–24 个 `{t,s?,icon?}`，严格两层。
- `compare`：`left`、`right` 都是 `{t,s?,icon?,points}`；每列 1–4 点，point 是字符串或 `{t,s?}`。
- `kv`：`items` 为 1–32 个 `{k,v,s?}`；`v` 可为空字符串。

### `chart`：柱状图 / 折线图

字段：`kind` 为 `bar` 或 `line`；`labels` 为 1–12 个非空字符串（每个最长 80）；`series` 为 1–4 个 `{name,data,tone?}`；`unit` 可选且最长 24。每个 `data` 必须与 `labels` 等长，数值有限且绝对值不超过 `1e12`。单序列不显示图例，多序列显示图例；系列未指定 `tone` 时按固定语义色顺序分配。SVG 按容器宽度缩放，支持负数。

```json
{
  "type": "chart",
  "kind": "bar",
  "title": "季度访问量",
  "tone": "info",
  "icon": "chart",
  "badge": "2026",
  "labels": ["Q1", "Q2", "Q3"],
  "series": [
    { "name": "网页", "data": [12, 18, 16], "tone": "info" },
    { "name": "客户端", "data": [8, 11, 15], "tone": "success" }
  ],
  "unit": "万次"
}
```

折线图使用同一结构，将 `kind` 改为 `line`：

```json
{
  "type": "chart",
  "kind": "line",
  "labels": ["周一", "周二", "周三"],
  "series": [{ "name": "延迟", "data": [42, 36, 39] }],
  "unit": "ms"
}
```

### `table`：数据表

`headers` 为 1–8 个非空字符串；`rows` 为 1–50 行，每行是与 `headers` 等长的数组。单元格只能是最长 500 的字符串或有限数值（绝对值不超过 `1e12`），空字符串允许。宽表在卡片内部横向滚动，不撑破消息页面；长文本在单元格内换行。

```json
{
  "type": "table",
  "title": "检查结果",
  "tone": "info",
  "density": "compact",
  "headers": ["检查", "结果", "说明"],
  "rows": [
    ["类型检查", "通过", "无错误"],
    ["测试", 49, "全部通过"]
  ]
}
```

### `timeline`：顺序事件

`events` 为 1–20 项，每项 `{time,t,s?,icon?,tone?}`。`time` 是非空显示文本（最长 80），`t` 是标题，`s` 是副文案；项目 `tone` 缺省为 `neutral`。事件按数组顺序渲染。

```json
{
  "type": "timeline",
  "title": "发布进度",
  "events": [
    { "time": "09:00", "t": "构建完成", "s": "产物已生成", "icon": "check", "tone": "success" },
    { "time": "10:30", "t": "等待复验", "icon": "clock", "tone": "warn" }
  ]
}
```

### `metric`：KPI 指标网格

`items` 为 1–8 个 `{label,value,delta?,tone?,icon?}`。`label` 最长 80；`value` 是非空字符串或有限数值；`delta` 是最长 40 的非空展示文本，例如 `+12%`；项目 `tone` 缺省为 `neutral`。网格随容器自动换列。

```json
{
  "type": "metric",
  "title": "服务概览",
  "density": "comfortable",
  "items": [
    { "label": "成功率", "value": "99.9%", "delta": "+1.2%", "tone": "success", "icon": "trending-up" },
    { "label": "平均延迟", "value": 42, "delta": "-8ms", "tone": "info", "icon": "clock" },
    { "label": "告警", "value": 0, "tone": "neutral", "icon": "shield" }
  ]
}
```

### `callout`：语义提示

`text` 必填，最长 1000；`title`、`icon`、`badge` 等 envelope 字段可选。整卡 `tone` 控制边线、图标、徽标与背景，缺省为 `neutral`；未指定 `icon` 时使用 `info`。

```json
{
  "type": "callout",
  "title": "升级前提醒",
  "text": "请先备份会话数据，再安装新版本。",
  "tone": "warn",
  "icon": "alert",
  "badge": "重要",
  "density": "compact"
}
```

## 图标、限制与回退

图标白名单：`chip`、`cpu`、`database`、`image`、`code`、`search`、`shield`、`box`、`users`、`git-branch`、`file`、`clock`、`arrow-right`、`check`、`alert`、`info`、`trending-up`、`trending-down`、`calendar`、`table`、`chart`、`star`、`flag`。未知图标回退为 `box`，不会使其他有效内容失效。

普通标题 / 文本最长 200，副文案最长 500；数组数量、图表数值和表格形状按上文逐项限制。非法 JSON、未知 `type`、缺必填字段、空数组、非有限数、超量或超长输入均显示诊断，并回退为可读 Markdown：flow 为编号列表，tree 为缩进列表，compare / kv / chart / table / metric 为 GFM 表格，timeline 为列表，callout 为引用，无法投影时保留源码。

单个围栏最多解析 262,144 个 UTF-16 代码单元。超长输入、超出图表维度或表格行列限制时显示源码预览。回退文本最长 8,192 个代码单元，截断处显示省略号。

流式输出期间显示官方源码块，定稿后才解析渲染。

## 构建与测试

```bash
npm install
npm run check
npm run lint
npm test
```

`lib/` 是随包构建产物。`npm test` 先重建，再运行 schema、真实 React 服务端渲染、SVG / 响应式 CSS 结构、流式门控和客户端注册测试。真实客户端中的双卡原位、浅 / 深色及 390px 视口仍需另行验收，不能用这些单元测试替代。
