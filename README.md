<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="词元工坊 · USTC TokenWorks — 中国科学技术大学的桌面 AI 助手">
</p>

<div align="center">

[![版本 0.3.3](https://img.shields.io/badge/release-0.3.3-034ea1?style=flat-square)](https://git.ustc.edu.cn/wangfeng/tokenworks/-/releases/v0.3.3) [![DSH 0.3.0-rc.3](https://img.shields.io/badge/DSH-0.3.0--rc.3-4169e1?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness) [![平台](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20macOS%20arm64%20%7C%20Linux%20x64-9f2636?style=flat-square)](#选择你的电脑) [![License: MIT](https://img.shields.io/badge/license-MIT-3DA66B?style=flat-square)](#许可与致谢)

**简体中文** | [English](README_EN.md)

### 你的思考有多远，Token 就伴你走多远

统一身份认证一键登录，直接使用学校大模型公共服务平台的模型，**无需 API Key**。<br>写作、编程、文献、数据，在你自己的电脑上完成。

**[免费下载](#选择你的电脑)** · [发布页](https://id.ustc.edu.cn/tokenworks/) · [使用教程](https://id.ustc.edu.cn/tokenworks/guide/) · [更新说明](docs/releases/0.3.3.md) · [问题反馈](https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues/new) · 交流 QQ 群 1137321441

</div>

| 01 · 登录即用 | 02 · 学校模型 | 03 · 资料在本机 |
| --- | --- | --- |
| 中国科大统一身份认证。无需注册，无需申请或保管 API Key。 | 由网络信息中心大模型公共服务平台提供，按身份开放模型与额度。 | 文件保存在你选择的工作区，智能体按会话权限策略读写。 |

> [!NOTE]
> 最新正式版 **0.3.3**，支持 Windows、macOS 与 Linux。0.2.201 起基于 DeepSeek 官方桌面（运行时仍是候选版）；从 0.2.109 及更早版本升级需要完整安装一次，旧会话自动导入，见[常见问题](#常见问题)。

## 一个应用，把事情做完

不只是聊天。词元工坊能读写文件、运行代码、操作网页、整理资料，把一项任务从开始带到结束。

| | 功能 | 说明 |
| --- | --- | --- |
| 💬 | **对话与智能体** | 写作、翻译、编程。在工作区读写文件、运行脚本，每一步都遵守会话权限；支持智能体团队与后台任务 |
| 🧭 | **四个模式** | 标准、科研、教学、学习，在输入框上方随时切换 |
| 📄 | **Office 与 PDF** | 读取、生成和预览 Word、Excel、PowerPoint、PDF，导出后可用原生应用继续编辑 |
| 🧠 | **知识工作室** | 基于工作区资料生成报告、演示文稿、思维导图、测验与闪卡，保留引用来源 |
| ↩️ | **改错了，退回去** | 每条消息一个检查点。回退前能预览会还原、删除哪些文件，还原前先保留一份当前文件 |
| 🔁 | **出错了，自动重试** | 限流、超时、连接中断时自动重试。仍然失败的那一轮可以提交给学校排查：先看清内容，确认后才上传 |
| 📚 | **文献，一句话找到** | 检索 DBLP、arXiv，获取 BibTeX，尝试下载可访问的全文 |
| 🌐 | **替你搜索、操作网页** | 联网搜索；在内置浏览器中打开网页、点击、输入和截图 |
| ✉️ | **邮件助手** | 查信、读信、存附件，替你起草和发信；每封邮件发出前都请你确认 |
| 📱 | **微信里继续** | 扫码绑定桌面会话，在手机上派活、看结果，见[使用说明](docs/WECHAT.md) |
| 💭 | **/btw 旁问** | 任务运行中随时插一个问题，不打断主任务 |
| 🎙️ | **语音与视频** | 本地 Whisper 转写，音频、字幕与视频生成 |
| 🧩 | **技能与插件** | 内置技能、Mermaid 图表、`/grill-me` 澄清需求，还可在「插件」页安装其他插件 |
| 📊 | **用量一目了然** | 账户入口显示剩余用量、上限和重置时间 |
| ✍️ | **引用文本** | 选中回复里的一段话，针对它继续提问或让智能体修改 |
| 🎨 | **四种配色** | 科大蓝、眼镜湖青、樱花粉与原版，深浅色都适配 |
| 🔄 | **三个平台，应用内更新** | Windows、macOS 和 Linux 都在应用里检查、下载并重启安装，会话和设置保留 |
| 📐 | **CAD 图纸** | 查看、统计和转换 DXF/DWG，输入 `/` 手动调用 |
| 🐮 | **还有糯籽陪你** | 科大孺子牛「糯籽」待在桌面一角陪你干活，在「设置 → 桌面宠物」里打开 |

安装包已包含 Node.js、Python、浏览器、FFmpeg、Whisper 等组件，开箱即用，不需要另装开发环境。**这不代表全部功能离线可用**：模型生成、文献检索与网页访问需要联网。完整清单与启用边界见[包内功能说明](docs/FEATURES.md)。

## 0.3.3 新版亮点

0.2.201 起的用户在应用内更新即可（从 0.2.20x 升级时 Mac 请先停掉正在跑的长任务）。

- 底座升到 DeepSeek Harness 0.3.0-rc.3，会话和设置不用迁移；「聊天」模式只保留联网搜索和读网页，自动电脑操作仍默认关闭
- Mac 上「自动电脑操作」的辅助应用补上，开关不再弹回
- 配置档写坏时可以直接用安全模式启动；启动失败的上报会带出是哪个插件没起来
- 更新下载卡在 `stale-release`、任务中断后未完成清单丢失等问题修复
- 内置浏览器、随包 Python 和底座依赖的安全更新

[完整更新说明](docs/releases/0.3.3.md) · [全部版本](docs/releases/)

## 选择你的电脑

安装包已包含所需组件，无需另装环境，之后在应用内一键更新。

| 系统 | 要求 | 下载 |
| --- | --- | --- |
| **Windows** | Windows 10 / 11（x64），由中国科学技术大学签名 | [下载安装程序](https://id.ustc.edu.cn/tokenworks/download/TokenWorks-windows-x64-setup.exe) |
| **macOS** | macOS 15 及以上，Apple 芯片，已经 Apple 公证 | [下载 DMG](https://id.ustc.edu.cn/tokenworks/download/TokenWorks-macos-arm64.dmg) |
| **Linux** | x64 单文件 AppImage，已在 Ubuntu 22.04 / 24.04 测试 | [下载 AppImage](https://id.ustc.edu.cn/tokenworks/download/TokenWorks-linux-x64.AppImage) |

以上地址始终指向最新正式版；各版本的安装包在 [GitLab 发布页](https://git.ustc.edu.cn/wangfeng/tokenworks/-/releases/v0.3.3)。

## 三步开始

1. **下载并安装。** macOS 把「USTC TokenWorks」拖进「应用程序」；Linux 赋予执行权限后直接运行：`chmod +x TokenWorks-*.AppImage`。
2. **首次启动。** 应用从学校服务器下载并验证签名配置，随后显示登录页。
3. **登录。** 点击「登录中国科大统一身份认证」，在浏览器中完成登录后回到应用，在输入框右下角选择模型即可开始。

> [!TIP]
> 学校模型网关只对校园网 IP 段开放。在校外请先连接 [iWAN 校园网隧道](https://mail.ustc.edu.cn/notice/iwan/)，应用左下角会显示当前网络状态。

## 常见问题

<details>
<summary><b>从 0.2.109 或更早版本升级，要注意什么？</b></summary>

0.2.201 换了底座，需要完整安装一次：更早的版本先在应用里更新到 0.2.109，再按提示安装新版。Windows 安装时保持默认位置或选一个空文件夹，不要选旧版的安装文件夹，旧程序会在导入完成后自动清理。旧会话在首次登录后自动导入，旧数据原样保留；账号登录、邮箱专用密码和微信绑定需要重新设置。详见 [0.2.201 更新说明](docs/releases/0.2.201.md)。

</details>

<details>
<summary><b>Windows 下载或安装被拦截怎么办？</b></summary>

- Edge 提示「通常不会下载此文件」：在下载栏点「…」→「保留」→「仍然保留」。
- 出现蓝色 SmartScreen 窗口：点「更多信息」→「仍要运行」，确认发布者为「中国科学技术大学」。之后系统可能扫描几分钟，期间桌面暂时无响应，等待即可。
- 360、火绒、卡巴斯基等安全软件拦截：先在安装包「属性 → 数字签名」中确认签名者为中国科学技术大学，再把安装目录和数据目录 `%APPDATA%\tokenworks-desktop-harness` 加入信任区或排除项，恢复被拦截的项目后重试。
- 个别电脑上 360 的防护驱动会导致启动时蓝屏：先把 360 更新到最新版并加入上面的信任区；仍蓝屏时，使用词元工坊期间请退出 360。

</details>

<details>
<summary><b>Windows 上一打开就闪退怎么办？</b></summary>

窗口没出现或一闪就关，事件查看器里是「词元工坊.exe」异常代码 `0x80000003`：安装文件夹缺少 Windows 沙箱需要的读取权限，部分电脑（包括全新的 Windows 11）会这样。0.2.205 起安装程序会自动补上；更早的版本在「命令提示符」里运行下面一行，再重新打开：

```bat
icacls "%LOCALAPPDATA%\Programs\tokenworks-desktop" /grant "*S-1-15-2-1:(OI)(CI)(RX)" "*S-1-15-2-2:(OI)(CI)(RX)" /T
```

</details>

<details>
<summary><b>界面变成了 DeepSeek 原版、没有学校登录怎么办？</b></summary>

电脑上另装过 DeepSeek Harness、设置了环境变量 `DSH_HOME` 时，0.2.204 及更早的版本会打开那一套数据。0.2.205 起不再读取它。更早的版本：在「系统 → 高级系统设置 → 环境变量」里删掉用户变量 `DSH_HOME`（以及 `DSH_DESKTOP_USER_DATA_DIR`，如果有），再重新打开。

</details>

<details>
<summary><b>窗口黑屏或空白怎么办？</b></summary>

标题栏正常、页面全黑或全白，重开仍一样，多与显卡驱动有关。Windows 上右键桌面快捷方式 →「属性」，在「目标」末尾加一个空格和 `--disable-gpu`，再从该快捷方式启动。仍有问题请在「设置 → 关于」导出诊断包，附在[问题反馈](https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues/new)里。

</details>

<details>
<summary><b>Linux 有什么要求？</b></summary>

需要已解锁的 gnome-keyring 等密钥环保存登录凭据。已在 Ubuntu 22.04 / 24.04（GNOME、MATE）测试，其他发行版与桌面欢迎反馈。虚拟机、WSL 和无显卡环境默认关闭硬件加速。

</details>

<details>
<summary><b>数据会上传吗？</b></summary>

资料保存在你选择的本机工作区。模型生成、文献检索与网页访问需要联网；完成任务时，相关文件内容可能会发送给所选模型。

对话记录、本地记忆和设置保存在本机，不按登录账号分开。多人共用一台电脑时，请各自使用独立的系统账户；换成另一个统一身份认证账号登录时，词元工坊会提示，并自动解除原账号的微信绑定、清除邮箱授权码。

出错时自动上报错误类型、原因码、版本和系统信息，并附一个随机生成的安装编号；登录后上报与你的账号关联（服务端只保存账号的哈希，不保存学工号）。不含对话、文件和路径，可在「设置 → 通用设置」关闭。

「提交给学校排查」会带上出问题那次模型请求的完整内容：这个会话到那一步的全部对话和工具调用、系统提示词、记忆和工具定义（最多约 1 MB），工具读过的文件内容和文件路径也在其中。必须你先查看并确认才上传。

用到这些功能时，内容会经过学校以外的服务：微信接入经腾讯的服务器收发消息和文件；网页搜索把搜索词发给必应或百度；文献检索访问 arXiv、DBLP 和 doi.org。本地记忆默认开启，保存在本机，被引用的记忆会随对话发给模型；在对话里输入 `/memories off` 可以关闭。

</details>

<details>
<summary><b>一直收不到新版本怎么办？</b></summary>

在「设置 → 关于」点「检查更新」。仍停在旧版本的话，直接下载上面的安装包安装即可，会话会保留。Windows 上如果提示「请选择空文件夹」，说明选到了旧版的安装文件夹，改回默认位置或另选一个空文件夹。

</details>

---

以下内容面向开发与维护者。想参与开发的同学先读[协作开发指南](CONTRIBUTING.md)。

## 工作方式

词元工坊直接基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 官方桌面构建：锁定一个官方提交（`desktop.lock.json`），加上本校补丁（`edition/desktop/deepseek.patch`）和本仓库里的学校品牌、登录、模型与插件。0.2.109 及更早版本是 [EduWork](https://github.com/ecnu/EduWork) 的机构发行版，部分随包组件仍来自它，来源登记在 `tools/upstream/SOURCES.json`。

```mermaid
flowchart TD
    DSH["DeepSeek Harness 官方桌面<br/>桌面外壳、智能体运行时与插件体系"] --> TW["词元工坊<br/>本校补丁、科大品牌、学校登录、模型与插件"]
    TW --> NIC["网络信息中心<br/>统一身份认证 · 大模型公共服务平台"]
```

首次启动到开始对话的过程：

```mermaid
sequenceDiagram
    participant App as 词元工坊
    participant Config as 学校配置服务
    participant IdP as 统一身份认证
    participant GW as 大模型网关
    App->>Config: 下载签名配置（登录参数、客户端 ID）并验签
    App->>IdP: OIDC 登录（PKCE），在系统浏览器完成
    App->>Config: 带令牌请求 bootstrap，取得网关地址与模型列表
    App->>GW: 调用学校模型
```

安装包不含学校登录参数，修改登录配置只需重新签名发布配置，无需重新发安装包。

## 上游版本

| 组件 | 版本 | 锁定位置 |
| --- | --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）官方桌面 | 0.3.0-rc.3（提交 `181d6850`）+ 本校补丁 `edition/desktop/deepseek.patch` | `desktop.lock.json` |
| Electron | 44.11.5 | 补丁中的 `pnpm-lock.yaml`、`pnpm-workspace.yaml`；各平台安装包的 SHA-256 在 `desktop.lock.json` |
| Node.js（随包运行时） | 24.24.0 | `desktop.lock.json`、补丁中的 `scripts/primary-runtime/lock.json` |
| Python（随包运行时） | 3.12.16（python-build-standalone 20261201） | 补丁中的 `scripts/primary-runtime/lock.json` |
| Chrome for Testing（内置浏览器） | 159.0.8154.107 | `edition/desktop/media-browser.lock.json` |

以 `desktop.lock.json` 为准；已发布包的内容以发布回执和实机验收核对。升级上游时同步更新本表。0.2.109 及更早版本基于 EduWork 核心，见各版发布说明。

当前表格描述 0.3.3 发布基线。三平台固定安装入口已上线，始终指向最新正式版，见 [部署手册 §7.4](docs/DEPLOY-RUNBOOK.md#74-固定安装包下载入口)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | 文档总入口 |
| [docs/FEATURES.md](docs/FEATURES.md) | 包内功能、技能与使用条件 |
| [docs/BACKLOG.md](docs/BACKLOG.md) | 当前问题、待办与待验收事项 |
| [docs/releases/](docs/releases/) | 各版本发布说明 |
| [docs/official-desktop/CICD.md](docs/official-desktop/CICD.md) · [docs/DEPLOY-RUNBOOK.md](docs/DEPLOY-RUNBOOK.md) | 构建、签名、发布与服务端部署 |
| [docs/THIRD_PARTY_PLUGINS.md](docs/THIRD_PARTY_PLUGINS.md) | 引入社区插件的审核与锁定流程 |
| [edition/desktop/README.md](edition/desktop/README.md) · [tokenworks-bootstrap](edition/plugins/tokenworks-bootstrap/README.md) | 随包配置、签名配置与 bootstrap 插件 |
| [AGENTS.md](AGENTS.md) | 参与开发：仓库布局、改动与发版流程、安全规则 |

0.2.201 起正式版基于 DeepSeek 官方桌面，构建、签名和发布说明见 [docs/official-desktop/](docs/official-desktop/CICD.md)，从旧版迁移见 [docs/ops/MIGRATION-201.md](docs/ops/MIGRATION-201.md)。`docs/CICD.md` 描述的是 0.2.109 及更早版本的旧流程。

## 许可与致谢

本仓代码采用 MIT 许可证；上游组件保留各自许可证。感谢 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 社区与 [EduWork](https://github.com/ecnu/EduWork)（华东师范大学）。

- **桌面宠物糯籽**（`edition/pet-skins/nuozi/`）**不适用 MIT**：Nuozi Pet © [@JP-Shi](https://github.com/JP-Shi)（JP-Alan，中国科学技术大学微电子学院）。素材为 CC BY-NC-ND 4.0；作者在 [LICENSE](edition/pet-skins/nuozi/LICENSE) 中特别许可词元工坊将其作为内置形象随附分发，该许可不适用于其他任何一方。来源与审核记录见 [docs/NUOZI-PET.md](docs/NUOZI-PET.md)。
- **Mermaid 渲染**（`edition/plugins/dsh-mermaid/`）：社区插件 [dsh-mermaid](https://github.com/AKS1st/dsh-mermaid)（MIT，© dsh-mermaid contributors），构建时随附 [mermaid](https://github.com/mermaid-js/mermaid) 12.4.1（MIT）。见 [docs/MERMAID.md](docs/MERMAID.md)。
- **`/btw` 旁问**：社区插件 [@michengai/dsh-btw](https://github.com/MichengAI/dsh-btw)（Apache-2.0）。
- **剩余用量**（`edition/plugins/tokenworks-usage/`）：基于独立插件 `@unchen/dsh-tokenworks-usage`（MIT，© unchen）改造，随发行版维护。
