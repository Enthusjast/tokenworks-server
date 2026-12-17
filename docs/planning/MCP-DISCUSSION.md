# 校内渐进式 MCP 服务：背景与总体技术方案

2026-10-20 讨论稿，供与 id.ustc.edu.cn（统一认证）、idp.ustc.edu.cn（联邦认证）讨论。现状均出自 oidc-proxy 与 idp 仓库文档；未定事项见第五节。上位规划见 [路线图](ROADMAP.md) §4.2。

## 一、背景

- **现状**：词元工坊（TokenWorks）是学校的 AI 桌面客户端。登录走 oidc-proxy（校内 OIDC Broker，上游为 id.ustc.edu.cn 的 CAS），模型 Key 由 claude-bootstrap 按用户开通，Agent 在本机运行。
- **需求**：师生希望 Agent 直接使用校内能力：编译 LaTeX、读写校云盘、操作 GitLab、检索图书馆文献、提交超算作业、查教务与课表。
- **问题**：写死在客户端里，则每次改动都要发客户端，其他客户端（Claude Code、Codex 等）用不了，权限只能靠提示词「约束」。
- **思路**：每项能力在服务端做成一个 MCP 服务（Model Context Protocol，Streamable HTTP），客户端只预配连接。授权统一走 oidc-proxy：**每个用户自己的令牌，每个令牌只对一个服务有效，权限由服务端实际执行。**
- **范围**：本机文件与本地 git 仍由客户端处理，不做成 MCP。

## 二、总体架构

```
Agent 客户端（词元工坊 / 其他支持 MCP 的客户端）
   │ ① OAuth 2.1 授权码 + PKCE，带 resource=<某个 MCP 服务>
   ▼
oidc-proxy（授权服务器 AS，issuer https://id.ustc.edu.cn/oidc）── 上游：id.ustc.edu.cn（CAS）
   │ ② 签发短期 JWT：aud = 该 MCP 服务，scope 最小化
   ▼
MCP 服务（资源服务器 RS，https://mcp.ustc.edu.cn/<服务>）
   │ ③ JWKS 本地验签，校验 iss/aud/exp/scope，sub 映射用户
   │ ④ 以该用户身份访问后端
   ▼
后端：LaTeX 编译机 · 校云盘 · GitLab · 图书馆 · 超算 · 教务
```

oidc-proxy 已具备：PKCE（强制 S256）、RFC 8707 Resource Indicators（按资源绑定 `aud`，多资源注册表）、RS256 JWT 与 JWKS（资源服务器本地验签）、可选 DPoP（RFC 9449）、已登记的 `ustc-mcp` 公共客户端、对接文档 `docs/RESOURCE-SERVER-INTEGRATION.md`。这与 MCP 授权规范（2025-11-25：OAuth 2.1、强制 8707、Step-Up）基本对齐。

## 三、域名与地址

| 地址 | 用途 | 状态 |
| --- | --- | --- |
| `https://id.ustc.edu.cn/oidc` | oidc-proxy 的 issuer（由现在的 `/doc/oidc` 迁来） | 2026-10-20 公网探测：`/oidc` 及根路径 `/.well-known/…` 均为 404，未被 CAS 占用 |
| `https://mcp.ustc.edu.cn/<服务>` | MCP 服务入口，初期按路径分服务 | 申请中；同时申请 `*.mcp.ustc.edu.cn` 泛域名证书，日后不同团队运维的服务改用子域名隔离 |

选择理由：身份留在用户熟悉的 id 域名下，便于识别钓鱼；用户内容（如编译产物）只放 mcp 域名，不与登录同源。`id.ustc.edu.cn` 上永不托管用户内容。

## 四、分阶段上线与统一约定

| 顺序 | 服务 | 首期范围 | 理由或前提 |
| --- | --- | --- | --- |
| 1 | LaTeX 编译 | 只处理用户提交的工程 | 后端无身份映射，先跑通授权模板；写明内容处理范围与保留期 |
| 2 | 校云盘 | 先只读，再写入 | 写操作须用户确认 |
| 3 | GitLab | 仓库、议题、合并请求 | 先确认当前版本是否自带官方 MCP |
| 4 | 文献与图书馆 | 检索、全文获取 | 校园网订阅权限，需与图书馆确认条款 |
| 5 | 超算 | 提交、查询作业 | 需统一认证账号映射 |
| 6 | 教务与课表 | 只读查询 | 需教务处数据授权 |

