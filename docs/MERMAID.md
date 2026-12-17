# Mermaid 图渲染（dsh-mermaid）

对话中的 ` ```mermaid ` 代码块渲染为 SVG 图表，对应 GitLab 议题 #2。插件为社区项目 [AKS1st/dsh-mermaid](https://github.com/AKS1st/dsh-mermaid)（DSH 讨论区 #3627），MIT 许可，按原样随包，**默认启用**（负责人 2026-10-05 决定，先测试效果）。

## 为什么用社区插件

DSH 上游仓库关闭 Issues／PR，同类请求在 Discussions 至少 7 次（#610、#859、#1065、#1135、#2711、#3346、汇总帖 #6502），均无维护者回复。上游曾随代码块预览优化合入 Mermaid 静态预览，2026-09-17 以 `81e05abaab` 撤回；锁定的 0.2.0-rc.2 不含，也没有代码块渲染扩展点。上游提供后改用官方实现并移除本插件。

## 来源锁定

- 插件：提交 `2708cdf`（2026-08-17，0.5.0）。随包文件为该提交的 `package.json`、`LICENSE`、`README.md`、`cordis.patch.yml` 与 `lib/`（仓库提交的构建产物，未在本地重新构建比对）。本地改动两处（2026-10-05）：`lib/client.js` 的 `mermaid.initialize` 加 `layout: "dagre"`（配合 mermaid 12，见下）；`package.json` 包名由 `dsh-mermaid` 改为 `@ustc/dsh-mermaid`——核心只允许带作用域的发行版插件改写 DSH 依赖范围（防止与 npm 同名包混淆，npm 上的 `dsh-mermaid` 正是另一项目），客户端模块注册 id 须与包名一致，`lib/client.js` 第 2 行 `id` 同步改为 `@ustc/dsh-mermaid`（否则 Web 启动报 import failed）；其余代码不依赖自身包名；`isMermaidBlock` 先读代码块根元素的 `data-lang`（DSH rc.2 聊天区只显示 Shiki 能高亮的语言名，`mermaid` 显示为「代码块」，插件原来按标题文字识别会全部漏掉；`data-lang` 由核心装配时的客户端适配 `code-block-language-attribute` 加上，需同时改 primitives 源文件与 web 前端打包内的副本——浏览器实际加载后者），并让 MutationObserver 同时观察该属性。
- npm 上同名 `dsh-mermaid` 是另一项目（MrmoLabs），不使用。
- mermaid：`12.4.1`（2026-12-12 由 12.2.0 升级：内嵌的 DOMPurify 从 3.4.12 升到 3.4.17，命中的公告由 7 条减到 2 条，剩下两条只在 mermaid 不用的 SAFE_FOR_TEMPLATES 等模式下；12.2.0 于 2026-10-18 由 12.1.0 升级；12.1.0 于 2026-10-05 由 11.16.1 升级），构建时由 `distribution.json` 的 `vendorPackages` 从 npm 下载，校验 integrity `sha512-8uCLCSeo…mNnTtg==` 与包身份后，只取 `package.json`、`LICENSE`、`dist/mermaid.min.js`（5,757,583 字节，内置 ELK 后变大）放入插件的 `node_modules`。不安装 mermaid 的其他依赖，也不执行任何脚本。
- mermaid 12 把默认布局改为 ELK，会改变流程图、状态图、类图、ER 图等的排版；插件只用 `initialize`／`render`，接口不变。为保持原有排版，在 `client.js` 固定 `layout: "dagre"`（单张图仍可在 frontmatter 里指定 `layout: elk`）。已在浏览器实测 flowchart、sequence、class、state、ER、gantt、pie、mindmap 渲染正常，语法错误照常报错，dagre 与 ELK 输出坐标不同（设置生效）。12.1.0 同时去掉了有漏洞的 `lodash-es@4.17.23`。上游作者 8 月后未更新本插件，建议向上游说明 12 可直接使用。

| 文件 | 上游原文件 SHA-256 | 本仓现状 |
| --- | --- | --- |
| `package.json` | `dc54b597b07a…` | 本地改动，现为 `888b0c2fc5a087960e1569668cfb85f39d75a8516c6b5a5e8951e6e823632f9b` |
| `LICENSE` | `c63c03ad6c29a0c81c48a61ac14609ec7342e355eac1ee706789127b235e3d7d` | 未改 |
| `README.md` | `11c30cddcec15029ceb8a6ffa68bd6e826c0e5911521af0f7e1c1af3b5c34391` | 本地改写，现为 `6d378e08ec8f7c347feb4b3eed5385fad689e0054ccdf231fce69ed83348df4d` |
| `cordis.patch.yml` | `726f8837eca81c4aa68f1676a60a353f16fc68d6d1b79244aa7a3f34ced28693` | 未改 |
| `lib/index.js` | `4e4b291b286735f91ef635899e698380b7b18b260eacb8b3226f0a6360623022` | 未改 |
| `lib/client.js` | `08760eea2422…` | 本地改动，现为 `6705ebc5d78c15ec1129ac648e4154d2f532cafcfcc91adcf8c9abc92f5d111e` |
| `lib/invariant.js` | `2acf09b091e2d70a4d7ed38bed6d6cd2f187e1d35d157d210632c92e2caf52d8` | 未改 |
| `lib/types/client/styles.js` | `3ba695f53a5c…` | 本地改动，现为 `c66c77658bbfaffaa84f28010d5f0f0a927cefdf5790202b87c4dc249a9a5dc5` |

2026-11-25 起（0.2.205 审计 S3）：全部 20 个上游文件的完整校验值和本地改动说明登记在 `tools/upstream/SOURCES.json` 的 `communityPackages`（`@ustc/dsh-mermaid`），两个 `locale/` 文件登记在 `addedFiles`，由 `tools/upstream/check-sources.mjs` 在每次检查和每次构建时核对：未声明改动的文件必须与上游校验值一致，目录里不能有未登记的文件。上表只作阅读用，以登记表为准；此前这里的三个校验值（`package.json`、`README.md`、`lib/client.js`）在后续本地改动后没有更新，而原来依据的 `source-receipt.json` 自 11-20 起不入库。上游校验值取自本仓首次引入该提交的 `498d6253`，与当时本表记录一致；`lib/` 仍是上游提交的构建产物，没有在本地重建比对。

## 工作方式与审核（2026-10-05，静态）

- Host 在本机 Web 服务注册 `/mermaid-dist/config.json` 和 `/mermaid-dist/mermaid.min.js`（只允许这两个文件，有路径穿越保护）。Client 观察对话区，遇到已完成的 mermaid 代码块时按需加载 mermaid，渲染为 SVG；不使用 CDN，无遥测。
- 配置：`securityLevel: strict`（DOMPurify 清理、不绑定点击回调），`maxTextSize` 50000，`maxEdges` 2000，主题跟随浅色／深色。渲染失败保留原代码块并显示错误摘要。
- 与 rc.2 静态比对：依赖的 `.md-code-block`、类名含 `infostring`／`action` 的元素、`pre` 与 `body[data-ds-dark-theme]` 在 rc.2 源码与已构建产物中都存在。“发送给 AI 修复”查找 `textarea[data-phase]`，rc.2 输入框已改为可编辑 div，该按钮会退化为复制错误报告。
- 已知：SVG 以 innerHTML 插入且未关闭 htmlLabels，讨论区 #7613 指出图中的外部图片仍会被请求；rc.2 对话 Markdown 本身已显示模型输出中的远程图片，不构成新的暴露面。
- 依赖对话区私有 DOM，DSH 升级后须重新核对上述选择器。

## 待验收

dev 包实机：流程图、时序图、甘特图等常见图；浅色／深色切换；全屏缩放与平移；流式输出过程中不闪烁、完成后渲染；渲染失败的提示；长对话性能；DSH 升级后的兼容性。
