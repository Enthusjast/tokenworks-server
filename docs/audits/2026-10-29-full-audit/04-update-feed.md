# 词元工坊更新源与签名一致性审计（04-update-feed）

- 审计时间：2026-10-29（Asia/Shanghai）
- 审计方式：只读，离线。未联网、未修改任何仓库文件、未做任何 git 写操作。
- 校验脚本（仅用于本地只读核对）：`F:\git.ustc.edu.cn\dsh-desktop\.audit-tmp\ed25519.py`（纯 Python Ed25519 验签实现，已通过 RFC 8032 官方测试向量自检）、`F:\git.ustc.edu.cn\dsh-desktop\.audit-tmp\audit_update_feed.py`（发送源仓库交叉核对）。
- Windows 换行说明：本机 `core.autocrlf=true`，工作树文件为 CRLF、git blob 为 LF。**所有验签一律使用 `git show HEAD:<path>` 取出的 blob 原始字节**，避免 CRLF 破坏签名导致的误报。

## 两个仓库 HEAD

| 仓库 | 分支 | HEAD |
| --- | --- | --- |
| `tokenworks-updates` | main | `e4f773ae7cca73037120dea0efa8091987aff8dc`（提交信息：TokenWorks 0.2.105） |
| `tokenworks` | main | `e76d85bad009987d2d27101eca9fc78419472f83`（core lock: notification settings no longer flash） |

两个仓库工作树均干净（`git status --short` 无输出）。

## 一、应成立的校验规则（从代码与部署脚本归纳）

依据：`tokenworks/deploy/validate-update-map.py`、`tokenworks/tools/update-map.mjs`、`tokenworks/tools/update-source.mjs`、`tokenworks/tools/update-downloads.mjs`、`tokenworks/tools/sign-content.sh`、`tokenworks-updates/deploy/sync-updates.sh`、EduWork `dsh-host/content-update-protocol.mjs`、`dsh-desktop/internal/updater/signature.go`。

1. **跳转表不可变**：`nginx/tokenworks-updates-map.conf` 中每个 `/claude/tokenworks-updates/(development|stable)/<版本>/<文件>` 路径都必须是唯一的「路径 → `https://pan.ustc.edu.cn/seafile/seafhttp/f/<hex>/;`」行；已发布路径不得删除、不得改指向；只有三个固定下载入口（`stable/download/TokenWorks-macos-arm64.dmg`、`TokenWorks-windows-x64-setup.exe`、`TokenWorks-linux-x64.AppImage`）允许在发布时更换目标。
2. **清单自洽**：`latest-*.json` 的 `channel` 字段必须与所在目录渠道一致；清单内所有 `url` / `sha256Url` / delta 的 `url` 必须指向本渠道、本版本，且对应的 `static/<渠道>/<版本>/<文件>.sha256` 必须存在，其内容前半为 `<sha256>  <文件名>` 且与清单中的 `sha256` 一致。
3. **签名完整性**：每个 `latest-*.json.sig` 必须是对**同目录同名 json 的原始字节**的 Ed25519 签名（Windows/Linux/Mac 共用更新公钥 `RQvX20GN6cGtdYFx1yGK32jV8HApAZuE1TLs6zFvQuQ=`，见 `edition/desktop/windows-updates.json|linux-updates.json|mac-updates.json`）。签名应能离线验签通过。
4. **Mac appcast**：`static/<渠道>/appcast.xml` 为合法 XML；每个 `<enclosure>` 引用的包应有 `.sha256` sidecar；签发用随包公钥（同上）。
5. **内容签名配置**：`content/<渠道|v2/<渠道>>/latest.json` 的 `payload`（base64url）由内容公钥（`edition/publisher/publisher-bootstrap.json` 中的 `publicKey`）签名；payload 中的 `channel` 与目录一致；`bundle.bytes`、`bundle.sha256` 与对应 `bundles/content-<rev>-<sha256>.json` 文件一致，且文件名的 sha256 部分等于其内容哈希；0.2.104 起新源（v2）`issuer` 为 `/oidc`，旧源（v1）为 `/doc/oidc`。
6. **渠道隔离**：development 通道不得把 stable 内容当作 dev 密投递下去（反向——stable 镜像到 development 是 update-source.mjs 的既定行为，属允许），stable 不得指向 `-dev` 版本。

## 二、实测结果（全部离线）

### 2.1 签名完整性

**Windows/Linux 清单 .sig（blob 字节验签，均通过）**

| 清单（仓库内路径） | 验签（blob） |
| --- | --- |
| static/stable/latest-windows-amd64.json | 通过 |
| static/stable/tokenworks/latest-windows-amd64.json | 通过 |
| static/stable/latest-linux-x64.json | 通过 |
| static/stable/tokenworks/latest-linux-x64.json | 通过 |
| static/development/latest-windows-amd64.json | 通过 |
| static/development/tokenworks/latest-windows-amd64.json | 通过 |

