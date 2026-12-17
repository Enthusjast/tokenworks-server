# @eduwork/dsh-desktop-pet 0.1.1

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-desktop-pet/`（实际随包文件，行号相对该目录）。Host 侧 `lib/index.js`、`lib/skin.js`、`lib/skin-files.js`、`lib/pet-state.js`、`lib/typert*.js`；宠物窗口页面 `lib/page/pet.html`、`lib/page/pet.css`、`lib/page/pet.js`（312 行，运行在桌面壳的独立 BrowserWindow 里）；设置页 `lib/client.js` 是 esbuild 压缩产物（337 KB，业务代码集中在第 66 行，下文用关键字定位后给行号并摘录）；`skins/`（小页、小页蓝、大肥鱼、小花狮等素材）；`cordis.patch.yml`、`package.json`、`README.md`。装配为 `{id: eduwork-desktop-pet, config: {enabled: false}}`——默认关闭，用户开启后才向桌面壳申请窗口。

边界说明：**宠物窗口的 IPC 与窗口行为不在本包内**。包只消费宿主注入的 `desktopServices` 服务（`lib/index.js:11` `static inject = ['desktopServices']`）与页面里的 `window.eduworkPet`（`lib/page/pet.js:8`）；后者由核心 `EduWork/dsh-electron/src/preload-pet.cjs` 暴露、`desktop-pet.mjs` 承接。这两处不在 npm 包范围，未在本报告内审计，见安全表标注。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/skin-files.js:8-24`；`lib/skin.js:14`、`:20-35`、`:73-125` | 皮肤只从**包内** `skins/` 读取，且逐项校验：`lstat` 必须是普通文件、总量 ≤20 MB、`skin.json` ≤64 KB；文件名受 `const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(?:svg\|png\|webp)$/u` 约束（`lib/skin.js:14`），与目录 `join` 后不可能 `../` 逃逸；清单字段白名单 `only()`、数值区间、动画/帧数/播放方式枚举全部校验；`readSkin` 还用 `imageProblem` 校验 PNG/WebP 魔数与尺寸、SVG 规则。`readBuiltinSkins` 对每个目录 `strict: true`（缺内置状态直接跳过并 warn），并要求 `skin.id === 目录名`（`lib/skin-files.js:37-51`） | 无需修改，这是本包最扎实的部分 |
| 说明 | `lib/skin.js:158-175` | SVG 安全规则：必须是 `<svg` 起始、禁止 `<!DOCTYPE/<!ENTITY`、禁止 `script/foreignObject/iframe/object/embed/audio/video`、禁止 `on*=` 事件属性、禁止外部引用（`@import` 与不带 `#` 的 `href`/`xlink:href`），并要求 `viewBox`；PNG/WebP 只校验尺寸与魔数 | 无需修改；将来若要支持用户导入形象，这套校验必须保留 |
| 说明 | `lib/page/pet.html:3` | 宠物页面自带严格 CSP：`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'`，无 `unsafe-inline`/`unsafe-eval` | 无需修改 |
| 说明 | `lib/page/pet.js:5`、`:8`、`:33`、`:269` | 页面只用同源资源：`fetch('../skin/skin.json')`、`image.src = \`../skin/${encodeURIComponent(file)}\``；不连外部域名。文本一律 `textContent`（`:123` `badge.textContent = text`、`:141` `bubble.textContent = text`），全文件无 `innerHTML`/`insertAdjacentHTML` | 无需修改 |
| 说明 | `lib/index.js:14-20`、`:26`、`:42-52` | Host 侧无工具、无命令、无网络、无子进程、无文件写入：配置经 schemastery 校验（`enabled`、`skin`、`size` 50-200 步长 10、`bubbles`、`sleep`），`apply()` 只把校验后的请求交给宿主服务 `ctx.desktopServices.pet(this.request(skins))`，`skin` 先与已加载集合比对（`skins.has(selected)`），插件停用时补发 `enabled: false`（`:33-40`） | 无需修改 |
| 低 | `lib/client.js:66` | 设置页监听一个页面级自定义事件：`window.addEventListener("eduwork:pet-action", a)`，收到 `show`/`hide` 就 `n.set("enabled", c==="show")`（`a` 还会打开设置分区）。任何在 DSH 前端运行的脚本（含其他插件）都能 `dispatchEvent(new CustomEvent('eduwork:pet-action', {detail:'show'}))` 把桌宠打开/关掉，无需用户操作 | 影响仅限桌宠是否显示；建议只保留壳层菜单触发，或在事件里带上由壳层注入的一次性令牌 |
| 低 | `lib/page/pet.js:227` | 点击宠物时 `if (status.target) api.open(status.target.key)`——把状态里的 `key` 原样交给壳层打开会话。本包对 `key` 无校验（`preload-pet.cjs:18` 也只做 `String(key)`），`status.items` 由壳层下发。打开动作的实际鉴权在核心 `dsh-electron/src/desktop-pet.mjs` 的 `open` 回调 | **待确认**：核心侧是否按 key 校验会话归属。建议在核心侧只接受当前主机已存在的会话 id |
| 说明（许可） | `skins/LICENSE`；`skins/nuozi/LICENSE`；`skins/ecnu-huashi/skin.json` | 代码是 MIT（`LICENSE`），但**随包素材各有许可，不能按 MIT 再分发**：小页两套是 CC BY 4.0；大肥鱼 PNG 来自 whale-girl（MIT，需保留版权声明）；`nuozi` 素材是 `CC-BY-NC-ND-4.0`，其 `skins/nuozi/LICENSE` 里另有一段**只授予 USTC TokenWorks（词元工坊）**的具名例外（`NAMED EXCEPTION — USTC TokenWorks`），可随产品内置再分发，其他方不适用；`ecnu-huashi`（小花狮）`skins/LICENSE` 明写「belong to East China Normal University」，只声明归属、未给再分发许可 | 保留 `skins/LICENSE` 与各子目录 LICENSE 一起发布；`ecnu-huashi` 在科大发行版里是否需要内置**待确认**（属华东师大吉祥物，建议默认隐藏或移除，避免再分发争议）；`nuozi` 只能凭该具名例外内置，不能声称其素材已改为 MIT |
| 待确认 | 包外：`EduWork/dsh-electron/src/preload-pet.cjs:7-20`、`desktop-pet.mjs:93`、`:102`、`:206` | 「能否被页面内容调用任意 native 能力」取决于核心 preload/IPC，不在本包：`contextBridge.exposeInMainWorld('eduworkPet', …)` 只暴露 `on`（7 个白名单事件）、`ready`、`failed`、`interactive`、`dragStart`、`dragEnd`、`untuck`、`open`、`menu` 九个成员；窗口 `webPreferences: { preload, partition: 'eduwork-pet', sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, devTools: false }`。宠物页面因此拿不到 Node、拿不到任意 IPC 通道 | 建议另案复核核心的两个文件（尤其是 `menu`、`drag-start` 的坐标处理与 `open` 的 key），本报告不作结论 |

