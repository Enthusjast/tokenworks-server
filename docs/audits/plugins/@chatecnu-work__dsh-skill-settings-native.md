# @chatecnu-work/dsh-skill-settings-native 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-skill-settings-native/`（只含 `lib/index.js`、`lib/policy.js`、`locale/*`，行号相对该目录）。装配位置：`composition.json:90-94`，`{"id": "eduwork-skill-settings", "name": "@chatecnu-work/dsh-skill-settings-native", "config": {}}`。源码对照：`EduWork/dsh-plugins/skill-settings-native/`（产品与源码 `lib/` 相同，仅 `package.json` 的 peer 范围不同、源码多 `test/`）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:33-40` | 本包只声明设置 schema/策略，并尝试注册 `chatecnu-skills` 命名空间（产品里由宿主条目改名提供，见下一行）。不注册命令、工具、子代理或钩子，没有模型可直接调用的入口 | 无需修改 |
| 说明 | `lib/index.js:6-10`、`lib/policy.js:1,19-22` | 参数校验在消费侧：技能名必须匹配 `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`，非数组/非字符串被丢弃，写回前 `trim`、去重、排序；旧名通过 `Object.hasOwn(SKILL_ALIASES, …)`（`lib/policy.js:15-17`）解析，不会产生原型污染 | 无需修改 |
| 低 | `lib/index.js:34-40` | **`settings.register` 在锁定 DSH 0.2.1-rc.3 中不存在**（已核对产品 `@deepseek-ai/dsh-settings@0.2.1-rc.3` 的 `SettingsForms.prototype`：`configure/describe/update/replace/mutate/write/schema`，无 `register`/`get`），`typeof … !== 'function'` 时静默 `return`：注释声称的 `baseSettings(raw)` 清洗与默认值不执行，也没有日志。命名空间实际由宿主把 Loader 条目 `eduwork-skill-settings` 重命名为 `chatecnu-skills` 提供（`EduWork/dsh-host/settings-migration.mjs:9`、`dsh-host/native-profile.mjs:296-298`），再由本包 `Config`（`lib/index.js:12-14`）投影成设置表单，所以功能仍可用 | 删掉这条永不执行的分支（或仅在 API 存在时注册并在 README 写明），避免将来 DSH 恢复 `register` 时与条目命名空间重复注册；`baseSettings` 的清洗改到 `Config`/policy 层 |
| 低 | `lib/index.js:6-10` | 三个字段都是无上限的 `z.array(z.string())`：设置表单或远程 settings RPC 可写入任意长数组、任意长字符串，最终落进 profile 的 `cordis.patch.yml`，而 `describe()` 每次全量下发 | 给每项加长度/字符集上限（可直接复用 `lib/policy.js:1` 的正则），数组加 `.max(256)` 一类上限 |
| 低（跨包消费方） | 源码 `EduWork/dsh-plugins/workbench-native/src/client.ts:74-88`（产品 `lib/client.js` 同逻辑，压缩为 1 行） | 一次切换拆成两次写入：先 `settings.set('disabled', …)` 再 `settings.set('enabled', …)`，两步之间不是原子事务；第二步失败会留下 `disabled` 已改、`enabled` 未改的中间态。`set()` 返回 boolean（`@deepseek-ai/dsh-client-ui-settings/lib/client.js:1140-1148`），这里也没有检查返回值，只靠回读快照兜底 | 消费方改成一次 `settings.mutate([{op:'set',path:['disabled'],…},{op:'set',path:['enabled'],…}])`（`lib/client.js:1165-1168`），Host 端一次落盘 |
| 说明 | `lib/index.js:33-40`（写入链） | 落盘路径固定为当前 profile 的 `cordis.patch.yml`（`@deepseek-ai/dsh-app-boot/lib/index.js:509`），写入走 `dsh-config-editor` 的 `withFileLock` + `writeFileAtomic`（`lib/index.js:72,123`），回读不一致或 reconcile 失败会回滚原文件（`:127-128`）；路径与内容不接受模型输入 | 无需修改 |
| 说明 | 全包 | 无网络、无 `fetch`/WebSocket、无 `child_process`、无 `eval`/`new Function`、不读环境变量与凭据；`defaultDisabled` 来自发行配置，不是运行时抓取 | 无需修改 |
| 说明 | `lib/policy.js:5-13,24-31` | 数据边界：只影响技能过滤（`effectiveDisabledSkills`），不读写技能文件、不碰会话正文；`SKILL_ALIASES` 只改设置值里的名字，源目录保持原样（`lib/policy.js:3-4` 注释） | 无需修改 |
| 说明 | `locale/zh.json`、`locale/en.json` | 只有 `meta.title/description`（“技能开关”），供插件清单展示，不含用户数据 | 无需修改 |

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/policy.js`、`locale/zh.json`、`locale/en.json`；跨包核对 `@deepseek-ai/dsh-settings/lib/index.js`、`@deepseek-ai/dsh-config-editor/lib/index.js`、`@deepseek-ai/dsh-app-boot/lib/index.js`、`EduWork/dsh-host/settings-migration.mjs`、`EduWork/dsh-host/native-profile.mjs`、`EduWork/dsh-plugins/workbench-native/src/client.ts`。

## 界面一致性

本包没有界面：`package.json` 无 `./client` 导出、无 `dsh.client` 声明，不渲染设置页、弹窗或卡片；设置界面（技能页、技能开关按钮）由 `@eduwork/workbench-native` 提供（见该包报告）。因此颜色、字号、控件、外链均不适用。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `locale/zh.json:1-4`、`locale/en.json:1-4` | 插件名/说明中英双语，但只是清单文案；用户实际看到的是 workbench 技能页 | 用户可见文案跟随界面语言 | 无需在本包修改 |
| 源码 `workbench-native/src/client.ts:74-88` | 开关是“改即存”，失败会回读校验并显示错误，符合交互规范；但如安全表所述是两次写入 | 开关即时保存，且不能出现半保存状态 | 由消费方改一次原子 mutate |

未截图（未运行应用）。

## 本校简化

- 可预填：`resources/desktop/eduwork.jsonc:47-56` 已经预填 `disabled: []`、`enabled: []`、`defaultDisabled: ["eduwork-help","cad-drawings"]`，用户不需要填写任何路径或服务器。发行前只需核对这张默认关闭表是否符合本校：`cad-drawings` 是否要默认关、`eduwork-help` 是否应换成 `tokenworks-help`（属于 `skills/` 与发行配置，不在本插件内）。
- 可从登录信息获得：无。本插件不读 OIDC；某个技能是否因账号/凭据不可用而隐藏，由 `@chatecnu-work/dsh-skill-control-native` 的 credential/OIDC 绑定判断（`lib/core.js:15-49`），也无需用户填。
- 用户剩余步骤：在「技能」页逐个开关（开关即存）；导入/创建/移除个人技能在同一个 workbench 页面完成。没有任何必填配置。

## 结论

可以内置：无网络、无凭据读取、无子进程，写入由 DSH 的 profile patch 原子写 + 文件锁保证，路径不受模型控制；建议清理 rc.3 下永不执行的 `settings.register` 分支、给三个数组加长度上限，并让 workbench 侧把一次切换改成单次原子写入。