- 6 份 `.sig` 均为 64 字节 Ed25519 签名、base64 88 字符、符合 `sync-updates.sh` 的 `[A-Za-z0-9+/]{86}==` 格式检查。
- 6 份清单的 `channel` 字段均与所在目录一致（stable / development）。
- 更新公钥在三个 `edition/desktop/*-updates.json` 中一致，且**未发现任何“用错通道密钥”迹象**（三平台共用同一把更新公钥属设计）。

**内容签名配置 latest.json（payload 验签，均通过）**

| 清单 | 验签 | payload.channel | revision |
| --- | --- | --- | --- |
| content/stable/latest.json | 通过（内容公钥） | stable | 3 |
| content/development/latest.json | 通过（内容公钥） | development | 3 |
| content/v2/stable/latest.json | 通过（内容公钥） | stable | 4 |
| content/v2/development/latest.json | 通过（内容公钥） | development | 4 |

- 内容公钥取 `edition/publisher/publisher-bootstrap.json` 的 `publicKey`（DER SPKI，末 32 字节为 Ed25519 公钥点）。
- 未发现 channel 字段与目录不一致。

### 2.2 清单 / 哈希完备性

- `static/` 下共 **254 个发布产物 artifact**（`.sha256` 对应物，含 Windows zip / 增量包 / Mac zip / 增量 / Linux AppImage）；每条 artifact 都有对应 `.sha256` sidecar，且 nginx 跳转表中有对应路由（`sidecar→map` 缺失 = 0，`map→sidecar` 缺失 = 0）。
- 6 份 `latest-*.json` 内全部 artifact/delta 引用（url、sha256Url）经交叉核对：**文件存在、channel/version 前缀一致、sidecar 内 sha256 与文件名与清单完全一致**。
- `static/stable/latest-linux-x64.json` 与 `static/stable/tokenworks/latest-linux-x64.json` 内容仅 zsyncUrl 前缀不同；Windows 同理（root 旧前缀 `/doc/claude/tokenworks-updates`，`tokenworks/` 子目录新前缀 `/tokenworks/updates`）——与 update-source.mjs 的 `windowsBases` 设计一致。
- **zsync 离线核验通过**：`static/stable/TokenWorks-x86_64.AppImage.zsync`（1,233,516 B）实测 sha256=`eacde0e9a540637eacac6ae867f7f2043e64557739668650be035a47b836af90`，与两份 linux 清单的 `zsyncSha256` 完全一致；zsync 头内 `URL:` 指向 `stable/0.2.105/TokenWorks-0.2.105-x86_64.AppImage`，与清单 `url` 一致。

### 2.3 appcast.xml

- `static/stable/appcast.xml` 与 `static/development/appcast.xml` **字节完全相同**，均指向 `/stable/0.2.105/` 下的 Mac 包与增量：
  - TokenWorks-0.2.105-macos-arm64.zip（length 682188905）
  - 5 个 macos 增量（deltaFrom 0.2.101/0.2.102/0.2.103/0.2.104/0.2.13）
- 6 个 `<enclosure>` 均能在 `static/stable/0.2.105/` 找到 `.sha256` sidecar。
- 6 个 `sparkle:edSignature` 均为 88 字符 base64（64 字节 Ed25519 签名）——但**无法离线核验其内容是否匹配真实包**（见 §四）。
- 设计中 appcast 不做独立 `.sig`（Sparkle 把签名嵌入 enclosure），因此“appcast 缺少 .sig”不成立为缺陷。

### 2.4 channel 隔离

- stable 侧：所有 manifest/appcast/map 路由均指向 stable 前缀，无任何 `-dev` 版本被 stable 误指。
- development 侧：Windows manifest 与 Mac appcast 当前内容 = **stable 0.2.105 的镜像**（appcast 两渠道字节相同；Windows 正式版按 update-source.mjs 第 85-87 行同时写入 development 并各自按渠道签名）。这是**既定设计**（我们不发 dev 在线更新，dev 渠道用户实际读到 stable）。因此**不存在“dev 内容混入 stable”**；反向的 stable→dev 镜像属允许。
- 内容配置 v2：`content/v2/stable` 与 `content/v2/development` 均指向 content-4（rev 4，issuer `/oidc`）；v1 旧源仍指向 content-3（rev 3，issuer `/doc/oidc`），供 0.2.103 及更早客户端读取。

### 2.5 content/plan.json 一致性

