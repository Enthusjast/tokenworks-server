# 学校桌面配置

[English](README_EN.md)

安装包只带产品身份、配置源地址和验签公钥。首次启动下载签名配置，再显示学校登录。真实 OIDC Client ID 由签名配置提供，不写入源码或安装包。

校园版启动只读取界面语言，不读取或订阅 DeepSeek 账号。学校登录由校园插件处理；关闭官方账号和上报插件后仍能启动。

Linux 虚拟机、WSL 和没有 GPU 渲染设备的环境（容器等）启动时关掉硬件加速，避免 GPU 进程反复起不来（`launch-failed/1002`），设 `TOKENWORKS_GPU=1` 可保留；判断见补丁中的 `campus-gpu.ts`。Linux 构建在生成运行时清单前隔离 sharp/libvips 的 GLib 符号，解决 Electron 下图像处理崩溃。处理脚本和原生运行验收见[构建与验收](../../docs/official-desktop/CICD.md)。

Linux 上外观设为「跟随系统」时，按桌面设置门户的 `org.freedesktop.appearance color-scheme`（经 `gdbus` 或 `dbus-send` 读取）把 Electron 的 `nativeTheme.themeSource` 设成 `dark` 或 `light`，每次 `nativeTheme` 的 `updated` 事件后重读。原因是 Electron 44（Chromium 152）在 GTK 主题名、prefer-dark、光标闪烁或叠加滚动条设置变化时，会按 GTK 主题窗口底色重算深浅，覆盖门户给的值：GTK 主题是浅色而桌面是深色时，应用会在使用中途变浅，直到重启。读不到门户或门户值为“无偏好”时仍交给 Chromium。见补丁中的 `campus-linux-theme.ts`。

| 文件 | 用途 |
| --- | --- |
| `deepseek.patch` | 对 `desktop.lock.json` 锁定源码的本地修改 |
| `distribution-policy.json` | 用户偏好之后生效的上报、DeepSeek 账户与搜索禁用策略 |
| `media-browser.lock.json` | 随包 Chromium 来源与完整性 |
| `cua-rebrand.json` | 自动电脑操作原生助手的学校名称与官方原值对照（显示名、bundle id、中英文本地化、版本信息与安装包内的应用文件名），由 `tools/build/cua-rebrand.mjs` 应用 |
| `../publisher/` | 学校配置引导地址与公钥 |
| `../../content/` | 签名前的配置模板，客户端 ID 为占位符 |

构建由 `tools/build/build-campus.mjs` 选择所需文件。目录中的旧正式版桌面及软件更新配置不进入当前开发包。当前开发包没有正式软件更新源。

学校配置签名与服务端发布仍由负责人按[运维手册](../../docs/DEPLOY-RUNBOOK.md)操作；本轮不改服务器协议。运行与验收见[构建与验收](../../docs/official-desktop/CICD.md)。
