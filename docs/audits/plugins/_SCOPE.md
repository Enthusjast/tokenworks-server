# 插件检查清单（2026-10-28 核对）

依据产品装配清单 `~/tokenworks-build/macos-arm64/product/assembly.json`（DSH 0.2.1-rc.3）与工作树新增登记。共 **44** 个非 DSH 插件：`内置启用` 37 个、`内部组件` 6 个、`默认停用` 1 个。

> 说明：任务说明 `PLUGIN-REVIEW-BRIEF.md` 的表格按来源分组，旧稿记为 37 个；按当前产品装配逐项核对为 43 个，加工作树新增的 `@ustc/tokenworks-failure-report` 共 44 个。多出的 6 个是核心内部组件（无独立设置页）。报告仍按包名一包一份，文件名把 `/` 换成 `__`。

| 包名 | 版本 | 类别 | 状态 | 源码 |
|---|---|---|---|---|
| `@chatecnu-work/dsh-activity-insights-native` | 0.1.0-alpha.7 | EduWork 自研 | 内置启用 | `dsh-plugins/activity-insights-native` |
| `@chatecnu-work/dsh-artifact-preview-native` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/artifact-preview-native` |
| `@chatecnu-work/dsh-brand-settings-native` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/brand-settings-native` |
| `@chatecnu-work/dsh-client-ui-agent-preset-product` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/client-ui-agent-preset-product` |
| `@chatecnu-work/dsh-client-ui-branding` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/client-ui-branding` |
| `@chatecnu-work/dsh-client-ui-component-inventory` | 0.1.0-dev | EduWork 自研 | 内部组件 | `dsh-plugins/client-ui-component-inventory` |
| `@chatecnu-work/dsh-client-ui-conversation-brand` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/client-ui-conversation-brand` |
| `@chatecnu-work/dsh-client-ui-media-artifacts` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/client-ui-media-artifacts` |
| `@chatecnu-work/dsh-client-ui-skill-live` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/client-ui-skill-live` |
| `@chatecnu-work/dsh-component-inventory-native` | 0.1.0-dev | EduWork 自研 | 内部组件 | `dsh-plugins/component-inventory-native` |
| `@chatecnu-work/dsh-skill-control-native` | 0.1.0-dev | EduWork 自研 | 内部组件 | `dsh-plugins/skill-control-native` |
| `@chatecnu-work/dsh-skill-manager-native` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/skill-manager-native` |
| `@chatecnu-work/dsh-skill-settings-native` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/skill-settings-native` |
| `@chatecnu-work/dsh-tool-artifact-publish` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/tool-artifact-publish` |
| `@chatecnu-work/dsh-tool-browser` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/tool-browser` |
| `@eduwork/dsh-browser-upstream` | 0.1.0 | EduWork 自研 | 内部组件 | `dsh-plugins/browser-upstream` |
| `@eduwork/dsh-client-ui-web-search-product` | 0.1.0-dev | EduWork 自研 | 内部组件 | `dsh-plugins/client-ui-web-search-product` |
| `@eduwork/dsh-media-openai` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/media-openai` |
| `@eduwork/dsh-request-concurrency` | 0.1.0-dev | EduWork 自研 | 内置启用 | `dsh-plugins/request-concurrency` |
| `@eduwork/dsh-wechat` | 0.14.0-dev.20261026.2 | EduWork 自研 | 内置启用 | `packages/dsh-wechat` |
| `@eduwork/notifications` | 0.1.0-dev.1 | EduWork 自研 | 内部组件 | `dsh-plugins/notifications` |
| `@eduwork/workbench-native` | 0.1.0-dev.20260910.1 | EduWork 自研 | 内置启用 | `dsh-plugins/workbench-native` |
| `@eduwork/dsh-annotation` | 0.1.0 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-artifact-services` | 0.3.1 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-desktop-pet` | 0.1.1 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-knowledge-studio` | 0.6.2 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-literature` | 0.1.4 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-mail` | 0.2.3 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-memory` | 0.2.0 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-oidc` | 0.3.2 | 上游 npm | 内置启用 | `—（只读产品目录）` |
| `@eduwork/dsh-remote-access` | 0.1.1 | 上游 npm | 默认停用 | `—（只读产品目录）` |
| `@michengai/dsh-archive-manager` | 1.1.18 | 第三方社区 | 内置启用 | `third_party/dsh-archive-manager` |
| `@michengai/dsh-btw` | 1.1.1 | 第三方社区 | 内置启用 | `third_party/dsh-btw` |
| `dsh-client-auto-continue` | 0.17.0 | 第三方社区 | 内置启用 | `third_party/dsh-auto-continue` |
| `dsh-rewind-plugin` | 0.19.1 | 第三方社区 | 内置启用 | `third_party/dsh-rewind` |
| `@ustc/dsh-mermaid` | 0.5.0 | 词元工坊自研 | 内置启用 | `edition/plugins/dsh-mermaid` |
| `@ustc/tokenworks-bootstrap` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-bootstrap` |
| `@ustc/tokenworks-failure-report` | 0.0.0-dev | 词元工坊自研 | 内置启用（0.2.106 新增） | `edition/plugins/tokenworks-failure-report` |
| `@ustc/tokenworks-guide` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-guide` |
| `@ustc/tokenworks-mail-defaults` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-mail-defaults` |
| `@ustc/tokenworks-mail-guard` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-mail-guard` |
| `@ustc/tokenworks-models` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-models` |
| `@ustc/tokenworks-hero-scenes` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-hero-scenes` |
| `@ustc/tokenworks-skins` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-skins` |
| `@ustc/tokenworks-usage` | 0.0.0-dev | 词元工坊自研 | 内置启用 | `edition/plugins/tokenworks-usage` |
