# 依赖与锁治理审计（专项 03）

审计范围：`EduWork`（eduwork-core-027）与 `tokenworks`（main）
审计 HEAD：EduWork=`a2cb9909`（与 tokenworks/core.lock.json 锁定的 commit 一致）、tokenworks=`e76d85ba`
方式：只读静态核查（哈希比对 = 直接读取 SHA256 与锁文件声明对比，未运行 npm install/ci，未联网）。

---

## 结论摘要

依赖锁定机制整体扎实：DSH 候选目录的 package-lock 哈希与 LOCK.json 声明一致，全部 8 项安全公告覆盖在锁中均解析到修复版，社区插件锁齐备，v0.2.105 的核心锁定与版本文档自洽。**新增发现：高危 0，中危 0，建议 4。**

---

## 发现

### [建议 D1] LOCK.json 中 `pnpmLockSHA256` 引用的文件在仓库中不存在
- 路径：`EduWork/third_party/dsh/candidate-v0.2.1-rc.3/LOCK.json`
- 描述：LOCK.json 声明 `"pnpmLockSHA256": "911b0499..."`，但 `npm-runtime/` 下只有 `package-lock.json`，没有任何 `pnpm-lock.yaml`。实际生效的 `runtime.npm.packageLockSHA256`（`8369869e...`）与 `npm-runtime/package-lock.json` 的真实 SHA256 **完全一致**（已直接计算核对）。
- 影响：`pnpmLockSHA256` 是历史遗留/无效字段，指向不存在的文件；若未来依赖这个字段做防篡改校验会静默失败。
- 修复建议：将该字段删除，或补上真正的 `pnpm-lock.yaml` 并保持字段意义清晰。至少在文档中注明该字段已废弃。

### [建议 D2] 合并上游候选目录后需人工逐项核对安全覆盖（流程性风险，非当前缺陷）
- 路径：`EduWork/docs/backports/DEPENDENCY-ADVISORIES.md`（第 28-30 行“0.4.9 合并后恢复 source-probe 锁”）
- 描述：文档自述：合并公版 0.4.9（`92b297a2`）时，source-probe 的锁文件取上游版本导致 zod/fast-uri/source-map-js 退回旧版、`npm ci` 直接失败，靠人工回滚。本次核查确实确认当前 rc.3 锁中三个覆盖均已恢复到修复版（zod 4.6.6 / fast-uri 3.1.9 / source-map-js 1.2.2，见证据表），但“合并上游→核对覆盖表”这一步目前没有 CI 自动化断言，依赖维护者记忆。
- 影响：下一次合并上游 DSH/EduWork 时，若忘记按覆盖表核回，生产运行时可能重新引入已公开公告的漏洞，而 check 作业不测真实安装，可能漏检。
- 修复建议：在锁治理检查（如 `scripts/test/npm-runtime.test.mjs` 已含 rc.3 用例的版本断言基础上）把覆盖表抽成一份机器可检查的版本清单，合并流程内强制跑一次；或扩展现有 test 覆盖全部 8 项包名+版本而非部分。

### [建议 D3] 邮件插件依赖状态需持续跟踪上游
- 路径：`EduWork/docs/backports/DEPENDENCY-ADVISORIES.md`（第 26 行）与 `source-probe/package.json`（`@eduwork/dsh-mail: 0.2.3`）
- 描述：文档记录 dsh-mail（`packages/dsh-mail`）自打包旧的 nodemailer/mailparser，仍受 GHSA-v53p-9fqp-m79j、GHSA-prgh-xp8r-p3m5 等影响（需 nodemailer ≥10.1.4），只能等 ECNU 升级。本次核查：source-probe 锁定 `@eduwork/dsh-mail 0.2.3`，但锁文件解析不到邮件插件内部自打包的 nodemailer 版本（它打包进 `lib/index.js`，不读外部副本），因此无法静态确认内部依赖版本。
- 影响：不确定上游是否为 0.2.3 升级了内部依赖；若未升级，0.2.105 随包启用的邮件助手（参见安全专项 T3）仍携带旧公告依赖。
- 修复建议：发版说明/待办中明确记录“dsh-mail 0.2.3 内部依赖待随上游升级”，并设提醒；无法静态验证的部分列入真机验收清单。

### [建议 D4] 社区插件 `dsh-literature` 锁缺少 `baseline` 与 `tarballSHA256`
- 路径：`EduWork/third_party/dsh-literature/LOCK.json`
- 描述：其余社区插件锁（dsh-archive-manager、dsh-auto-continue、dsh-btw、dsh-rewind）都含 `license`、`tarballSHA256`、`baseline.dshVersion/commit`、`publicationStatus`；但 dsh-literature 的锁只有 `name/version/repository/commit/tarballSHA256/integrity/provenance`，**缺 `license` 与 `baseline` 字段**，且 `integrity` 与其它锁的已发布字段风格一致但未含 `shasum`。
- 影响：字段不一致让自动化审核（若脚本按统一 schema 校验）会漏过许可证确认与基线核对；文档（docs/THIRD_PARTY_PLUGINS.md）若要求统一 schema 则此处不满足。
- 修复建议：补齐 `license`（MIT/Apache 以仓库为准）与 `baseline`（dshVersion=0.2.1-rc.3、commit=1f81c047）字段，与其它锁对齐。

---

## 核对通过项（无缺陷，记录证据）

| 检查项 | 结果 |
| --- | --- |
| LOCK.json `runtime.npm.packageLockSHA256` vs `npm-runtime/package-lock.json` 实际 SHA256 | 一致（`8369869e759be3e...`） |
| DSH 候选目录 | `candidate-v0.2.1-rc.3`（产物发布与 `content` 均指向 rc.3） |
| Node 版本一致性 | tokenworks/.nvmrc=24.22.1 == LOCK.json node.version=24.22.1 |
| 安全覆盖（npm-runtime 锁） | zod 4.6.6、undici 8.12.2、fast-uri 3.1.9、source-map-js 1.2.2、http-cache-semantics 4.3.0、vite 8.3.3、@vitest/mocker 4.1.12、@vitest/spy 4.1.12，全部命中；ip-address 已移除 |
| 安全覆盖（source-probe 锁） | zod 4.6.6、fast-uri 3.1.9、source-map-js 1.2.2，全部命中；ip-address 已移除 |
| Electron 锁定 | desktop-probe/package.json + lock 均 = 44.5.1（精确锁定，非范围） |
| 社区插件锁齐备 | third_party 下 5 个插件目录均有 LOCK.json 与 NOTICE.md（dsh-literature 有锁） |
| core.lock 与核心 HEAD 对齐 | core.lock.json commit = a2cb9909 == EduWork HEAD（本次更新已对齐） |
| core.lock chipset 版本 | core.lock version=0.4.9 与 README「合并 EduWork 0.4.9」、发布说明 0.2.105 一致 |
| 版本与文档一致 | VERSION=0.2.105、README 徽章 0.2.105、docs/releases/0.2.105.md 存在；0.2.106 仅在 BACKLOG/草稿（高于 VERSION，按规则不生成发布页） |

---

## 未能静态验证清单

- dsh-mail 0.2.3 内部自打包 nodemailer/mailparser 的实际版本（打包进 lib/index.js，需解包 npm 产物或向 ECNU 上游确认）。
- 社区插件 tarballSHA256 与实际 npm tarball 的字节一致性（需下载 tgz 计算哈希；锁内值已与其他来源记录一致，但未联网复核）。
- npm `ci` 真实安装与 npm audit 结果（离线环境无法运行，文档称 rc.3 用例覆盖）。
