# 学校模型详情与本机上下文上限

[English](README_EN.md)

在“设置 → 模型”底部（`settings.models.footer`，紧跟登录卡片）列出 bootstrap 下发的学校模型：简介、能力、推理等级、学校提供的上下文上限与最大输出。本机下调值保存在用户数据目录的 `tokenworks-models.json`，不写回服务端、不包含登录凭据。模型信息标明大模型公共服务平台来源；输入框下方的模型下拉框只显示名称和平台状态（见下）。

生图模型（bootstrap 的 `imageModels`）在学校模型下单独列为「生图模型」，只显示名称、模型 ID 和尺寸，不能选、不能改，也不出现在模型下拉框里。没有生图模型时不显示。0.2.108 起不再挂在 dsh-oidc 机构卡片里：已发布的 dsh-oidc 卡片没有模型详情接口，之前的版本因此看不到这一节。

- 名称、`description`（短简介）、`details`（详细说明）、能力、`contextWindow` 和 `maxOutputTokens` 从 `tokenworks-bootstrap` 读取。文字按纯文本显示。
- 平台状态：每个模型行带 `status`（`healthy` 正常 / `unhealthy` 拥塞 / `unknown`，加平台检测时间），来自 tokenworks-bootstrap 的 `modelStatus`（ai-bootstrap `/model-status` 转发的平台首页状态），按模型 id 精确匹配，取不到或检测时间超过 15 分钟为 `null`。输入框下方的模型下拉框（官方 `ui-model-selection` 的扩展位 `conversation.input.model.label`，组件 `ModelLabel`）：学校模型行名称后正常显示一个绿色小圆点（官方 `StateDot`）、拥塞显示 warning 色调的「拥塞」`Tag`，根菜单的当前值同样；输入框按钮只在拥塞时在名称前加一个告警点，不加字；悬停显示「平台状态 · 平台检测于 HH:MM」。未知、超过 15 分钟（渲染时按检测时间再判断一次）、个人模型和其他服务商都只显示名称。这个扩展位会同时替换名称和目录角标，`ModelLabel` 照官方位置把角标画回来。设置卡片显示状态标签，拥塞时提示可换其他模型，详情里写检测时间。状态只是提示，不拦选择、不自动换模型。
- 只有明确的上下文和输出上限、且有安全下调空间时可修改；缺少上限时仍展示模型，不开放下调。
- 每个模型一张卡片，本机上下文上限在卡片的「详情」里；各模型的输入先暂存，页面底部一个「保存」一起写入，有改动才出现。
- 保存后在下一次请求生效；当前生成沿用其已有配置。不改变最大输出额度。
- 恢复默认后跟随学校；服务器降低上限或提高输出预留使旧值失效时，自动跟随学校并提示。已保存值保留，用户可恢复默认清除。
- 下调下限按锁定 rc.2 默认压缩策略计算：最大输出 + 65536 tokens 余量 + 至少 131072 tokens 的压缩前对话空间（且窗口的 80% 不低于该空间），避免下调后每轮都压缩少量历史。例如最大输出 384000 时下限为 580608。低于新下限的已保存值不再生效，设置页提示并跟随学校上限。自行修改高级压缩策略或单次请求输出参数时，须重新核对预算；本功能不管理这些参数。
- 改小可能更早压缩、丢失细节，不保证省额度。
- 手动编辑本机文件需要重启；检测到文件被外部修改时拒绝覆盖。文件损坏时仍提供学校默认模型，但暂停本机调整，修复文件后重启。

本机文件示例（模型 ID 替换为实际下发值，数值必须在界面显示的范围内）：

```json
{"schemaVersion":1,"contextOverrides":{"example-model":131072}}
```

远程服务 `tokenworksModels` 只有 `list()` 和 `setContext(modelID, value)` 两个方法，只返回模型元数据和本机值，网关地址、Key 和登录令牌不进入界面接口。结果里的 `personal` 表示是否在用个人模型（tokenworks-bootstrap 的状态，读不到时为 `false`），模型菜单和设置页据此判断，不再另调接口。错误上报开关、换账号提示和个人模型的读写在 tokenworks-bootstrap 自己的远程服务 `tokenworksAccount` 上（见 [tokenworks-bootstrap](../tokenworks-bootstrap/README.md#界面用的远程服务)）。

使用个人模型时，「设置 → 模型」底部的学校模型一栏换成一行「学校账号 · 未登录」和「登录统一身份认证」按钮（`PersonalSchoolRow`，同时收起 dsh-oidc 的学校卡片）；按钮调用 `tokenworksAccount.setPersonal(false)` 回到登录页，并发出 `tokenworks:personal-changed` 让账户入口立即重读；`tokenworksAccount` 不在（tokenworks-bootstrap 的界面没加载）时按钮提示「没能切换到学校登录」。未登录或模型配置撤下后清空可用模型。

开发验证：先在构建产品时编译 `src/client.ts`；`lib/client.js` 是同步的构建产物。浏览器回归使用锁定产品依赖与 Chrome：

```bash
EDUWORK_TEST_RUNTIME=/path/to/product/d EDUWORK_TEST_BROWSER=/path/to/chrome node edition/plugins/tokenworks-models/test/browser.mjs
```

浏览器合成回归不替代 dev 应用中的登录、对话和真实后端验收。
