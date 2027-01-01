# tokenworks-server

词元工坊的无头 Runtime：用户态、无显示器的词元工坊，用浏览器访问。源码来自 MIT 协议的 tokenworks 仓库（`main`），这里只保留构建与运行 Runtime 需要的部分。

## 安装

```sh
curl -fsSL https://raw.githubusercontent.com/Enthusjast/tokenworks-server/main/install.sh | bash
```

Linux x64，装最新正式版；`TOKENWORKS_VERSION` / `TOKENWORKS_CHANNEL` / `TOKENWORKS_PREFIX` 可以改版本、渠道与前缀。装完 `tokenworks start && tokenworks login`，更多说明见 `edition/runtime/README.md`。

## 目录

| 目录 | 内容 |
| --- | --- |
| `edition/runtime/` | `tokenworks` 命令、监督进程、覆盖层与安装脚本；使用与发行说明见 `edition/runtime/README.md` |
| `edition/plugins/` | 随包插件（粘贴登录、手机远控、会话树、下一句建议、外部模型接入等） |
| `edition/desktop/` | 上游补丁 `deepseek.patch`、补丁清单与媒体浏览器锁文件 |
| `edition/shared/` | 插件共用的文件 |
| `edition/publisher/` | 发行方配置（更新源地址与公钥） |
| `tools/` | 构建（`Build-Runtime.sh`、`build/`）、探针（`probes/`）、更新源（`release/`）、来源审计（`upstream/`）与单测（`test/`） |
| `.github/workflows/`、`.github/actions/` | CI、构建与发布流水线，以及两边共用的构建动作 |

## 外部模型与浏览器

Codex 和 Antigravity 默认不启用模型。请在「插件」中查看数据流向，按需安装服务器端 CLI、登录并单独授权模型。浏览器登录时从 WebUI 打开官方链接；如果回调指向 `localhost`，须将浏览器所在机器的对应端口通过 SSH 转发到服务器。也可选择终端登录，在运行服务的系统账号下执行页面给出的命令。

浏览器工具和视频渲染使用服务器上的浏览器，不使用访问 WebUI 的设备上的浏览器。未安装独立的 `browser` 组件时，先查找系统浏览器，找不到才在首次使用时下载并校验。离线使用请提前运行 `tokenworks component install browser`；视频渲染还需要 `tokenworks component install media`。安装后重启服务。

## 本地开发

源码模式使用 `desktop.lock.json` 锁定的 Node、pnpm 和 DSH 提交。在 Linux x64 上先切换到 `.nvmrc` 指定的 Node；若已有 `.local/toolchain`，入口可自动切换到其中的锁定版本。首次也可用 `bash tools/dev/toolchain.sh node tools/dev/web.mjs setup` 准备工具链和开发环境。

```sh
pnpm setup:web                 # 未用上述脚本准备时，首次安装依赖、构建官方产物和校园插件
pnpm dev:web --port 3081       # 启动源码 Host 和前端监听器；默认 127.0.0.1:3080
```

使用终端输出的带 token 链接访问，不要分享该链接。`dev:web` 首次也会自动准备环境，不需要先打安装包。它优先使用 `--upstream <目录>`、`TOKENWORKS_UPSTREAM`、上次准备记录、匹配锁定提交的 `.local/runtime-build.json` 或 `.local/dsh-p0`，否则在 `.local/dev-web` 下检出官方源码。请指定专用检出：首次会给干净检出应用校园补丁，执行锁文件安装并写入构建产物。不会重置已有修改。开发 Home 和校园包副本在 `.local/dev-web/`，不使用正式实例的数据。

