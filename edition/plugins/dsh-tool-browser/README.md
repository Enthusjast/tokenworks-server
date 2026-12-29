# 浏览器与联网搜索

[English](README_EN.md)

随词元工坊内置，复用官方 web_search 的提示词、结果与引用界面。没有 DeepSeek 搜索凭据时使用 Bing/Baidu 浏览器搜索；显式配置后使用官方 DeepSeek Provider，认证或网络错误正常报告，不偷偷改用其他提供方。学校网关 Key 不会自动转发给 DeepSeek 搜索。

browser 提供导航、快照、点击、填写、等待、返回、截图和标签页操作。每个会话有独立页面与持久登录目录，默认位于当前隔离应用数据目录的 browser-profile/sessions；30 天没有启动过的登录目录在应用启动时删除（会话删除没有通知，只能按时间清）。停止执行中的调用会关闭对应浏览器；后续操作须先重新查看页面。右侧栏浏览器与此工具不共享页面或登录态。

完整 Chromium 与媒体渲染共用，版本及下载摘要由 edition/desktop/media-browser.lock.json 锁定，不要求另装 Chrome/Edge。可见窗口和敏感操作沿用官方权限流程；导航前检查私网地址及 DNS 解析，未授权不执行；用户确认过的内网地址在本会话内不再询问。浏览器发出的每个请求还会再判断一次：跳转、脚本或链接把页面带到本机或内网、而该地址没有确认过时，请求被中止，页面内容不交给模型，结果里说明被拦下的地址。HTTP 30x 的中间跳转 Playwright 不交给拦截器，这种情况由页面离开该地址、内容不返回来兜底，请求本身已经发出。判断按本机解析结果：解析失败、超时或落在代理的 198.18.0.0/15 假地址时放行，以免经代理上网时正常网页打不开；完全访问模式下不限制。Chromium 以沙箱启动（Playwright 默认不开）；Linux 上沙箱不可用时（限制了非特权用户命名空间、AppImage 没有 setuid 辅助程序）退回无沙箱并记一条警告，Windows 和 macOS 不退回。网页内容是不可信资料，不提供任意 JavaScript 执行工具。

保留管理员原有 EDUWORK_BROWSER_EXECUTABLE、CHATECNU_WORK_BROWSER_EXECUTABLE、DSH_MEDIA_BROWSER 与 CHATECNU_WORK_BROWSER_PROFILE 覆盖配置。默认安装无需配置这些变量。

开发检查：node --test edition/plugins/dsh-tool-browser/test/*.test.*（设置 EDUWORK_TEST_RUNTIME 为本仓绝对路径以运行官方服务集成检查）；node tools/probes/probe-browser-runtime.mjs <campus目录> 使用真实 Chromium、官方工具执行器和本机合成页面验证权限、交互、取消与目录隔离。真实应用及安装状态见[构建与验收](../../../docs/CICD.md)，来源见 [NOTICE.md](NOTICE.md)。

## 读过外部内容后的外发确认

来信、网页、搜索结果和论文里可能夹带指令。会话读过外部内容或收到子智能体的结果后，普通模式下浏览器导航、网页抓取和按网址读取文献全文都会先询问。已读内容中原样出现的链接、用户在本会话确认过的主机除外。

自动审查模式下，普通网页操作由官方审查器逐次判断。审查通过后直接执行，审查拒绝时遵循当前审批策略。浏览器导航到未确认的内网地址仍要用户确认，后台请求仍受私网限制。自动审批不会把主机标记为用户已确认。完全访问模式不询问。

会话恢复时根据历史事件判断是否读过外部内容。已见链接和用户确认的主机仅在当前智能体的内存中保留。终端命令（如 `curl`）由沙箱和命令审批管理。
