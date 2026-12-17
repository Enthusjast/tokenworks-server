# 随包插件的上游与维护方式

`edition/plugins/` 下的 36 个插件都随 0.2.207 打包，也都在用。按来源和维护方式分四类，每类的升级办法不同。文件级的来源、哈希和本地改动以 `tools/upstream/SOURCES.json` 为准；本文只记每个插件**跟不跟上游、怎么跟**。随包插件清单（`edition/distribution.json` 的 `plugins`）每行的 `upstream` 记同一个分类（`npm`、`cherry-pick`、`fork`、`first-party` 依次对应下面四类），`tools/test/plugin-registry.test.mjs` 核对三处一致。

负责人 2026-12-12 确定。依据是 DSH 0.3 迁移时的核查：EduWork 的插件来自 ECNU/EduWork 的 11-03 快照（`1d375d88`）；对比本仓的改动量，再看上游此后的提交：

- 上游 main 仍锁在 DSH 0.2.x，没有 0.3 适配；
- 适配 0.3 时，除 `/btw`、归档、回退外，全部由本仓自己改。

## 一、整包跟上游（npm 原包锁定）

按 [THIRD_PARTY_PLUGINS.md](../THIRD_PARTY_PLUGINS.md) 的流程升级：

1. 下载新版 tarball，做安全审计；
2. 更新 `LOCK.json`、`NOTICE.md` 和 `SOURCES.json` 的哈希；
3. 重做 `tools/` 下的哈希补丁。

升级底座时，先查这几个上游有没有适配新底座的版本。

