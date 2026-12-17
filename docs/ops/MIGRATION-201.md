# 从 0.2.109 迁移到新底座（0.2.201）

0.2.109 是旧底座的最后一个版本，也是迁移的缓冲：所有老版本先到 109，再由 109 引导安装 201。

## 流程

| 步骤 | 操作 | 对用户的影响 |
| --- | --- | --- |
| 1 | 发 0.2.109，走原来的更新源 | 后台下载，重启后生效；同时写好旧数据位置 |
| 2 | 横幅催升级，约 1～2 天（见「服务端」一节） | 底部通栏提示重启或重新下载 |
| 3 | 开 ai-bootstrap 版本门禁（见「服务端」一节） | 低于 109 的客户端不再有可用模型，只看到升级提示 |
| 4 | 审计日志里 109 占绝大多数后，发 201 安装包 | 无 |
| 5 | 迁移清单设为 `remind`（见「迁移清单」一节） | 右下角提示，可稍后 |
| 6 | 约 24 小时后设为 `required` | 整页拦截，微信和定时任务停止 |
| 7 | 固定下载入口切到 201 | 新用户直接装新版 |

## 迁移清单

清单在 tokenworks-updates 的 `static/<渠道>/latest-migration.json` 和 `.sig`，由服务器的同步脚本发布，不用改服务器。清单不存在时客户端不提示，这是发布 109 之后、切换之前的正常状态。

`ci/release-desktop.sh` 发 201 时自动生成 `spec.json` 草稿（`~/tokenworks-releases/migration-<版本>.json`）：Windows 填安装程序的云盘直链、文件名、SHA-256 和大小，Mac、Linux 填 DMG、AppImage 的云盘直链，草稿已用 109 的判定规则（`tools/migration/migration-rules.mjs`）核对过格式。`targetVersion` 始终写 `0.2.201`，即使安装包是更新的版本，原因见下一节。要补说明时加 `notes`。手写时格式如下，放在仓库之外：

```json
{
  "targetVersion": "0.2.201",
  "validDays": 30,
  "notes": { "zh": "可选的补充说明", "en": "Optional notes" },
  "artifacts": {
    "windows-x64": { "kind": "installer", "url": "https://…", "fileName": "TokenWorks-0.2.201-windows-x64-setup.exe", "sha256": "…", "bytes": 123456789 },
    "macos-arm64": { "kind": "link", "url": "https://id.ustc.edu.cn/doc/claude/tokenworks-updates/stable/download/TokenWorks-macos-arm64.dmg" },
    "linux-x64": { "kind": "link", "url": "https://id.ustc.edu.cn/doc/claude/tokenworks-updates/stable/download/TokenWorks-linux-x64.AppImage" }
  }
}
```

### 目标版本为什么固定为 0.2.201

目标版本只决定谁会看到提示：本机版本低于它的客户端才提示，安装包可以是更新的版本。0.2.201–0.2.205 的安装包里也带着这项检查，并且认不出自己是新底座：

- 判断「是不是旧底座」靠 `EDUWORK_USER_AGENT_PRODUCT`，而新底座的 tokenworks-desktop 也设了这个变量（`TokenWorks/0.2.20x`）。到 0.2.206 才改成有 `TOKENWORKS_USER_AGENT_PRODUCT` 就跳过（11-22 的 `e032bb50`）。
- 所以目标写成高于 0.2.201 的版本（例如 0.2.205）时，0.2.201–0.2.204 会按清单弹「需要完整安装」；状态是 `required` 时还会整页拦截、停掉微信和定时任务。0.2.205 发布当天短暂出现过，当时在服务器上改正。
- 写 0.2.201 时，0.2.201–0.2.205 的本机版本都不低于目标，判为不提示。

这几版用户手里的代码改不了，dev 里删掉迁移通知（2026-12-15）也不影响它们。所以 `tools/migration/migration-manifest.mjs` 拒绝高于 0.2.201 的值，`ci/release-desktop.sh` 的草稿也固定写 0.2.201，不留命令行开关。等 0.2.205 及以下都不再受支持，才可以经评审放开。

另外，0.2.201–0.2.205 每次启动都会把自己的数据目录写进 `tokenworks-migration/source.json`（109 记下旧数据位置的那个文件），这与清单的目标版本无关，固定 0.2.201 也挡不住。

### 签名与发布

由负责人签名，再提交推送 tokenworks-updates：

```bash
security find-generic-password -a tokenworks -s tokenworks-sparkle-key -w | node tools/migration/migration-manifest.mjs ../tokenworks-updates stable remind spec.json -
```