看过的文件：`lib/index.js`、`lib/skin.js`、`lib/skin-files.js`、`lib/pet-state.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`lib/typert-schemas.js`、`lib/client.js`（压缩产物，按 `data-eduwork-desktop-pet`、`role:"switch"`、`i("size")`、`eduwork:pet-action` 定位）、`lib/page/pet.html`、`lib/page/pet.css`、`lib/page/pet.js`、`skins/*/skin.json`（抽样）、`skins/LICENSE`、`cordis.patch.yml`、`package.json`、`README.md`；旁证（包外，仅定位不审计）`EduWork/dsh-electron/src/preload-pet.cjs`、`desktop-pet.mjs`。

## 界面一致性

设置页在「设置 → 桌面宠物」（`lib/client.js:66` `label:()=>o("nav")`，`nav: "Desktop pet"` / `"桌面宠物"`），内容是：显示开关、重置位置、形象网格、大小滑杆、气泡与打盹两个勾选、一句说明。zh/en 双语文案齐全，状态 `role="status"`、错误 `role="alert"` 都有。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:66` | 开关用原生勾选框冒充：`S("input",{type:"checkbox",role:"switch",style:Ad,checked:b.enabled===!0,…})`，样式只有 `{accentColor: Zu}` | 用 primitives `Switch` | 上游包，需 fork 或构建期补丁 |
| `lib/client.js:66` | 设置行 `{display:"flex",…,gap:16,padding:"14px 0",borderBottom:\`1px solid ${Rt}\`}` | 上下 16px、`.5px solid var(--dsw-alias-border-l2)` | 改 16px / 0.5px |
| `lib/client.js:66` | 大小用原生 `input type="range"`：`S("input",{type:"range",min:50,max:200,step:10,…style:{flex:1,maxWidth:280,accentColor:Zu}})`,无 primitives 滑块 | 用 `Slider`/`SegmentedControl` | 上游包，需 fork 或构建期补丁 |
| `lib/client.js:66` | 页内自绘标题：`S("h3",{style:{margin:0,fontSize:16,fontWeight:650,color:Sn}},i("title"))` + 12px 介绍 | 设置页不再画大标题 | 去掉 `h3`，保留 12px 说明 |
| `lib/client.js:66` | 布局是「文字在左、开关紧跟文字」：`S("label",{style:{display:"flex",alignItems:"center",gap:8,fontSize:14}},…)`，控件没有靠右；「重置位置」按钮与开关挤在同一行 | 控件靠右；开关即存、输入类用一个保存按钮 | 改成左侧 title/hint、右侧控件的设置行结构 |
| `lib/client.js:66` | 颜色 `var(--dsw-alias-label-primary, #221b18)`、`var(--dsw-alias-label-secondary, #746762)`、`var(--dsw-alias-border-l2, #e7dfda)`、`var(--dsw-alias-bg-layer-1, #fffdfb)`、`var(--chatecnu-logo-accent, var(--dsw-alias-state-business-primary, #9f2636))` | 只用 `--dsw-alias-*` | `--chatecnu-logo-accent` 是 EduWork 品牌变量，不属于 DSH 别名；兜底 hex 是浅色值，需在深色下核对 |
| `lib/client.js:66` | 按钮自绘：`{border:\`1px solid ${Rt}\`,borderRadius:8,padding:"6px 12px",…fontSize:13,cursor:"pointer"}`；皮肤卡片是自绘可点区域 | 用 primitives `Button`/卡片 | 上游包，需 fork 或构建期补丁 |
| `lib/client.js:66` | 反馈文案 `saveFailed`「设置未保存，请重试。」/「The setting was not saved. Please try again.」用 `role="status"`/`role="alert"` | 状态 12px + `role="status"`；错误 `state-error-primary` + `role="alert"` | 已基本符合；错误色 `var(--dsw-alias-state-error-primary, #a82332)` 有兜底 hex |

未截图（未运行应用）。

## 本校简化

- 可预填：`enabled` 默认 `false`（`cordis.patch.yml:5`）、`size: 100`、`bubbles: true`、`sleep: true` 已是默认；默认形象 `DEFAULT_SKIN = 'eduwork-page'`（`lib/skin.js:6`），随包还有小页蓝、大肥鱼、小花狮、糯籽。若要把默认形象改成糯籽，走 `edition/distribution.json` 的 `patches`（注意是整条替换 `config`）；糯籽素材的许可只授予词元工坊（`skins/nuozi/LICENSE` 的具名例外），小花狮属华东师大吉祥物（`skins/LICENSE` 只声明归属），建议科大发行版默认不启用小花狮。
- 可从登录信息获得：无。桌宠不涉及身份，也不读凭据。
- 用户剩余步骤：设置 → 桌面宠物 → 打开「显示桌宠」，可选形象、拖大小、拖到想要的位置；关闭由同一开关或托盘「隐藏桌宠」完成。

## 结论

**可以内置**：皮肤与素材加载校验严密（路径正则、尺寸/字节上限、SVG 禁止脚本与外部引用）、宠物页面有严格 CSP 且只用 `textContent`、Host 侧不落盘不发网络；剩余问题是一处页面事件能改桌宠开关（低）、`api.open` 的 key 校验在核心侧（待确认）、设置页自绘控件需要 fork 或构建期补丁，以及随包素材的许可边界（糯籽凭具名例外可内置，小花狮属华东师大需确认是否保留）。

## 2026-12-13 复查（并入 EduWork 782020d2、2199e156、0847b990）

- **并入内容**：形象选择器（Host 新增 `catalog`、`previewAction` 两个远程方法）、可点击的插件通知气泡（窗口高 232→248 DIP，只有桌宠、角标、气泡接收鼠标）、预览参数经 Gateway 按位置传递的修复。`pet.js`、`pet.css`、`pet-state.js`、`skin-files.js`、`typert-schemas.js` 与上游 782020d2 逐字相同；`lib/index.js`、`src/client.js`、`lib/electron/desktop-pet-core.mjs` 手工合并，保留 0.3 / React 19 适配。
- **安全**：没有新的网络访问、落盘、进程、eval、innerHTML 或依赖。`previewAction` 只读随包且已严格校验的形象：skinId 先查表，动作名用 `Object.hasOwn`，两者都按正则校验，测试覆盖 `../skins`、`__proto__`、`constructor`；返回 data URI 且有大小上限。气泡文字仍用 `textContent`。
- **界面**：选择器去掉了华东师大外链与版权文案、许可改为纯文本；样式改用官方 `--dsw-*` 变量。弹窗是原生 `<dialog>`，自己接管 Esc 和 Tab，避免关闭底下的设置面板。ECNU 形象不随包。
- **验证**：测试 92 → 95 全过。Electron 44.11.5 窗口验收脚本（`test/desktop-pet.electron.mjs`）在 macOS 上通过：两行插件气泡在 248 高的窗口内、点击打开对应提醒、150% 缩放；脚本里两处随上游带来的过期期望（SVG 形象、旧窗口宽）已改。**未验证**：真实应用里的弹窗（浅色、深色、窄窗口）、真实指针的悬停、Windows。

## 2026-12-13 补充（糯籽的两处毛病）

形象包新增两个可选字段，都只用于精灵图且严格校验：`oppositeRow`（朝另一侧的同节奏帧，转向时换行而不镜像，避免形象上的字被反过来）和 `lift`（`from`、`to` 毫秒与不超过帧高的像素，按绘制比例在每个周期内正弦上抬）。只是数据，不加载新文件、不改网络或存储；动作预览的 Typert 结构同步加了这两项。测试 95 → 99，Electron 窗口验收脚本仍通过。

## 2026-12-14 补充（糯籽 v1.2.0）

负责人同意换用作者 v1.2.0（`7b876cc2`）的图集。图集原样随附（只有第 2 行朝左小跑重画），行号表不变，`skin.json` 只把完成时跳跃的 `lift.height` 从 18 改为 54。

桌宠插件改动：`animationMotion` 新增可选参数 `headroom`，上抬按绘制像素封顶；`pet.js` 传入「桌宠在窗口里的上边距减 4 像素」。最大尺寸时 54 帧像素约 66 像素，超过窗口头顶的 64 像素留白，不封顶会被裁掉。

安全：只换了一张随包图片和一个数值，没有新的网络、文件、进程或依赖。界面：拖动往左的形象变为作者重画的帧，跳得更高。本校简化：无新配置。验证：`pet-state` 新增 3 条封顶断言，`skin` 用例改为 54；桌宠插件 99 项中 90 项通过、4 项按设计跳过，另 5 项需要官方源码目录或宿主包，本机没跑，交给 CI。Electron 窗口验收没跑。
