# @eduwork/dsh-artifact-services 0.3.1

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-artifact-services/`（实际随包文件，行号相对该目录），审读 `lib/` 全部 39 个 `.js`（重点 `dsh.js`、`office.js`、`official-office.js`、`office-tools.js`、`office-preview.js`、`office-preview-client.js`、`media-tools.js`、`media-paths.js`、`media.js`、`remotion.js`、`runtime.js`、`video-runner.js`、`tool-permissions.js`、`speech.js`、`speech-macos.js`、`transcription*.js`、`music.js`、`structured-spec.js`）、`python/` 全部模块、`package.json`、`README.md`，以及装配侧 `product/composition.json`、`product/desktop-resources.json`、`EduWork/dsh-host/product-profile.mjs`。本包不注册设置页/设置行，也没有 `lib/client.js`（`package.json` 无 `dsh.client`）；装配为 `{"id": "eduwork-artifact-services", "name": "@eduwork/dsh-artifact-services/dsh", "config": {"skills": false, "images": {"enabled": false}}}`。运行时环境（`product/desktop-resources.json` 的 `environment`）：`DSH_OFFICE_PYTHON=r/office-python`、`DSH_MEDIA_BROWSER=r/b/Google Chrome for Testing.app/…`、`DSH_MEDIA_NODE_ENV=d`，转写组件 `transcription.local.modelPath=r/a/model.bin`、`executablePath=r/a/whisper-cli`。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/office.js:119-131`、`:133-139` | Office 子进程只有 `execFile` + 参数数组，不经 shell：`const args = ['-I', '-B', '-X', 'utf8', runner, \`${contract.module}.${operation.command}\`, '--project-root', projectPath]`；Python 以 `-I`（隔离，忽略环境与用户 site）`-B`（不写 pyc）`-X utf8` 启动。解释器只来自环境且必须绝对路径：`if (candidate.length === 0 \|\| (!isAbsolute(candidate) && !win32.isAbsolute(candidate))) throw new Error('Office runtime is unavailable; configure DSH_OFFICE_PYTHON …')`。runner 再用模块白名单限制入口（`python/runner.py:7-15`：`if command not in allowed.get(kind, set()): raise SystemExit("Unsupported Office operation")`） | 无需修改 |
| 说明 | `lib/office.js:71-82` | 模型给的文件名先做规范化：拒绝 NUL、`isAbsolute`/`win32.isAbsolute`/`posix.isAbsolute`、含 `:`、空段与 `..`，并按 action 强制扩展名：`if (normalized.split('/').some(part => part === '..' \|\| part === '')) throw new Error(...)`；输出与输入同名直接拒（`:111`「source is never overwritten」）。根目录来自会话 cwd（`lib/office-tools.js:37-41`、`:71`），模型无法改根 | 无需修改 |
| 说明 | `lib/official-office.js:100-111`、`:113-122` | 转换/重算路径二次校验真实路径：`const value=relative(root,path); if(isAbsolute(value)…\|\|value.startsWith('../')) throw new Error('Office path is outside the current workspace')`，输入 `await realpath(join(root,input))` 后在根内且必须是常规文件；输出逐段 `mkdir` 后再 `realpath` 复查（`parent=withinOfficeRoot(root,await realpath(child))`），符号链接逃逸被挡住 | 无需修改 |
| 说明 | `python/dsh_office/documents/shared.py:129-158` | Python 侧再查一次：`os.path.commonpath((str(root), str(resolved)))` 必须等于 project root，并按扩展名白名单校验。Node 与 Python 双层防线 | 无需修改 |
| 说明 | `lib/office-preview.js:44-53`、`:61-64`、`:92` | 预览先由调用方读字节并授权，再在 `mkdtemp(join(tmpdir(),'dsh-office-preview-'))` 快照里转换：`assertOfficeSourceSize` 上限 64 MB（`:9`、`:35-39`），输出 `maxBuffer` 24 MB（`:10`）、超时 45 s；`finally` 里满足前缀与父目录判断才 `rm(…,{recursive:true,force:true})`。缓存 64 MB / 最多 8 条 / 5 分钟（`:88-89`） | 无需修改 |
| 说明 | `lib/office-preview-client.js:43-46`、`:93` | 预览 HTML 在渲染前被清洗并注入独立 CSP：`parsed.querySelectorAll('script,iframe,object,embed,link,base,meta[http-equiv="refresh"]').forEach(node=>node.remove())`，随后 `` policy.content="default-src 'none'; script-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'" ``；页面装进 `frame.setAttribute('sandbox','')` 的空 sandbox iframe + `referrerpolicy=no-referrer` | 无需修改 |
| 说明 | `lib/video-runner.js:113-146`、`:148-166` | 工程目录逐段 `lstatSync`，符号链接/junction 一律拒：`if (info.isSymbolicLink()) fail('unsafe_path', …)`，每段 realpath 必须仍在受信根内；建目录时同样逐段查（`:157-163`）。素材路径只接受正斜杠相对路径，`../`、`.`、盘符一律拒（`:274-283`） | 无需修改 |
| 说明 | `lib/video-runner.js:230-248`、`:936`、`:892-908` | 运行时钉死：浏览器必须是托管 Node 环境内的常规文件、当前 `process.execPath` 必须在托管运行时内、7 个 remotion/mediabunny 包版本逐个比对、`package-lock.json` 必须与 Skill 自带锁 `sha256` 相同（`environment_lock_mismatch`）；工作区名必须匹配 slug；渲染暂存目录只删 `generatedRoot` 下 `.render-<planId>-` 前缀的普通目录，删除前再判一次 realpath | 无需修改 |
| 说明 | `lib/tool-permissions.js:14-34` | 写操作统一走权限瀑布：无 Agent/无工作区 → `deny`；`danger-full-access` → 直通；`workspace-write` 且非执行代码 → 校验自定义写根后直通，否则 `ask`，并给出中英 `displayReason`。`lib/office-tools.js:88-96` 只对真正写文件的 action 走这条；`lib/media-tools.js:22-32` 里 `video_project` 的 `render`/`stage-*` 之外被标成 `executesCode=true`，注释写明「Rendering an editable project runs its React source; a file-write grant alone does not authorize that arbitrary code」——即模型写的 React 只有在用户批准后才执行 | 无需修改；这是本包最关键的设计 |
| 说明 | `lib/media-tools.js:11-15`、`lib/media-paths.js:5-22` | 媒体任务目录固定为工作区内 `.artifacts/media/<uuid>`，逐级 `mkdir` 后 `realpath` 再 `assertWithinWorkspace`（外部 junction 会在创建前被拒）；输出回传前再 `realpath` + 包含性检查（`lib/media-tools.js:43`、`:55`） | 无需修改 |
| 说明 | `lib/music.js:6-17`；`lib/media.js:39`；`lib/audio` 模板 | 模板、BGM、字体全部随包：BGM 目录 `media/bgm/` 读 `catalog.json`，每首 `realpath` 后 `relative` 复查在根内，并校验 `sha256`（`lib/media.js:39`）；Office 模板在 `templates/`，字体用系统/Kit 报告 `missingFonts`。**未发现运行时下载模板/字体/BGM 的代码**（`grep download\|npm install` 只命中 install 函数名） | 无需修改 |
| 说明 | `lib/transcription-openai.js:6-11`、`:43-45` | 远程转写只能由宿主配置：`if(!baseURL\|\|!model)throw new Error('Transcription baseURL and model must be configured by the host')`，URL 只接受 http(s)、拒绝 userinfo/hash/query；错误归一为固定句子（「Never echo vendor error bodies, headers, endpoints or credential failures」）。本产品只配置了本地 whisper（`desktop-resources.json` 的 `transcription.local`），远程路径未启用 | 无需修改 |
| 说明 | `lib/speech-macos.js:99-103` | 本机语音不把正文放进命令行：先写 `input.txt`（`flag:'wx',mode:0o600`），再 `spawn('/usr/bin/say',['-v',voice,'-r',…,'-f',input,'-o',path,'--file-format=WAVE','--data-format=LEI16@22050'],{shell:false,stdio:['ignore','pipe','pipe']})`；输出名 `^[a-zA-Z0-9_-]+$`、目录必须绝对、`open(path,'wx',0o600)` 预占防止覆盖 | 无需修改 |
| 说明 | `lib/office.js:154-192`、`lib/office-preview.js:66-70` | 资源上限：Office 工具 `timeoutMs: 310_000`（`lib/office-tools.js:67`）、Python 180 s、`maxBuffer` 2 MB；LibreOffice 转换 `createConverter({timeoutMs:120_000})`（`lib/official-office.js:130`）；预览 45 s；媒体 `timeoutMs: 1_200_000` 但内部限制单段配音 ≤30 s、成片 ≤10 min（`lib/media.js:33`、`:37`）、片段 ≤100（`lib/media-tools.js:51`）、Remotion `concurrency=2`（`lib/remotion.js:13`）。并发总闸在本校 `@eduwork/dsh-request-concurrency`（装配 `maxConcurrentRequests: 3`） | 无需修改 |
| 说明 | 全包（`grep child_process`） | 子进程共四处：`office.js`（execFile）、`office-preview.js`（execFile）、`speech-macos.js`/`speech.js`（spawn `say`/`powershell.exe`）、`transcription-local.js`（spawn whisper，`shell:false`，路径 `realpath` 后要求绝对且是常规文件）。**无 `eval`、无 `new Function`、无远程下载代码、无自动更新、无 `npm install`，host 侧无 `fetch`**（唯一 `fetch` 在未启用的远程转写 provider） | 无需修改 |
| 低 | `lib/runtime.js:33-43` | 未配置 `DSH_MEDIA_BROWSER` 时 `createMediaRuntime` 会走 `ensureBrowser()` —— Remotion 的 `ensureBrowser` 会联网下载 Chrome Headless Shell。本产品 `desktop-resources.json` 已固定浏览器路径，`video_project`/`media_render` 也先 `requireMediaRuntime()`（`lib/media-tools.js:18-21`）再做，故不可达；但 Studio 的 PDF/PNG 导出直接调 `createMediaRuntime()`（`@eduwork/dsh-knowledge-studio/lib/studio-export.js:42`、`:84`），在**未配置浏览器的独立宿主**上会触发下载。**待确认**：独立宿主下是否真的下载（未运行验证） | 在这条路径上也先做只读就绪检查，或把 `ensureBrowser` 换成显式失败 |
| 低 | `lib/office.js:127` | 文档正文（`--spec-json`，上限 1 MB，`lib/office.js:11`）作为**命令行参数**传给 Python：同样内容的写操作会短暂出现在进程参数里，本机同用户进程可经 `ps` 读到；接近 1 MB 时还可能触发 `E2BIG`（`execFile` 只报 `exit code E2BIG`）。**待确认** macOS 实际 `ARG_MAX` 与暴露范围 | 改用 stdin 或临时文件传 spec；给 spec 一个远低于 `ARG_MAX` 的上限 |
| 低 | `lib/office.js:182`、`lib/office-preview.js:70` | 子进程继承完整 `process.env`：`{ cwd: projectPath, env: environment, …, maxBuffer: 2*1024*1024 }`。本产品凭据在系统保险库、不经环境变量，故当前无凭据外泄；但环境里若出现代理口令或 token 会被子进程看到 | 只传白名单变量（`PATH`、`LANG`、`DSH_OFFICE_*`、`FONTCONFIG_*`） |
| 低 | `lib/office.js:144-147`、`lib/office-preview.js:72-75` | 失败时把 stderr 前 4000/800 字符拼进错误：`reject(new Error(detail.length > 0 ? \`office operation failed: ${detail.slice(0, 4000)}\` : …))`，可能把本机绝对路径与 Python traceback 带到模型/界面 | 只保留错误码与最后一行简短原因 |
| 低 | `lib/office.js:136` | 缺运行时的提示是英文且暴露内部变量名：「Office runtime is unavailable; configure DSH_OFFICE_PYTHON with a Python interpreter containing python/requirements.txt」。这是模型可见文案，本校已固定该变量，用户不应看到这句话 | 改成中文固定句子「Office 组件未就绪，请重新安装应用」，变量名只留日志 |

