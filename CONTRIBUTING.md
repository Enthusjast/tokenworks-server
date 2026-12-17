# 参与开发词元工坊

这份指南写给一起开发词元工坊的同学：怎么加入、怎么准备环境、怎么提交改动，以及哪些事不能做。仓库布局、发版和服务器的细节见 [AGENTS.md](AGENTS.md)，有疑问以它为准。

## 1. 先了解项目

词元工坊是中国科大词元计划推出的 AI 桌面应用，统一身份认证登录，使用学校大模型公共服务平台的模型和额度。它基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）官方桌面：

- `desktop.lock.json` 锁定一个官方提交；
- `edition/desktop/deepseek.patch` 是我们对官方源码的补丁；
- `edition/plugins/` 是校园插件（登录、模型、邮件、微信、文献、知识工作室、使用教程等），大部分日常开发都在这里。

建议先装上正式版用一用，再读 [README.md](README.md) 和[使用教程](https://id.ustc.edu.cn/tokenworks/guide/)，知道每个功能长什么样。

## 2. 加入

1. 用统一身份认证登录一次 [git.ustc.edu.cn](https://git.ustc.edu.cn)，把用户名发给负责人，由负责人加为项目的 **Developer**。
2. 加入开发交流群，有问题在群里或在[问题列表](https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues)里提。
3. 领任务：在问题列表里找，或者和负责人确认。开始做之前在对应的 issue 下说一声，避免两个人改同一处。

Developer 可以推送自己的功能分支、提合并请求、看流水线。`dev`、`main` 和 `v*` 标签只有负责人能推送和合并。

## 3. 准备环境

- Git、[nvm](https://github.com/nvm-sh/nvm)（Windows 用 nvm-windows）、Python 3。
- Node.js 用仓库指定的版本：在仓库目录运行 `nvm use`（版本在 `.nvmrc` 里，目前是 24.24.0）。
- 只改插件、文档时，有 Node 就够了。要在本机构建完整应用时，还需要官方源码的检出，以及用 `corepack` 启用的 pnpm（版本在 `desktop.lock.json` 里），见第 6 节。

```bash
git clone https://git.ustc.edu.cn/wangfeng/tokenworks.git
```

```bash
cd tokenworks && git switch dev && nvm use
```

## 4. 分支与合并请求

**所有改动都从最新的 `dev` 开分支，合并请求的目标也是 `dev`，不是 `main`。**

1. 开分支：

   ```bash
   git fetch origin && git switch -c fix/mail-attachment-name origin/dev
   ```

   分支名用 `类型/简短英文`，类型用 `feat`（新功能）、`fix`（修复）、`docs`（文档）、`ci`（流水线）、`test`（测试）。

2. **一个分支只做一件事。** 顺手发现的其他问题，记成新 issue 或另开分支。
3. 提交信息照仓库现有的写法：`类型: 改了什么`，可以带范围，例如 `fix(mail): keep the original attachment name`。中英文都可以，说清楚改了什么、为什么。
4. 提交前跑完第 5 节的检查，再推送，在 GitLab 上提合并请求到 `dev`。合并请求描述写清楚：
   - 做了什么，为什么；
   - 怎么验证的（跑了哪些测试，在哪个平台的真实应用里试过）；
   - 改了界面的，附上改动前后的截图，深色和浅色都要；
   - 关联的 issue（写 `Closes #编号`）。
5. 流水线会自动运行：
   - `check`：每次都跑，一两分钟；
   - `check:campus` 和 `check:campus:linux`：改到 `edition/`、`tools/`、`ci/`、`desktop.lock.json` 或 `.gitlab-ci.yml` 时才跑，会完整构建并加载校园插件，大约 15 分钟。

   全部通过后再请负责人审阅。同一个分支再推送时，旧的检查会自动取消。
6. 审阅意见在原分支上继续提交修改，不用另开合并请求。负责人合并后，功能分支会删除。

### 合并冲突

`dev` 前进以后，你的合并请求可能显示冲突。处理方法：

```bash
git fetch origin && git merge origin/dev
```

按内容手动合并冲突的文件，拿不准的在合并请求里问。然后重跑第 5 节的检查，提交并推送。

有两个文件不要照普通文本来解：

- **`edition/desktop/deepseek.patch`**：它是一份 diff，在 diff 文本上解冲突很容易出错。运行下面的命令，它把两边的补丁各自应用到官方源码上，在源码层面合并，再重新生成补丁；两边没有改到源码同一处时会自动解决（`<官方检出>` 是含锁定提交的 DSH 检出，默认找 `.local/dsh`）：

  ```bash
  node tools/build/desktop-patch.mjs merge --upstream <官方检出>
  ```

  它列出冲突的源码文件时，说明两边确实改到了同一处，需要按 [AGENTS.md](AGENTS.md)「改官方底座」手工重做，先问负责人。

- **发布说明**：不会冲突。未发布的说明是 `docs/releases/unreleased/` 下各自的片段文件；如果你的分支还在改 `docs/releases/<版本>.md`，把你加的条目挪成片段。

## 5. 提交前的检查

改了任何文件（包括文档），提交前都在仓库根目录依次运行，全部通过才提交：

```bash
git add -A
node tools/checks.mjs run repo   # 与流水线的 check 作业同一份清单：回执与来源审计、发版文档、发布说明片段、tools 测试、自研插件单测
git diff --cached --check
```

- `source-receipt.json` 记录仓库里每个文件的校验值，审计用它确认生成之后文件没有再变。它不入库（已在 `.gitignore` 里），流水线会自己生成；本地这一份只是为了跑审计。
- **新增文件**要在 `tools/upstream/SOURCES.json` 登记（`addedFiles` 按 `path` 排序，新条目插到对应位置）；**改了有上游来源的文件**要更新它的 `localChange` 说明。`check-sources.mjs` 会指出缺了哪个。
- 检查和测试的清单只在 `tools/checks.mjs` 里维护（`node tools/checks.mjs list` 查看），流水线也跑同一份。新加的测试文件或插件要登记到那里，否则流水线不会跑它。
- Finder 产生的 `.DS_Store` 会让审计失败，删掉即可。
- 改了哪个插件，就跑哪个插件自己的测试：

  ```bash
  npm --prefix edition/plugins/<插件目录> test
  ```

## 6. 本地运行和测试

- **只改插件逻辑**：插件的单元测试大多不需要完整应用，用上面的 `npm test` 即可。
- **改界面或插件注册**：必须在真实应用里看效果。单元测试通过不等于界面正确。
  - macOS（Apple 芯片）和 Linux：`bash tools/Build-Desktop.sh <官方检出目录> <版本>-test.<日期>.<序号>`；
  - Windows：`tools/Build-Desktop.ps1`，完整的检查链 `tools/Check-Campus.ps1`（清单在 `tools/checks.mjs` 的 campus 组）只在 Windows 上带探针运行。
- 本机构建默认是**开发身份**，和正式版的数据目录分开，可以和正式版装在同一台电脑上。**不要**设置 `TOKENWORKS_IDENTITY=release` 来构建并运行：那样会读写正式版的真实数据目录。
- 用自己的统一身份认证账号登录测试，测试会消耗你自己的额度。
- 构建较慢、本机环境不全时，可以先把分支推上去，让流水线的 `check:campus` 帮你构建和检查；需要出测试包时找负责人。

### 常见改动

- **改使用教程**：编辑 `edition/plugins/tokenworks-guide/guide/index.html`，再运行 `bash site/build.sh` 同步下载站。
- **改插件**：在 `edition/plugins/<插件>/` 里改，补上测试。新增文件登记到 `SOURCES.json`。
- **新增插件目录**：从别处引入的插件，把每个文件的上游校验值登记到 `SOURCES.json`（npm 包或上游仓库提交写在 `communityPackages`）；本仓自己写的插件，把目录名加进 `SOURCES.json` 的 `firstPartyPlugins`。两边都不在的目录 `check-sources.mjs` 会报错。
- **改官方底座**（`deepseek.patch`）：**不要把补丁当文本编辑**。先和负责人确认方案，再按 [AGENTS.md](AGENTS.md)「常见改法」的步骤，在官方源码树上应用补丁、修改、重新生成。
- **引入或升级第三方插件**：先和负责人确认，按 [docs/THIRD_PARTY_PLUGINS.md](docs/THIRD_PARTY_PLUGINS.md) 做安全审计、界面一致性和学校预配置三项检查。
- **用户能感受到的改动**：在 `docs/releases/unreleased/` 里新增一个发布说明片段，文件名 `<名字>.<类型>.md`（类型是 `feature`、`change`、`fix`、`security`、`misc` 之一），内容是一条给用户看的说明。写法和例子见 [docs/releases/unreleased/README.md](docs/releases/unreleased/README.md)。不要直接改 `docs/releases/<版本>.md`：大家都改同一个文件，合并请求之间必然冲突。

## 7. 必须遵守

- **不提交、不贴出任何密钥和口令**：API Key、令牌、密码、网盘口令等，不能写进代码、提交、issue、合并请求或群聊。发现误提交，立刻告诉负责人。
- **学校统一身份认证的真实客户端 ID 不写进源码和安装包**，它只经签名配置下发。审计会拦截。
- **内部测试包只给项目成员，不发给其他师生。**正式版本由负责人发布。
- **不改服务器、更新源和签名配置**：这些由负责人操作。
- **用户数据要保密**：错误上报、用户提交的排查记录可能含对话内容，不要复制、转发或贴进 issue。
- **糯籽形象素材**（`edition/pet-skins/`）不适用 MIT 许可，改动须征得作者同意。
- 模式 id、包名、会话标识会写进用户的数据，发布后不要改名。

## 8. 写代码和文档

- 功能放进现有插件，不另起通用框架。只在外部输入、凭据、签名、持久化和更新安装这些地方做校验，不为确定的内部调用加猜测性的兜底和重试。
- 测试覆盖真实行为和关键风险，界面、登录、对话在真实应用里验证。
- 文档用中文，短句直说：写当前行为、怎么运行、实测结果和还剩什么。`README.md` 配 `README_EN.md`。
- 产品名：中文场景写「词元工坊」，英文场景和技术标识用 TokenWorks，详见 [AGENTS.md](AGENTS.md)「命名与文案」。

## 9. 遇到问题

- 流水线失败：点开失败的作业看日志，先看最后几十行的报错。一时看不懂的，把作业链接发到群里。
- 不确定方案：先在 issue 或群里说想法，确认后再写，避免白做。
- 发现安全问题：私下告诉负责人，不要公开提 issue。
