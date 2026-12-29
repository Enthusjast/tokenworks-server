# tokenworks-guide

[English](README_EN.md)

随包使用教程与新手引导。

随包的词元工坊使用教程，离线可读。点击左下角账户入口选择 **使用教程**，或在窗口顶部「应用」菜单（macOS 为应用菜单）选择 **使用教程**，教程在应用内的面板中打开；按 Esc、点关闭按钮或点面板外侧关闭。

## 组成

| 位置 | 内容 |
| --- | --- |
| `guide/index.html` | 教程正文：系统字体、无脚本、不加载网络资源；外部链接在系统浏览器打开 |
| `guide/images/` | 截图（WebP），目前有手机版的两张（演示数据）；桌面端旧截图在 0.2.201 换底座后已撤下。新增截图放这里，在正文中以 `images/…` 相对路径引用 |
| `lib/serve.js` | 只读提供 `guide/` 内文件：限定目录、拒绝 `..`、隐藏文件与未知类型；带 `nosniff` 与 `default-src 'none'` 的 CSP |
| `lib/index.js` | 宿主在应用内地址 `/eduwork-user-guide/` 注册路由；桌面外壳探测到它后在「应用」菜单显示「使用教程」（桌面版经 `app://` 转给宿主处理） |
| `lib/serve.js` 主题 | 面板打开时带上 `?theme=light|dark`（取自 DSH 的深浅色设置），服务端写入 `<html data-theme>`；教程页面本身不运行脚本 |
| `src/client.ts` | 账户菜单条目与教程面板（普通 DOM，菜单收起后面板仍保留） |

## 更新教程

直接编辑 `guide/index.html`，随下一版客户端发布。改完运行 `node tools/site/build-site-guide.mjs` 同步下载站副本，并更新页脚的对应版本。菜单和按钮名以应用里的实际文案为准。截图请先遮挡姓名、学号等个人信息，宽度 2000 像素左右、WebP 格式，单张控制在 200 KB 以内。

## 开发

```bash
npm install && npm test && npm run typecheck
npm run build   # 从 src/client.ts 重建 lib/client.js（先 npm ci --prefix tools/build/client-bundles --ignore-scripts）；产物入库，CI 核对两者一致
```

`lib/client.js` 由 `src/client.ts` 生成并提交；提交前删除 `node_modules` 与 `package-lock.json`。

## 新手引导

首次登录成功后（账户入口出现 `data-tokenworks-account="signed-in"`，由 tokenworks-bootstrap 标记）自动播放一次，共 9 步：欢迎、新会话、工作区、输入框、权限与模型、技能、文件栏、账户与校园网、使用教程。遮罩挖亮目标区域，卡片优先放在目标右侧，其次下方、上方、左侧；← → 切换，Esc 跳过。看完或跳过都把 `tourSeen` 写入设置（volatile，按条目 id 保存到 `cordis.patch.yml`），之后不再自动出现；教程面板右上角「重新播放引导」可重看。插件卸载时收起引导，不记为已看过。

DSH 的样式类名随构建变化，目标按无障碍标签（如「打开右侧边栏」）、按钮文字（如「新会话」「工作区内修改」）和稳定属性查找，中英文界面都覆盖；找不到目标的步骤把卡片放在屏幕中央并整体压暗。目标定义见 `src/tour.ts` 的 `STEPS`；DSH 升级后请在测试包上走一遍引导，确认每一步都挖亮了正确位置。