看过的文件：`lib/dsh.js`、`lib/index.js`、`lib/office.js`、`lib/official-office.js`、`lib/office-tools.js`、`lib/office-preview.js`、`lib/office-preview-client.js`（含 `.d.ts`）、`lib/office-design.js`、`lib/tool-permissions.js`、`lib/structured-spec.js`、`lib/media-tools.js`、`lib/media.js`、`lib/media-paths.js`、`lib/remotion.js`、`lib/runtime.js`、`lib/video-runner.js`、`lib/video-template.js`、`lib/timeline.js`、`lib/providers.js`、`lib/music.js`、`lib/speech.js`、`lib/speech-macos.js`、`lib/speech.ps1`、`lib/speech-wave.js`、`lib/transcription.js`、`lib/transcription-tools.js`、`lib/transcription-local.js`、`lib/transcription-whisper.js`、`lib/transcription-openai.js`、`lib/transcription-dsh.js`、`lib/transcription-components.js`、`lib/images.js`、`lib/image-tools.js`、`lib/creation-guidance.js`、`lib/skills.js`、`lib/presentation-contract.js`、`package.json`、`README.md`、`python/runner.py`、`python/dsh_office/**`（documents/spreadsheets/presentations/pdfs 的 shared 与各命令模块）、`python/requirements.txt`，以及装配侧 `product/composition.json`、`product/desktop-resources.json`、`product/assembly.json`、`EduWork/dsh-host/product-profile.mjs`。