- 改状态：同一份 `spec.json`，把 `remind` 换成 `required` 或 `off` 重跑。
- 撤回：只能设为 `off` 重新发布。服务器同步只增不删，从仓库删除清单不会生效。客户端最长 30 分钟后解除，重启后立即解除。强制状态下停掉的微信和定时任务要重启应用才恢复。
- 有效期默认 30 天，最长 90 天。过期后客户端恢复为不提示，迁移期间要在到期前重签。
- 内测验收用 `development` 渠道：只有 `X.Y.Z-dev` 包读取，正式用户不受影响。

Windows 应用内下载校验 SHA-256，安装程序启动后旧版自动退出。Mac 和 Linux 打开下载页，由用户退出旧版后安装。

## 失败时的行为

| 情况 | 结果 |
| --- | --- |
| 启动时取不到清单、验签失败、内容不对、已过期 | 不提示，旧版照常使用 |
| 已确认提醒或强制后，暂时断网 | 保持原状态，下次检查再判断 |
| 下载中断 | 保留已下载部分，重试时续传 |
| 校验失败、大小不对 | 删除文件，提示重试或用浏览器下载 |
| 安装程序被拦截，或启动后立刻失败 | 旧版不退出，提示用浏览器下载 |
| 清单和签名短暂对不上（服务器同步中） | 已确认的状态不变，下次检查再判断 |

## 服务端：横幅与版本门禁（ai-bootstrap）

客户端里没有针对 108 及更早版本的强制升级，只能靠服务端。替换配置已用全部 22 个已发布版本的真实代码回放：都能接受，真实 Key 都被收回。

- **横幅**（`CLIENT_BANNERS_JSON`，见 runbook §2.7）：0.2.102 起能显示，目前按 client_id 下发，要加版本判断，否则 109 用户也会看到。
- **识别版本**：0.2.106 起请求头带 `TokenWorks/<版本>`，更早的没有。门禁只对词元工坊的 client_id 生效：低于 109 或没有版本号的按旧版处理。**201 也必须带这个请求头，否则会被当成旧版**，新底座已通过 `TOKENWORKS_USER_AGENT_PRODUCT` 设置。
- **不能返回 403**：老客户端会显示「只对在校师生开放」。普通错误码也不行，老客户端会继续用缓存配置直到过期。空模型列表会被所有老版本拒绝。
- **应返回 200 和一份替换配置**：一个提示用的模型加无效 Key，同时收回真实的固定 Key。

  ai-bootstrap 已实现（分支 `feat/client-upgrade-gate`），用 `CLIENT_UPGRADE_GATES_JSON` 配置。第 2 步用 `notice`，第 3 步改成 `block`：

  ```env
  CLIENT_UPGRADE_GATES_JSON={"<词元工坊 client_id>":{"minVersion":"0.2.109","mode":"block","text":"当前版本已停止服务，请重启完成更新，或点此下载最新版","linkUrl":"<固定下载入口>","modelLabel":"请升级词元工坊到 0.2.109"}}
  ```

  改完执行 `docker compose up -d ai-bootstrap`，客户端最长 30 分钟内生效。审计里 `result` 为 `upgrade_required` 的记录，就是还没升级的人。

  0.2.101 及更早没有横幅，只能看到这个模型名和发送失败的提示，要配合群通知。

## 核对老版本能否接上

2026-11-08 用 `tools/check-migration-takeover.mjs 0.2.109` 核对过（脚本是 109 发布前后的一次性检查，已于 2026-12-15 删除，需要时从 git 历史取回）：逐个已发布的标签读取打包时的更新配置，向线上更新源取清单并用该版本的公钥验签。发 109 后运行，全部通过才进入第 2 步。2026-11-08 发布前运行的结果：22 个标签都拿到 0.2.108，验签全部通过；Linux 包从 0.2.8 开始才有。

用户关闭了「启用软件更新」，或对某个版本点了「不安装」，这张表覆盖不到，由第 3 步的门禁接住。

## 201 要接上的内容

