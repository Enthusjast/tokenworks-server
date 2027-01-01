# tokenworks-skins

[English](README_EN.md)

词元工坊内置配色：在「设置 → 通用」紧接「外观」的「配色」行选择 **DSH 原版、科大蓝、眼镜湖青、樱花粉**（默认科大蓝）。卡片与「外观」同样式，色块与名称横排、高度约为其一半，两列两行。

## 改了什么

皮肤覆盖强调色、主按钮，以及外框、气泡、代码块和卡片等底色，正文和中性背景保持 DSH 默认。DSH 在 `body *` 上逐元素声明颜色变量，所以皮肤样式同样覆盖到每个后代元素；每个颜色都给浅色、深色两套值，与「浅色／深色／跟随系统」任意组合。默认的科大蓝在浅色下是极简白（中性浅灰外框与侧栏、纯白主画布、墨黑主按钮，科大蓝只作点缀），深色保持原调：

| 变量 | 作用 |
| --- | --- |
| `--dsw-alias-state-business-primary`、`--dsw-alias-link`、`--dsw-alias-brand-primary-new-colorprimary-new-color` | 强调色：发送按钮、焦点框、「公测版」等标签文字、链接、品牌标志底色 |
| `--dsw-alias-button-info-fill`、`--dsw-alias-button-info-hover` | 主按钮（发送等）及其悬停色；深色外观按 DSH 惯例用浅一号的底、深一号的悬停 |
| `--dsw-static-deepseek-50/400/500`、`--dsw-alias-label-deep-diving(-shimmer)` | DSH 自带的蓝色色阶与「深度思考」文字 |
| `--dsw-alias-state-business-tertiary` | 强调色的淡底：标签、选中文件 |
| `--dsw-specific-sidebar-fill` | 外框：左侧栏与 Windows 标题栏 |
| `--dsw-specific-sidebar-nav-item-active`、`--dsw-specific-sidebar-nav-item-active-accent` | 侧栏选中项（普通与强调） |
| `--dsw-specific-bubble`、`--dsw-specific-bubble-highlight` | 用户消息气泡与高亮 |
| `--dsw-alias-markdown-inline-code`、`--dsw-alias-markdown-code-block`、`--dsw-alias-markdown-code-block-banner` | 行内代码、代码块与其标题栏底色 |
| `--dsw-alias-card-fill`、`--dsw-alias-card-fill-hover` | 卡片底色与悬停底色 |

界面结构（外框、内容卡片、圆角）沿用 DSH，不做修改。色值见 `lib/skins.js`；测试检查强调色文字在内容底色上的对比度 ≥ 4.5、正文在染色底面上的对比度 ≥ 7。

## 工作方式

- 宿主：`skin` 为 volatile 设置，按条目 id `tokenworks-skins` 保存到 `cordis.patch.yml`。每次返回页面时注入全部皮肤的样式表（以 `<html data-tw-skin>` 区分）和一行首屏脚本，插件加载前就是所选皮肤，不会闪回默认配色。
- 客户端：在「设置 → 通用」注册「配色」行；点击后立即切换 `<html data-tw-skin>` 并写入设置，写入失败时回到已保存的值。设置尚未加载时不改动首屏属性；卸载插件时恢复默认配色。

## 开发

```bash
npm install && npm test && npm run typecheck
npm run build   # 从 src/client.ts 重建 lib/client.js（先 npm ci --prefix tools/build/client-bundles --ignore-scripts）；产物入库，CI 核对两者一致
```

`lib/client.js` 由 `src/client.ts` 生成并提交；提交前删除 `node_modules` 与 `package-lock.json`。