## 界面一致性

本包**没有设置页、设置行或弹窗**（`package.json` 无 `dsh.client`，`lib/dsh.js` 只装工具），因此设置页规范不适用。唯一的界面产物是 Office 预览组件（`lib/office-preview-client.js`，被 Studio 直接复用），它是自绘 CSS 的查看器，不参与 `dsh-client-ui-primitives`。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/office-preview-client.js:11-13` | 工具条按钮/下拉全自绘 CSS：`button,select,input{font:inherit;…;height:29px;padding:3px 7px}`，无 primitives | 控件用 `Button`/`Select`/`Icon` | 上游包，需 fork 或构建期补丁；否则接受查看器自成一套 |
| `lib/office-preview-client.js:15` | CSS 里写死 `background:white`（页面容器与 iframe 背景）与 `box-shadow:#1f293722` | 只用 `--dsw-alias-*`，深浅色都要成立 | 用 `--dsw-alias-bg-base`；白底在深色下会突兀 |
| `lib/office-preview-client.js:8-16` | 其余颜色已用 `var(--dsw-alias-*)` 但兜底是浅色（`#fff`、`#eef0f4`、`#ccd2d9`），字号 11/12px | 说明 12px/18px；兜底值需在深色下核对 | 深色主题下实测一次 |
| `lib/office-preview-client.js:16` | 警告区 `font-size:11px`、`max-height:100px` 可滚动 | 说明 12px | 改 12px |
| `lib/office-preview-client.js:39-60` | 预览内容来自 Python 渲染的 HTML，经 `DOMParser` 清洗 + CSP + 空 sandbox iframe（见安全表） | 产物 HTML 必须不可执行 | 已合规，无需改 |