| 插件 | 上游 | 本仓改动 |
| --- | --- | --- |
| `dsh-btw`（`/btw` 旁问） | [MichengAI/dsh-btw](https://github.com/MichengAI/dsh-btw)，npm `@michengai/dsh-btw` | 构建期补丁：锁住旁问工具和 `send_message`；生命周期清理 |
| `dsh-archive-manager`（归档管理） | [MichengAI/dsh-archive-manager](https://github.com/MichengAI/dsh-archive-manager)，npm `@michengai/dsh-archive-manager` | 构建期补丁：生命周期、设置页链接和页首、本地安全；`updater: false` |
| `dsh-rewind`（对话回退） | [SiriLee/dsh-rewind](https://github.com/SiriLee/dsh-rewind)，npm `dsh-rewind-plugin` | 构建期补丁：先恢复文件、失败不写会话标记 |
| `dsh-memory`（本地记忆） | ECNU/EduWork，npm `@eduwork/dsh-memory` | 只改 `package.json` 的兼容范围；存储组合见 `edition/desktop/memory.patch.yml` |
| `dsh-mermaid`（Mermaid 图） | [AKS1st/dsh-mermaid](https://github.com/AKS1st/dsh-mermaid)，按提交取用 | 路由的 URIError 处理和 `auth: anonymous` |

## 二、挑着搬（本仓维护的副本，继续跟 EduWork 或原作者）

这些插件上游仍在加功能、修问题，本仓已经落后几个版本。上游锁在 DSH 0.2.x，不能整包替换成上游新版。做法是：

1. 定期看上游对应目录的提交；
2. 有用的修复和功能按提交移植过来，移植时在 `SOURCES.json` 更新 `localChange`；
3. 上游适配 DSH 0.3 后，再评估能否收敛到上游版本。

上游提交可以这样查：

```bash
gh api "repos/ecnu/EduWork/commits?path=packages/dsh-oidc&since=<日期>" --jq '.[].commit.message|split("\n")[0]'
```

| 插件 | 做什么 | 上游目录 | 上游最新（12-13） | 已搬到 / 下次从哪看 |
| --- | --- | --- | --- | --- |
| `dsh-oidc` | 统一身份认证登录，用登录凭据调用学校模型 | `packages/dsh-oidc` | 0.3.5 | 12-13 搬了已验证身份属性（`d507b4be`，含 `#248` 的 accountIdentity，不含任意地址的 serviceURL 读取）。不搬：头像区账户插槽、HTTP 测试发行者、校历课表（ECNU 的） |
| `dsh-desktop-pet` | 桌面宠物与桌面通知 | `packages/dsh-desktop-pet` | 0.1.7 | 12-13 搬了通知气泡、动作预览修复、形象选择器（`2199e156`、`782020d2`、`0847b990`）。ECNU 吉祥物形象（CC BY-SA）不引入；糯籽见下文 |
| `dsh-mail` | 学校邮箱收发信（发信要审批） | `packages/dsh-mail` | 0.2.5 | 12-13 搬了新邮件提醒（`95742c64`），学校版设置页有开关 |
| `dsh-literature` | DBLP、arXiv 文献检索与全文提取 | `packages/dsh-literature`（原始上游 [SihanLv/dsh-literature](https://github.com/SihanLv/dsh-literature)） | 0.1.7 | 12-13 搬了 arXiv 单文件 TeX 与空来源修复（`ae52521e`） |
| `dsh-knowledge-studio` | 知识工作室；Office、预览、图片、语音服务也在这个包里 | `packages/dsh-knowledge-studio` | 0.6.5 | 11-05 之后只有兼容和许可证小修，没有可搬的。上游安静时可以按第三类处理 |
| `dsh-wechat` | 微信桥接：发消息、看回复、答提问、做审批 | [pan17/dsh-wechat](https://github.com/pan17/dsh-wechat)（不在 EduWork） | 0.17.2（12-14，`c07a4bb`） | 12-14 合并到 0.17.2：卡片不再自动撤回、DSH 0.3 兼容。不搬 0.17.1 的「接口前缀」设置（NAS 子路径部署才用得上）。下次从 2026-12-14 起看 pan17 的 release，见 [WECHAT.md](../WECHAT.md) |

oidc 是登录链路，上游的安全修复必须看；功能类改动按需移植。上表 EduWork 的插件下次从 2026-12-13 起看上游提交。

**微信 12-14 从第三类移回本类**（负责人决定）。原先归入分叉，理由之一是 pan17 上游停在 DSH 0.2；上游 0.17.2（2026-12-14）已经支持 DSH 0.3，新功能（如卡片不再自动撤回）本校也要，所以改为按 release 挑着搬。本仓改动仍然很多（独立包名、`/wechat` 命令、存储与令牌、校园网重试、设置页改用官方控件与语言服务），不能整包替换。

**糯籽形象**（`edition/pet-skins/nuozi`）不是插件，但也有上游：[JP-Shi/nuozi-pet-ustc](https://github.com/JP-Shi/nuozi-pet-ustc)。我们只随附作者的图集、README 和 LICENSE（原样），`skin.json` 按作者的帧表自己写；作者的插件代码（独立桌面窗口、报错反应、彩蛋）不带，报错反应按 2026-10-05 的约定不用。12-13 跟到 v1.1.1（`c03e12ae`），12-14 跟到 v1.2.0（`7b876cc2`，重画的朝左小跑和更高的跳跃），详见 [NUOZI-PET.md](../NUOZI-PET.md)。

## 三、本仓维护的分叉（不再跟上游）

这些插件来自 EduWork 快照。本仓改动过半，或者上游此后几乎没动、和本校用途已经分开，所以按本仓自研代码维护：

- 不再按上游版本同步，也不再逐文件比对上游哈希；
- 保留原许可证和署名；
- 上游出安全修复时仍要移植（每次升级底座时顺带看一眼上游即可）。

| 插件 | 做什么 | 来源 | 不再跟的原因（12-12 核查） |
| --- | --- | --- | --- |
| `tokenworks-desktop` | 校园配置签名校验、内置学校技能、设置导航图标 | EduWork 快照 | 10 个文件改了 9 个，另新增 42 个 |
| `workbench-native` | 首次启动导入 0.2.109 及更早的数据 | EduWork `dsh-plugins/workbench-native` | 本仓只用它导入旧数据；上游同期改的是 EduWork 自己的安装版和便携版迁移 |
| `dsh-activity-insights` | 本机用量统计，不上传 | EduWork `dsh-plugins/activity-insights-native` | 改动过半，上游没再动 |
| `dsh-skill-manager`、`dsh-skill-control`、`dsh-skill-settings` | 个人技能管理、技能启停的过滤与设置 | EduWork `dsh-plugins/skill-*-native` | 上游没再动 |
| `dsh-request-concurrency` | 限制发给学校模型的并发请求数 | EduWork `dsh-plugins/request-concurrency` | 上游没再动 |
| `dsh-media-openai` | 接入 OpenAI 兼容的出图、语音服务 | EduWork `dsh-plugins/media-openai` | 改动过半，上游只有 11-05 一次适配 |
| `dsh-tool-browser` | 联网搜索和托管浏览器 | EduWork `dsh-plugins/tool-browser` | 同上，另有本校的浏览器托管 |
| `dsh-tool-artifact-publish` | 生成的文件进入会话的交付卡片 | EduWork `dsh-plugins/tool-artifact-publish` | 同上 |
| `dsh-client-ui-component-inventory`、`dsh-component-inventory` | 「设置 → 关于」页及其数据 | EduWork `dsh-plugins/*component-inventory*` | 上游只调整了 EduWork 自己的关于页 |
| `dsh-annotation` | 只让旧会话里已发出的批注按引用卡片显示 | EduWork `packages/dsh-annotation` | 新建批注已移除。去掉插件后，旧会话会显示批注的协议文本，所以暂时保留 |

## 四、本校自研

本仓从头写的插件，列在 `SOURCES.json` 的 `firstPartyPlugins`。没有上游，按本仓代码维护。

包括：`tokenworks-bootstrap`、`tokenworks-models`、`tokenworks-usage`、`tokenworks-failure-report`、`tokenworks-skins`、`tokenworks-hero-scenes`、`tokenworks-guide`、`tokenworks-mail-guard`（0.3.3 起含原 `tokenworks-mail-defaults`）、`tokenworks-tool-search`、`tokenworks-remote`、`dsh-export-pdf`。

## 发版前检查

每次发版前（[AGENTS.md](../../AGENTS.md)「版本与发版」第 1 步）按类过一遍：

1. **第一类：整包跟上游。** 用 `npm view <包> versions time --json` 看有没有新稳定版。
   - 稳定版不等两周，审计没问题就升；
   - 预发布版报给负责人。
2. **第二类：挑着搬。** 从本文表格的「上游值得看的」之后，或上次检查的日期起，列出各插件上游的新提交：

   ```bash
   gh api "repos/ecnu/EduWork/commits?path=packages/dsh-oidc&since=<上次检查日期>" --jq '.[]|(.commit.author.date[0:10])+" "+(.commit.message|split("\n")[0])'
   ```

   - 对每条提交判断：修复还是功能；本校用不用得上；在当前底座上要怎么改。
   - 列成清单交负责人挑。oidc 的安全修复不用等挑，直接搬。
   - 微信看 [pan17/dsh-wechat](https://github.com/pan17/dsh-wechat) 的 release 和提交。
3. **第三类：本仓分叉。** 用同样的命令扫一眼上游，只找安全修复。
   - 糯籽看 [JP-Shi/nuozi-pet-ustc](https://github.com/JP-Shi/nuozi-pet-ustc) 的提交：图集变了就换图并按新帧表改 `skin.json`，改动作者的素材前先问作者。
4. **记录结果**：写进 [BACKLOG.md](../BACKLOG.md)「供应链」，包括检查日期、搬了什么、留到下一版的是什么、没搬的理由，并更新本文表格里的版本和「上游值得看的」一列。下次检查从这个日期接着看。

## 调整分类

插件在类别之间移动由负责人决定，改完更新本文的表格，以及随包插件清单里该插件的 `upstream`（第四类还要改 `SOURCES.json` 的 `firstPartyPlugins`）。常见情况：

- 上游重新活跃、出了新底座的适配：从第三类移回第二类；
- 上游长期不动：从第二类移到第三类；
- 上游发布了能整包替换的版本：移到第一类。

还没有使用数据。哪些插件可以下线，要等有了使用统计的办法（例如服务端按功能统计的模型调用量，或者用户调查）再评估。