- **令牌**：短期 access token；refresh 轮换加重用检测；一个服务一个 `aud`，不发全能令牌。
- **scope**：按「服务:动作」命名，如 `pan:read`、`pan:write`、`gitlab:read`；权限不足时服务返回 `403` 加所需 scope，客户端升级授权（Step-Up）。
- **身份映射**：用 `sub` 或学工号（`zjhm`）映射后端账号；不缓存实名，审计只记 `sub_hash`。
- **写操作**：客户端先向用户确认；服务端按自身权限再独立校验。
- **发现**：每个 MCP 服务发布 RFC 9728 受保护资源元数据，指向 oidc-proxy 的授权服务器元数据。
- **每个服务**：独立 audience 与 scope、限流、超时、`sub_hash` 调用审计、独立仓库与部署手册；正式记录留在原系统。

## 五、待讨论问题

### 议题一（先定）：issuer 改为 `id.ustc.edu.cn/oidc`

1. **根路径发现地址由谁转发。** issuer 带路径时，MCP 客户端依次尝试：
   - `/.well-known/oauth-authorization-server/oidc`（RFC 8414 路径插入）
   - `/.well-known/openid-configuration/oidc`
   - `/oidc/.well-known/openid-configuration`

   最后一个 oidc-proxy 自己就能提供；前两个在主机根路径下，需要 `id.ustc.edu.cn` 根部的 nginx 转给 oidc-proxy。部分客户端只实现 8414，前两个也要配。根路径现由锐捷还是认证小组运维，决定这件事找谁。
2. **与 CAS 同源的约束。** 同主机任一路径出现 XSS 都与 oidc-proxy 同源。缓解：会话 cookie 限定 `Path=/oidc` 并设 `HttpOnly`、`Secure`、`SameSite`；`/oidc` 下严格 CSP；该主机永不托管用户内容。
3. **迁移窗口。**（2026-10-23 更新：oidc-proxy 已用 `ISSUER_ALIASES` 让 `/oidc` 与 `/doc/oidc` 并行，共用密钥和存储；词元工坊切换步骤见 [部署手册 1.5](../DEPLOY-RUNBOOK.md#15-issuer-从-docoidc-迁到-oidc随-02104-发布)。以下为原讨论。）oidc-proxy 只有一个 issuer，refresh token 与 issuer 绑定，迁移会让现有用户重新登录一次。做法：新实例以 `/oidc` 为 issuer，与旧实例共用签名密钥和存储；旧 `/doc/oidc` 保留到所有客户端切换完；随之修改词元工坊（随一个版本发布）、bootstrap 验签配置、qoder 等 SaaS 客户端登记、`ustc-mcp`。新 MCP 服务从第一天只认新 issuer。**须在 MCP 上线前完成。**

### 与 id.ustc.edu.cn（统一认证、CAS）

1. MCP 令牌依赖 CAS 登录。CAS 可用性与延迟（README 记载「部分请求超过 1 秒」，未附可复现样本）对 Agent 场景是否可接受？refresh 期间 CAS 不可用如何降级？
2. 后端账号映射需要哪些属性（学工号、人员类别、在校状态）？属性释放范围与最小化由谁审批？

### 与 idp.ustc.edu.cn（Shibboleth 联邦认证）

1. 校云盘、GitLab 目前经 SAML（idp）登录。MCP 服务要「代表用户」访问它们，三选一：
   - 后端直接接受 oidc-proxy 的 JWT（按 RESOURCE-SERVER-INTEGRATION 加验签路径）：最干净，需后端改动；
   - Token Exchange（RFC 8693）换成后端自己的令牌；
   - 服务账号代理加用户归属校验：后端改动最小，但服务账号权限大，须严格审计。
2. idp 正评估把上游迁到 id.ustc.edu.cn、优先 OIDC。能否与 oidc-proxy 共用同一上游和同一套属性定义，避免两套身份映射？
3. GitLab 已是 SAML SP。若用其官方 MCP，能否让 GitLab 直接信任 oidc-proxy 作为 OIDC Provider，或经 idp 联邦打通？

### oidc-proxy 需补齐（本方）

- 资源注册表为每个 MCP 服务登记 audience 与 scope；
- 确认 RFC 9728 发现链路，以及 MCP 客户端注册方式（静态注册，或支持 Client ID Metadata Document）；
- 生产环境启用 Step-Up 与 DPoP 的范围。
