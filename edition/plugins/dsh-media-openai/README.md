# 通用媒体适配器

[English](README_EN.md)

将配置中的 OpenAI 兼容图像和 TTS 服务注册到 `@eduwork/dsh-artifact-services`。不另设工具、技能或 Studio 预览。模型、音色、尺寸和服务地址来自用户或发行配置，不包含学校默认值。

本目录从学校核心 `1d375d8` 提取，随词元工坊安装包内置，不单独发布 npm 包；来源哈希见仓库 `tools/upstream/SOURCES.json`。配置校验保留在 `lib/config.js`，图像与语音共用现有成果服务。学校生图模型由 bootstrap 动态注册，每次请求才从当前内存配置取网关 Key，注销时撤下提供方。

图像与语音生成必须经过共享 Tool 的权限入口；Studio 直接请求会转入相同 Tool，保留取消信号和父调用上下文。企业模式通过共享 Host 校验发现的 API 地址并使用登录 Token 授权，复用刷新与注销隔离；不读取旧模型 Key。结果下载不附带登录 Token。输出保存在工作区 `.eduwork/generated/`；后处理失败仍保留原图。

服务支持标准 multipart `POST /images/edits` 时，显式配置 `images.edit:true`；`images.editMaxImages` 为 1–16，默认 1。共享 `image_edit` 接收真实工作区 PNG/JPEG/WebP 与可选的同尺寸 PNG 遮罩，沿用个人 Key 或 OIDC 授权，另存新图并保留原图，与生成共用工作区写入权限。

运行时提供方：其他 Host 插件可通过服务 `mediaImageProviders.register({ id, title, baseURL, model, nativeSizes?, responseFormat?, count?, resolveApiKey, available? })` 注册生图服务，返回值用于撤下。发行版须在 `capabilities` 中声明 `runtimeImages: true`，否则没有配置文件中的生图服务时共享生图工具不会安装。适用于随登录配置出现或消失的服务；每次请求调用 `resolveApiKey` 取 Key，配置里不存 Key。未声明 `nativeSizes` 时请求不带 `size`，由服务用默认尺寸，只有显式要求的尺寸才在本地裁剪或补边。生成、权限、保存与错误处理与配置文件中的提供方相同；HTTP 401/403、429、5xx 的报错附带下一步提示。