- 首次启动读 `tokenworks-migration/source.json`（Windows `%APPDATA%`，Mac `~/Library/Application Support`，Linux `~/.config` 或 `$XDG_CONFIG_HOME`），字段 `dataHome`、`programRoot`。
- 新底座首次启动后在后台自动导入旧会话，用户不用操作，完成后右下角提示（分支 `feat/201-import-old-data`）。走完后不再运行；中途关闭或检查失败时下次启动继续，最多三次，之后只能在设置页手动导入。磁盘空间不足时不导入，改为提示。
- 跳过 109 直接装 201 的用户没有这份记录，按旧版默认位置找：Windows 先查 `%LOCALAPPDATA%\tokenworks-electron\dsh`，再从卸载注册表读安装目录查 `data\tokenworks-electron\dsh`，Mac 和 Linux 查各自的默认数据目录。
- 导入只带会话和附件。0.2.202 起另外按旧版的安装清单重新安装用户自己装的插件（不兼容的不装并提示，设置不迁移）。0.2.203 起读旧版的工作区清单（`storages/workspace.json`）恢复归档状态，并给 0.2.201、0.2.202 已导入的数据补一次（`workbench-native/lib/legacy-archive.js`）；新导入同时带上置顶，旧清单里已不显示的顶层会话只导入、不挂回侧栏（子任务会话照旧）。对已导入数据的补做只处理归档。凭据和 profile 不迁移，学校登录、邮箱专用密码、微信绑定都要重来，要在 201 里告诉用户。
- 新底座不启用迁移检查：0.2.206 起 `tokenworks-bootstrap` 见到 `TOKENWORKS_USER_AGENT_PRODUCT` 就跳过，不再覆盖 109 记下的 `source.json`；2026-12-15 起 dev 里整个删除（0.3.3 起的安装包不带）。0.2.201–0.2.205 仍会检查，见「目标版本为什么固定为 0.2.201」。新底座的版本号写在 `desktop.lock.json` 的 `productVersion`（0.2.201），不读仓库根目录的 `VERSION`。
- 旧更新源冻结：原 `tools/update-source.mjs` 和 `ci/release.sh` 拒绝 0.2.200 及以上版本；两个脚本已于 2026-12-15 删除。201 用新底座自己的更新源 `https://id.ustc.edu.cn/tokenworks/desktop`（`edition/publisher/desktop-updates.json`，见 [CICD.md](../official-desktop/CICD.md)「正式版」），旧版读不到它。

## 什么时候整体下线（2026-12-15 记）

迁移期留下的机制各有前提，前提满足前都不要删。数据来源：ai-bootstrap 审计日志里的客户端版本（门禁拦下的记为 `upgrade_required`），以及下载站的日活统计（`dau.json`）。各项「基本消失」的具体阈值由负责人定，定了写在这里。

**负责人 2026-12-16 定的阈值**（按 ai-bootstrap 审计日志里 `event=bootstrap`、`client_id=tokenworks` 的记录，每天按账号去重，看最后一次的 `client_version`）：

- 109 相关三项——迁移清单停止签发、`workbench-native` 不再导入 109 数据、签名配置脱离旧核心的校验器（`sign-content.sh` 借用 `eduwork-core-0.2.109` 和 `core.lock.json`）：**旧底座（≤0.2.109）连续两周每天少于 30 人**；另以 **2027 年春季学期开学前**为兜底，到时无论人数都下线。
- id.ustc.edu.cn 与 tokenworks.ustc.edu.cn 双写更新源：**0.2.201–0.2.205 连续两周每天少于 50 人**后改为单写（步骤见 [UPDATES-SERVER.md](UPDATES-SERVER.md)「2026-11-30」）。

2026-12-16 的基线：旧底座每天约 200 人（12-02 为 386，两周减半，其中 0.2.109 占八成以上）；0.2.201–0.2.205 约 700 人（12-02 为 1542）；0.2.206 及以后约 2100 人。迁移清单随 0.3.2 续签，2027-01-14 到期，到期前人数未达阈值就照常续签。新底座里的 109 迁移通知（原 `tokenworks-bootstrap/lib/migration.js`、迁移页和 `tokenworks-models` 的迁移接口）在新底座上本来就不运行，已于 2026-12-15 删除；签清单用的判定规则搬到了 `tools/migration/migration-rules.mjs`。

| 机制 | 在哪里 | 为什么还要 | 什么时候可以删 |
| --- | --- | --- | --- |
| 迁移清单（`latest-migration.json`）的签发与续签 | `tools/migration/migration-manifest.mjs`、`ci/release-desktop.sh` 的草稿生成、`tools/release/verify-published-downloads.mjs` 的迁移部分 | 0.2.109 靠它提示完整安装新版 | 0.2.109 的活跃用户基本消失，并且最后一份已发布的清单过期（过期后客户端恢复不提示） |
| 109 数据导入与接管旧版程序 | `workbench-native` 的 migration-source、legacy-takeover、legacy-archive 及各类 migration | 109 用户可以跳过迁移清单直接装新版，首次启动要导入旧会话 | 负责人定下「最后一个能导入 109 数据的版本」之后的那一版 |
| 版本门禁和旧 bootstrap 地址 `/doc/claude/bootstrap` | ai-bootstrap 的 `CLIENT_UPGRADE_GATES_JSON`；nginx | 0.2.105 及更早用旧地址取配置，取不到会一直用缓存配置；门禁给它们返回替换配置 | 审计日志里 0.2.105 及更早的请求基本消失（见 DEPLOY-RUNBOOK §2.4） |

