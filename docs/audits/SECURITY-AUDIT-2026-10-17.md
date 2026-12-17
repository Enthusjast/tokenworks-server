# 发行仓 TokenWorks 安全审计（2026-10-17 增量复核）

## 范围与方法

- **对象**：TokenWorks 发行仓 `main`（HEAD `b21783a`，版本 0.2.13，核心锁 EduWork 0.4.5 `0c0746a`）。
- **对照基线**：`docs/audits/SECURITY-AUDIT-2026-10-05.md`（H1/P1 等已修复并入核心）。
- **重点**：自 10-05 以来新增/变更的发行仓内容——`tokenworks-usage`、`tokenworks-skins`、`tokenworks-guide` 三个新插件，`cad-drawings` 技能（`dxf_tool.py`），dsh-mermaid 的 `vendorPackages` 锁，仓库 `ci/`、`tools/`、`deploy/`、`content/` 与 `.gitlab-ci.yml`。
- **方法**：全仓危险调用面扫描（子进程、`innerHTML`/`eval`/`new Function`、明文 `http://`、路由注册）→ 逐文件精读 → 工作树 + git 历史敏感材料扫描 → 对照服务端 claude-bootstrap 校验逻辑（`parse_client_models`）与核心更新链路。
- **按信任边界**：登录凭据 → 更新与签名 → 本机 HTTP/路由 → 模型网关与用量 → CI 与密钥。未做动态渗透与运行时验证。

## 结论

本轮**未发现高危或中危问题**。相比 10-05 审计，新增插件与服务端模型下发配置均保持了既有安全基线；发现 2 个低危和 2 个观察项（见下）。

| 编号 | 级别 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- | --- |
| N1 | 低 | `edition/skills/cad-drawings/scripts/dxf_tool.py:313`（`cmd_apply` 的 `move_layer`） | `msp.query(f'*[layer=="{step["from"]}"]')` 把 plan.json 里的 `from` 值**直接拼进 ezdxf 实体查询表达式**。ezdxf 查询不是 `eval`，不能执行代码；但 `from` 含 `"`、`\`、`]`、`&`、`|` 等字符时可被构造成不同过滤条件（改变匹配集合），或让查询解析异常（已由外层 `DXFError` 捕获、整体失败，不会写坏文件，输入也恒为另存不覆盖）。 | 用固定查询如 `msp.query(...)` 后逐个 `e.dxf.layer == from` 比较；或先校验 layer 名（拒绝含 `"`、`[`、`]`、`\` 的输入）。同文件的 `replace_text`/`rename_layer` 用的是 API 遍历，无此问题。 |
| N2 | 低 | `edition/plugins/tokenworks-guide/src/client.ts:64` 面板 iframe | 应用内教程 iframe 未设 `sandbox` 属性（内容为随包静态页面，宿主 serve 已带 `CSP: default-src 'none'`、`X-Content-Type-Options: nosniff`，src 固定且 theme 只取 `light|dark`）。当前无可利用路径，属纵深防御。 | iframe 加 `sandbox=""`（无需脚本，页面只读+主题由宿主写入），成本低。 |
| O1 | 观察 | `edition/plugins/dsh-mermaid` 与 `tokenworks-guide` 路由 | 与 10-05 A3 同款：两插件路由未各自调 `connection.requestRejection()`。核心 H1 修复（`eacccc3`）后 webServer 框架是否统一补查需在核心侧确认；本仓插件未新增违反该约定的路由。 | 随核心升级核对；若框架未统一，则在本仓给这两路由补检查。 |
| O2 | 观察 | `content/plan.json` 为 `development` 渠道、revision 3 | 仓库内只存开发渠道的签名配置；正式渠道签名由负责人本地执行（runbook §6）。占位 clientId 正确未入库。 | 维持现状；发正式前确认 content 包上传与校验流程（runbook §6）。 |

## 已核对、无问题的部分