- `pnpm dev:web --skip-build --no-open`：已有产物时启动。DSH 的 TypeScript、tsdown、Vite 监听器默认以 `--poll=500` 工作。插件代码保存后由 Host 推送热更新，Web 外壳改动可能需要刷新。不要单独运行 `vite serve`，页面需要 Host 注入启动数据。
- `pnpm dev:web --skip-build --no-serve` 和 `pnpm start:web --port 3081`：分两个终端运行监听和服务。改官方 Host 源码后只重启服务即可。校园插件中走共用 tsdown、esbuild 的客户端及对话卡片支持热重编；改校园宿主、清单、语言包或独立构建的插件后，停止两个进程，重新运行 `pnpm setup:web`。
- `pnpm dev:web --upstream-only`：只开发官方 Web，不准备校园包。`pnpm dsh web --no-open`、`pnpm dsh --profile web --dump-config` 直接运行官方源码 CLI，使用单独的开发 Home。
- `pnpm build:artifacts`：重建官方和校园产物；`pnpm build:web` 只运行官方 `apps/web` 的 Vite 构建。先停止监听器再构建。
- `pnpm typecheck`、`pnpm lint`、`pnpm vitest run packages/client/store`：在选定的 DSH 工作区运行官方检查和测试。`pnpm lint packages/client/store` 可只检查指定目录。

## 构建与测试

```sh
# 本仓单测（不需要构建）
node --test tools/test/*.test.mjs

# 脚本语法、来源登记与快照审计
bash tools/dev/check-syntax.sh && node tools/upstream/check-sources.mjs . && bash tools/dev/audit.sh

# 完整构建：组装、探针、单测、打包
bash tools/dev/toolchain.sh bash tools/Build-Runtime.sh <锁定的官方检出> <版本>
```

`Build-Runtime.sh` 要求宿主是 Linux x64；Node 与 pnpm 的版本钉在 `desktop.lock.json`，官方检出必须停在锁文件里的提交。安装与日常使用见 `edition/runtime/README.md`。

## CI 与发布

| 工作流 | 触发 | 做什么 |
| --- | --- | --- |
| `ci.yml` | 推送 `main`、合并请求、手动 | 四个单测文件、来源回执与审计、脚本语法；不构建，几分钟 |
| `build.yml` | 推送 `main`、合并请求、手动 | 完整构建一次安装包（构建、两条探针、单测、打包）；默认只上传校验与证据 |
| `release.yml` | 标签 `v<版本>`、手动 | 同一个作业里构建并发布到 GitHub Releases（安装包、`.sha256`、证据）；有签名密钥时更新 `tokenworks update` 的渠道指针 |

- 版本：标签是 `v<productVersion>`（正式版）或 `v<productVersion>-test.<日期>.<序号>`（测试包，走 `development` 渠道）。`tools/release/release-version.mjs` 在构建前核对它与 `desktop.lock.json` 一致。
- 密钥：仓库密钥 `RUNTIME_UPDATE_PRIVATE_KEY`（Ed25519 的 PKCS#8 PEM）与 `edition/publisher/runtime-updates.json` 的 `publicKey` 成对；缺一个时照常发布安装包，只是不更新渠道指针，`tokenworks update` 会提示更新源没有公钥。
- 仓库变量 `TOKENWORKS_HF_ENDPOINT` 可选：模型下载要走镜像时设它。
- 附件：安装包约 0.9 GB，超过 GitHub Actions 附件的免费额度（500 MB），所以发布不经过工作流附件。`build.yml` 默认只传校验与证据，要完整包就把仓库变量 `UPLOAD_PACKAGE_ARTIFACT` 设成 `true`；附件上传失败不算构建失败。

## 与上游的差别

- 只服务桌面端与站点的内容已移除：站点（`site/`）、文档（`docs/`）、桌面端构建与检查脚本、桌面端发布脚本、`.gitlab-ci.yml`、内容签名输入（`content/`）与更新源同步脚本（`deploy/`）。
- `AGENTS.md` 与 `CONTRIBUTING.md` 仍是上游的仓库约定，其中提到的 `docs/`、`ci/`、`tools/Check-Campus.ps1` 等路径已不存在。
- 实施计划 `plan.md` 只在本地，不入库。