新底座更新源在 id.ustc.edu.cn 与 tokenworks.ustc.edu.cn 两边都写，下线条件见 [UPDATES-SERVER.md](UPDATES-SERVER.md)「2026-11-30」。

## 覆盖安装（负责人 2026-11-09 决定）

201 沿用旧身份覆盖安装，再自动导入旧会话，不和旧版并存。回退方式是重新安装 109，所以旧数据目录必须保持原样。

| 项目 | 旧版 | 201 |
| --- | --- | --- |
| 应用 ID | `cn.edu.ustc.tokenworks` | 相同（构建变量 `TOKENWORKS_IDENTITY=release`）；内部测试包仍用 `.dev` |
| 产品名 | 词元工坊 | 相同；内部测试包仍是「词元工坊（开发）」 |
| Windows 数据 | `%LOCALAPPDATA%\tokenworks-electron\dsh`，早期在 `<安装目录>\data` | `%APPDATA%\tokenworks-desktop-harness`（Electron 数据在 `tokenworks-desktop`） |
| Mac 数据 | `~/Library/Application Support/tokenworks-electron/dsh` | `~/Library/Application Support/tokenworks-desktop-harness` |
| Linux 数据 | `~/.local/share/tokenworks-electron/dsh` | `~/.config/tokenworks-desktop-harness` |

数据目录分开是必须的：新底座如果直接用旧的 `dsh` 目录，导入的来源和目标就是同一处，旧版也回不去了。

**Windows 要新做接管**，相同的应用 ID 不够：

- 旧版用自己的安装程序，登记在 `HKCU\...\Uninstall\cn.edu.ustc.tokenworks`。新底座用 electron-builder NSIS，登记项不同，不处理的话「已安装的应用」里会有两个词元工坊。
- 由 201 在启动后完成（`workbench-native/lib/legacy-takeover.js`），不在安装程序里做，也不调用旧卸载程序（它有交互弹窗）。要等自动导入走完或确认没有旧数据：没升过 109 的用户靠旧登记项找到 `<安装目录>\data`，登记删早了就找不到旧会话。
- 读旧登记项，核对旧安装目录的 `RELEASE-MANIFEST.json` 和 `resources/app/eduwork.desktop.json`（应用 ID 必须是 `cn.edu.ustc.tokenworks`）。只删清单里的程序文件，保留 `data`、`config`、`.env` 和用户自己的文件；删开始菜单和桌面上**指向旧目录**的快捷方式（新版自己的也可能叫「词元工坊.lnk」）；最后删旧登记项。旧版在运行或有文件删不掉时，保留登记项，下次启动再试；为此先写 `.tokenworks-takeover.json` 标记，发行清单最后删。
- 新版装在 electron-builder 的默认位置，不装进旧安装目录：它的卸载程序会 `RMDir /r $INSTDIR`，会带走早期的 `data` 和用户文件。新安装程序也拒绝装进非空目录。两边默认目录不同（旧版 `TokenWorks`，新版按产品名）。
- 固定到任务栏的旧快捷方式指向 `EduWork-Electron.exe`，覆盖后会失效，要在 201 的说明里告诉用户。

**Mac**：旧版在「应用程序」里的文件名是 `USTC TokenWorks.app`（应用内显示「词元工坊」）。正式版 DMG 里的应用沿用这个文件名（`tokenworks-identity.mjs` 的 `macBundleFile`），bundle id 也相同，拖入「应用程序」即替换；文件名不同的话两个应用会并存。**Linux**：AppImage 是用户自己放的文件，不存在覆盖。201 每次启动按应用 ID 写 `~/.local/share/applications/cn.edu.ustc.tokenworks.desktop` 和图标，与旧版同名，直接把旧入口改指向新的 AppImage（`apps/desktop/src/linux-desktop-entry.ts`）；新底座原本不写桌面入口。

**提示**：自动导入完成后的通知提醒账号登录、邮箱专用密码和微信绑定要重新设置；Windows 上再提醒任务栏里固定的旧图标已失效。

**验收**：接管只有正式身份的包才能测，内部测试包身份不同，测不到。要在装着 109、可以重装的机器上测；测完机器上的旧程序已被替换。