- **新增插件网络面**：`tokenworks-usage` 通过 **Typert 远程协议**（`@deepseek-ai/dsh-typert-protocol`）暴露 `snapshot`，不注册独立 HTTP 路由；用量查询复用 bootstrap 下发的网关地址与 Key（`siteURLFrom` 剥离 `/v1` 尾段），带 15s 超时、256 KiB 响应上限、30s 成功缓存 / 5s 失败退避；错误不经日志含 Key 取值。`tokenworks-skins` 无网络面，皮肤值全部硬编码在 `SKINS` 白名单（`normalizeSkin` 回落默认），注入首屏的是固定样式表 + 白名单 id。`tokenworks-guide` 唯一路由 `/eduwork-user-guide/` 为只读静态服务：`resolveGuidePath` 拒绝 `..`、URL 编码穿越、反斜杠、空字节、隐藏文件、未知扩展名，测试 `serve.test.mjs` 覆盖上述全部用例；响应带严格 CSP 与 `nosniff`，仅 GET/HEAD。
- **model/preferences 存储**：`model-store.js` 读取本地覆盖 JSON 时过 `validateOverrides`（键、范围、schema 校验），失败回落默认。
- **bootstrap 插件**（与 10-05 结论一致）：网关地址强制 HTTPS、禁凭据/片段，自定义请求头不得覆盖 `authorization`/`cookie`/`host` 等；错误信息只含键名；日志不记 bootstrap 响应正文（其中含网关 Key）；401 时主动退出登录并撤下模型服务；`notReadyGuard` 在未就绪时给出可读错误而非内部异常。
- **CAD 技能**：`subprocess.run([tool, "-y", "-o", out, path], ...)` 参数数组、无 shell；`convert`/`apply` 均拒绝覆盖输入文件（`abspath` 比较）；DWG 转换器通过注册表/环境变量定位，未拼接执行。仅见 N1 一处查询拼接。
- **前端 XSS**：`tokenworks-models`/`tokenworks-usage` 客户端全部 `React.createElement`；`innerHTML`/`new URL` 命中均为 typert/zod 的 IP 校验运行时与 json-schema URL，属误报；`new Function` 仅 mermaid 依赖的 schemastery（数据可信）。
- **CI 与密钥**：`.gitlab-ci.yml` 用 `workflow.rules` 排除 fork MR（`CI_MERGE_REQUEST_SOURCE_PROJECT_ID == $CI_PROJECT_ID`）；`codesign` 标签的签名作业只响应受保护分支/标签/`web+CODESIGN=1` 手动启动，MR 检查跑不带证书的 `windows/tokenworks` runner；`publish-release.sh` 用 0600 header 文件、`create-release.sh` 用 `-H @-` 从管道传令牌，均不上命令行；`checkout-core.ps1` 按 `core.lock.json` 的提交 SHA 浅取并在 `finally` 里清掉 job 令牌 URL，`core.lock` 的 `commit` 必须已推送。`upload-release.ps1`/`build-desktop.ps1` 不触碰 rclone 口令（由 runner 操作者配置远端）。
- **供应链**：`dsh-mermaid` 用 `vendorPackages` 精确锁 mermaid 12.1.0 + sha512 + 文件白名单（package.json/LICENSE/dist/mermaid.min.js）；插件均无直接运行时依赖。核心 `source-probe` 锁与 Runtime 覆盖（pnpm 11.28.2、fflate 0.8.3、Electron 44.5.1）为 10-05 审计记录的处理结果，随包之前已核对。
- **更新与内容签名**：`edition/desktop/*-updates.json`、`publisher-bootstrap*.json` 只含公钥；更新私钥、内容签名私钥仅存在于负责人钥匙串/文件，脚本从标准输入或钥匙串读取，不落盘不打印。
- **deploy 同步**：`validate-update-map.py` 只接受「路径→云盘直链」白名单行、拒绝删除/改指已发布路径（含 `DOWNLOAD_ROUTES` 允许集）；`sync-updates.sh` 带 `flock`、先校验后替换、失败恢复旧表、只增不删。
- **仓库密钥**：工作树 + 全部 git 历史检索，命中的均为钥匙串条目名（`tokenworks-sparkle-key`、`tokenworks-notary`、`git.ustc.edu.cn-release`）的**引用**而非值；从未提交 `.env`/`.pem`/`.p12`/令牌。

## 与 10-05 基线的衔接

- H1/W1（微信接口鉴权）、P1（Electron 44.5.1）、D1（pnpm 11.28.2）、D4（fflate 0.8.3）等核心侧修复未在本次发行仓范围复查，随核心 0.4.5 进入发行（0.2.13 前已核对）。
- 本次审查未复核服务器 `.env`/nginx 运行态（S1–S3 状态见 10-05 报告处理表）。

## 处理建议

1. **顺手修**：N1（dxf `move_layer` 改遍历比对或校验 layer 名）；N2（guide iframe 加 `sandbox=""`）。均为低危，可在任一常规改动里带上。
2. **随核心核对**：O1（mermaid/guide 路由鉴权在核心升级后确认 webServer 框架是否统一补 `requestRejection`）。
3. **维持**：O2 开发渠道内容签名流程，正式发布时按 runbook §6 操作。

## 记录（2026-10-17）

- 审查时 HEAD：`b21783a`（core.lock 锁定 EduWork 0.4.5 `0c0746a`），VERSION 0.2.13。
- 本报告与 `SECURITY-AUDIT-2026-10-05.md` 构成发行仓审计主档（10-05 全项目 + 10-17 增量）。

## 处理结果（2026-10-17）

- **N1 已修**：`move_layer` 改为遍历模型空间、逐个比对 `e.dxf.get("layer") == from`，plan.json 的取值不再拼进 ezdxf 查询表达式。
- **N2 已修**：教程 iframe 加 `sandbox="allow-popups allow-popups-to-escape-sandbox"`。页面无脚本，只保留站外链接（`target="_blank"`）在新窗口打开；`src/client.ts` 与 `lib/client.js` 同步修改，插件测试 14 项通过。
- **O1 不改**：核心未在 webServer 框架层统一补 `requestRejection`，仅 dsh-wechat 自行检查。mermaid 路由只提供公开的 mermaid UMD 构建与语法校验，guide 路由只提供随包静态教程，均不涉及凭据或用户数据，维持现状；以后新增读写用户数据的路由须自行调用 `requestRejection`。
- **O2 维持**。
