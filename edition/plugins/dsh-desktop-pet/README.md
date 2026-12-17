# 桌面宠物

[English](README_EN.md)

随词元工坊内置。可选糯籽、小妮可、大肥鱼，默认糯籽。在“设置 → 桌面宠物”调整大小和显示状态；点“更换形象”可浏览形象、预览各个动作，点“使用此形象”才保存。通知在“通用设置”管理。

插件提供动画和设置，官方桌面壳负责悬浮窗口、拖动、位置保存和会话导航。服务入口为 `desktopServices.pet`；原包名和持久化标识保留。

大肥鱼素材在 `skins/dafeiyu`，学校形象在 `edition/pet-skins`。构建由 `tools/build/build-desktop-pet.mjs` 装配，不发布独立 npm 包。

构建和测试见根目录 [AGENTS.md](../../../AGENTS.md)。代码来源见 [NOTICE.md](NOTICE.md)，代码许可见 [LICENSING.md](LICENSING.md)，素材许可见 [skins/LICENSE](skins/LICENSE)。

## 糯籽来源与授权

糯籽由 [@JP-Shi](https://github.com/JP-Shi)（JP-Alan，中国科学技术大学微电子学院）创作，原项目为 [nuozi-pet-ustc](https://github.com/JP-Shi/nuozi-pet-ustc)，来源提交 eb61536。

原图、作者 README 和 LICENSE 保存在 [edition/pet-skins/nuozi](../../pet-skins/nuozi/)，保持原样；skin.json 引用原图帧。素材采用 CC BY-NC-ND 4.0，作者另授权词元工坊内置分发。演示和介绍时署名并链接作者主页，其他修改先取得作者同意。

作者于 2026-10-16 同意接入桌宠形象系统。错误状态沿用等待动作，不显示报错彩蛋。具体授权以素材目录的 LICENSE 为准。