未截图（未运行应用）。

## 本校简化

- 可预填（已随包，用户无需配置任何一项）：Office 解释器 `DSH_OFFICE_PYTHON=r/office-python`、媒体浏览器 `DSH_MEDIA_BROWSER=r/b/Google Chrome for Testing.app/…`、媒体 Node 环境 `DSH_MEDIA_NODE_ENV=d`、转写组件 `r/a/model.bin` + `r/a/whisper-cli`，全部由 `product/desktop-resources.json` 与 `EduWork/dsh-host/product-profile.mjs:219`（`DSH_MEDIA_NODE_ENV`）与 `:225`（`Object.assign(environment, resources.environment)`，带出 Office/浏览器路径）注入；Office/PDF 走随包的 `@deepseek-ai/libreoffice-kit`（`lib/official-office.js:12-26` 只解析已安装包，不搜 `PATH`、不下载）；图片生成关闭（`images.enabled: false`）；BGM 目录随包（`lib/music.js:5`）。
- 可从登录信息获得：无。本包不涉及身份，也不读写凭据（唯一的凭据入口是未启用的远程转写 provider）。
- 用户剩余步骤：无。用户侧只有「模型请求创建/修改 Office 文件」时的权限确认（普通权限下一次确认，工作区写模式下写操作直通），以及视频工程渲染的额外确认（因为会执行工程里的 React 源码）。
- 建议的校内口径调整（不需改上游逻辑）：把 `DSH_OFFICE_PYTHON`/媒体运行时缺失的英文报错换成中文固定句子（见安全表最后一行），避免师生看到内部变量名。

## 结论

**可以内置**：未发现高/中风险——子进程全部 `execFile`/`spawn` + 参数数组（无 shell）、模型输入路径经 Node `realpath` 与 Python `commonpath` 双层包含性校验、预览产物经 CSP + 空 sandbox iframe、视频工程执行模型写的 React 前强制 `ask`、模板/BGM/浏览器/转写组件均随包且版本与锁钉死；剩余为低项（spec 走命令行、子进程继承全量 env、错误带 stderr、独立宿主上 `ensureBrowser` 可能下载）与一处查看器的界面自绘。