- `tokenworks/content/plan.json`：revision 4、configuration.revision 4、requires.minClient=`0.2.0-dev.20260101.1`、capabilities=`["package:@eduwork/dsh-oidc"]`。
- 与 `content/v2/{stable,development}/latest.json` 的实际 payload 一致（rev 4 / minClient / capabilities 全部匹配）。
- v1 旧源 content-3（rev 3）与 v2 内容包 content-4（rev 4）的 `issuer`：v1=`https://id.ustc.edu.cn/doc/oidc`、v2=`https://id.ustc.edu.cn/oidc`，与 AGENTS.md / README 关于 0.2.104 起换 `issuer /oidc` 的说明一致。
- 3 个内容包文件名中的 sha256 与文件内容哈希一致；latest.json 的 bundle 声称（bytes/sha256）与仓库文件完全一致。

### 2.6 孤儿 / 陈旧

- 无“引用已删版本”：254 条 map 路由 ↔ 254 个 sidecar 一一对应（0/0 缺失）。
- 有 235 个历史版本 sidecar 未被当前 latest/appcast 引用——这是“只增不删”策略的预期结果（旧客户端可能仍在下载），且它们在 map 中都有路由、可访问；不视为缺陷。
- 存在 content-2（v1 旧包，83dc…）——是 content-3 之前的历史版本，仍保留在仓库中服务旧的 revision-2 客户端查阅；不属于孤儿（只增不删保留），无 latest.json 指向它但在 map/存储层面无害。

### 2.7 下载路由

- `tools/update-downloads.mjs` 的 `downloadRoutes`（三个固定入口）与 `deploy/validate-update-map.py` 的 `DOWNLOAD_ROUTES`、map 中的三个 `stable/download/*` 行完全一致。
- map 中这三个固定入口均可被 `update-downloads.mjs` 更新指向（map 行存在），其余版本化路径不可被改动。
- map 本身格式再次通过 `validate-update-map.py` 的解析逻辑（每行均为允许格式、无重复路径、map 边界完整）。

## 三、发现

### [建议] development 渠道当前完全镜像 stable（Windows 清单与 Mac appcast 均为 0.2.105 stable）
- 仓库 相对路径:
  - tokenworks `tools/update-source.mjs:85` `tools/update-source.mjs:156`
  - tokenworks-updates `static/development/latest-windows-amd64.json` `static/development/appcast.xml` `static/stable/appcast.xml`
- 描述与证据：`update-source.mjs` 对 Windows 正式版 `for (const target of channel === 'stable' ? ['stable','development'] : [channel])`，对 Mac 则 `writeStatic('stable/appcast.xml', appcast); writeStatic('development/appcast.xml', appcast)`。实测两份 appcast 完全相同、均指向 `/stable/0.2.105/`；development 版 Windows 清单也指向 0.2.105。统计：static/development 下 17 个版本目录、80 个 `.sha256` sidecar，内容均与 stable 对应版本一致；development 无独立 dev 版本内容。
- 影响：按“通道隔离”审计口径，development 通道当前并不承载任何真正 dev 版本的更新内容；内测用户切 development 实际收到稳定版。属设计意图，但审计上易被误读为“dev 污染 / 通道失效”。
- 修复建议：无需修改数据；建议在 `static/development/` 增加说明（如 README 一句），或在 appcast/manifest 中保留该镜像关系注释，使后续维护者不会误以为 development 是独立 dev 源。若未来要发 dev 在线更新，需按 update-source.mjs 的 `X.Y.Z-dev.*` 通道逻辑重新生成（Mac dev 目前明确不支持，见 `tools/update-source.mjs:116`）。

### [建议] 仓库无 `.gitattributes`，Windows 工作树 CRLF 会破坏基于工作树字节的验签（当前 blob 与签名一致，不构成现网缺陷）
- 仓库 相对路径：tokenworks-updates（仓库根无 `.gitattributes`）；受影响文件 `static/**/latest-*.json(.sig)`、`appcast.xml`
- 描述与证据：本机 `core.autocrlf=true`，`git ls-files --eol` 显示所有清单 `i/lf w/crlf`。用工作树字节验签 6/6 失败、用 `git show HEAD:` 的 blob 字节验签 6/6 通过。当前仓库内 blob 为 LF、签名与 blob 匹配，服务器（Linux）同步也是 LF，因此**现网无问题**。
- 影响：在 Windows 上对工作树直接验签会误报；若未来有人用工作树字节手工重签（绕过 update-source.mjs），会产出与 blob 不一致的签名，导致服务器同步后客户端验签失败。
- 修复建议：仓库根增加 `.gitattributes`：
  `*.json text eol=lf`、`*.sig text eol=lf`、`*.xml text eol=lf`（至少覆盖 static/ 与 content/），并固定验签用途为 git blob 字节。改属新建配置文件，不对现有 blob 内容造成影响。

### [建议] 内容配置旧源（content/ v1）仍停留在 revision 3，而 plan.json / v2 已是 revision 4；content-2 成为保留的历史包
- 仓库 相对路径：tokenworks-updates `content/stable/latest.json`、`content/development/latest.json`、`content/bundles/content-2-83dc….json`
- 描述与证据：v1 两渠道 latest.json rev=3、指向 content-3；v2 两渠道 rev=4、指向 content-4；plan.json rev=4。README 明确“旧源…不再更新，0.2.103 及更早版本读取”。content-2（83dc…）是 rev2 的历史内容包，现无任何 latest.json 指向。
- 影响：无功能性缺陷（旧客户端按旧地址取旧包）。仅提示：v1/v2 使用各自的 revision 序列，0.2.104 后签名配置已完全切到 v2，v1 渐变留档。
- 修复建议：不改数据；可在 README 中补一句“旧源保留至 0.2.10x 全部回收后再清理”，防止未来有人误以为 v1 缺失。

### [建议] 0.2.13 稳定版没有 Linux AppImage（符合该版发布范围，非缺陷）
- 仓库 相对路径：tokenworks `docs/releases/0.2.13.md:3`；tokenworks-updates `static/stable/0.2.13/`（无 AppImage.sha256）
- 描述与证据：0.2.13 发布说明明确“本版只提供 Windows 与 macOS，Linux 仍为 0.2.12”。对应地 `static/stable/0.2.13` 只有 Windows/Mac 的 12 个 sidecar，无 `TokenWorks-0.2.13-x86_64.AppImage.sha256`，map 中也没有 0.2.13 的 Linux 路由。
- 影响：无；0.2.13 的 Linux 用户维持 0.2.12，通过 latest-linux-x64.json 直接取 0.2.105（0.2.105 的 Windows 清单含 from-0.2.13 增量；Linux 走整包/AppImage）。
- 修复建议：无需处理；若 0.2.13 后续补发 Linux 包，需补同一 map 路由与 sidecar。

### [信息] 未能静态验证的（需服务器/在线核对）
见 §四。

## 四、新增发现统计与未能静态验证清单

### 新增发现统计
| 级别 | 数量 |
| --- | --- |
| 高危 | 0 |
| 中危 | 0 |
| 建议（含信息） | 4 |
| **合计** | **4** |

四条均为“建议/信息级”，未发现高危或中危违规项。核心结论：**当前 tokenworks-updates HEAD 的清单、appcast、跳转表、签名与内容配置互相自洽，所有离线可验证的签名均验签通过，无孤儿路由、无引用缺失、无跨渠道密钥误用**。

### 未能静态验证清单（需在线核对）
1. **真实二进制的哈希/长度/Sparkle 签名**：仓库只包含 `.sha256` sidecar 与 zsync，不包含实际 zip/delta/AppImage/dmg（存放在科大云盘，经 nginx 302 跳转）。因此：
   - `latest-*.json` 中声明的 `bytes` 与实际云盘文件大小是否一致；
   - 各 `.sha256` 是否真为对应云盘文件的哈希；
   - Mac appcast 的 `length` 与 `sparkle:edSignature` 是否与真实 `.zip/.delta` 匹配；
   均无法离线确认。建议用服务器上的 `curl -I`/下载后 sha256 核对。
2. **固定下载入口内容**：`stable/download/TokenWorks-macos-arm64.dmg`、`TokenWorks-windows-x64-setup.exe`、`TokenWorks-linux-x64.AppImage` 三条入口是否存在、是否指向最新版（0.2.105），需在线核对 HTTP 302 目标。
3. **服务端同步状态**：`sync-updates.sh` 是否已把 HEAD `e4f773a` 实际部署、`tail -n ~/nginx/logs/tokenworks-updates-sync.log` 是否为 “deployed e4f773a”。
4. **内容配置 clientId**：签名内容包中 `clientId` 为签名时注入（仓库中的 `configuration.json` 为占位符 `replace-with-tokenworks-client-id`），实际下发的 clientId 是否正确需在线拉取 `tokenworks-content/v2/bundles/content-4-….json` 并用内容公钥验签后核对。

## 五、审计方法说明（只读）

- 未执行任何 `git push` / `git commit` / `git checkout` / `git add`；`git show HEAD:<path>` 为只读。
- 未修改两个仓库的任何文件；审计工作脚本与报告位于 `F:\git.ustc.edu.cn\dsh-desktop\.audit-tmp\` 与 `F:\git.ustc.edu.cn\dsh-desktop\audit-reports\`。
- 验签采用自实现纯 Python Ed25519（RFC 8032），已用官方测试向量自检通过后才用于审计数据。
