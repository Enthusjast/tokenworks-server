# @ustc/tokenworks-mail-guard

[English](README_EN.md)

邮件助手（`@eduwork/dsh-mail`）的学校版部分：发信确认与学校邮箱拦截，学校邮箱预设，以及「设置 → 邮件助手」页面。

0.3.3 起由原来的两个插件合成：`tokenworks-mail-guard`（发信确认）和 `tokenworks-mail-defaults`（学校邮箱预设）。插件 id 和包名沿用 `tokenworks-mail-guard`。

## 互不拖累

当初分成两个插件，是为了发信确认不被登录服务（`oidcAccounts`）或设置服务（`settings`）拖累。合并后由 `lib/index.js` 的注入方式保证：

- 插件本身不声明必需服务（`inject` 为空），这些服务缺席或出错都不妨碍它激活。
- 发信确认与学校邮箱拦截（`lib/guard.js`）最先注册，只用可选注入读 `settings`、`oidcAccounts`。读不到设置时邮件工具一律拒绝，读不到「允许发信」开关时照样弹确认，查不到登录状态按没登录处理：缺了服务是拦下，不是放行。
- 学校邮箱预设（`lib/defaults.js`）放在 `ctx.inject(['settings', 'oidcAccounts'], …)` 的回调里，两个服务都在才运行；它出错只记一条日志。

`test/independence.test.mjs` 核对以上几点。

## 发信确认与学校邮箱拦截（`lib/guard.js`）

只在 Host 端运行。

- 每次 `mail_send` 都要求逐次确认，包括「完全访问」权限。
- 确认说明里列出收件人、抄送、密送、主题、附件和正文；正文超过 2000 字时显示开头 1500 字和结尾 500 字，并写明中间省略了多少。上游的确认框不显示正文。正文只出现在确认框里，写进会话日志的 `reason` 只有字段和正文字数。
- 收件人每个数组元素只能是一个地址：含逗号、分号、尖括号、引号、圆括号、冒号、反斜杠或空格的直接拒绝，让模型拆开再发。上游只检查有没有 `@`，`"a@x, b@y"` 会被拆成两个收件人，确认框里却只是一行。
- 追加一段系统提示，更正上游「完全访问不再弹窗」的说法。
- 下载附件前在工作区 `.dsh-mail-assistant/` 放一个只含 `*` 的 `.gitignore`，避免附件被 `git add -A` 一起提交。该目录是符号链接或不是目录时不写。
- 内置邮件助手只用于学校邮箱：邮箱不是 `@ustc.edu.cn` / `@mail.ustc.edu.cn`、IMAP 或 SMTP 服务器不是 `mail.ustc.edu.cn`，或读不到设置时，五个邮件工具都直接拒绝。
- 没有登录学校账号时（dsh-oidc 的 `oidcAccounts.status` 不是 `connected`，或者查不到），五个邮件工具都直接拒绝，提示先用统一身份认证登录。例如前一个人退出登录、后一个人选「使用个人模型」时，前一个人的邮箱授权码还在，这一条保证读不了信。账号对应的登录条目由配置 `profileId` 指定，默认 `ustc`。
- 邮件助手的「新邮件提醒」（默认关闭）定时只读检查收件箱，不经过工具。它每次检查前触发 `dsh-mail/reminder-check`，本插件用上面两条同样的判断回答：不是学校邮箱或没有登录学校账号时这一轮暂停，不连邮箱、不弹提醒。

实现方式：以 `prepend` 注册 `tools/pre-execute` 监听器，先拿到邮件助手自己的判断。拒绝或取消照旧返回，其余一律改为带正文预览的确认。邮件助手的「允许 Agent 发信」开关仍然生效。

上游确认框加入正文、完全访问下也确认之后，删掉发信确认这一块（`lib/guard.js`）。

## 学校邮箱预设与设置页（`lib/defaults.js`、`src/client.ts`）

- 服务器、端口：`mail.ustc.edu.cn`，IMAP 993、SMTP 465，均为隐式 TLS。新安装由 `edition/distribution.json` 的补丁预填；旧安装（0.2.105 的上游设置页把空服务器写进了用户层）哪个服务器空着就补哪个，用户填过的不动。邮件助手那一行比本插件晚激活，启动后每秒查一次，等它出现再补，最多等两分钟；登录成功时、打开「设置 → 邮件助手」时也会补。0.2.106 只在启动瞬间查一次，升级上来的用户服务器一直空着，存了密码也连不上。
- 登录学校账户后，如果邮件助手的「邮箱地址」还空着，用登录信息里的 `email` 填上：网关登录取 ID Token，科大这种纯身份登录带访问令牌读 OIDC UserInfo（`userinfoUrl`，默认 `https://id.ustc.edu.cn/oidc/userinfo`）。只接受 `@ustc.edu.cn` 和 `@mail.ustc.edu.cn`，`email_verified` 为 false 时不用，不覆盖用户自己填的地址。令牌和返回内容不落盘、不写日志。
- 「允许 Agent 读取邮件」默认打开：启动时，用户自己没改过这个开关就补成打开，改过的不动。发信仍默认关闭。

- 「设置 → 邮件助手」换成本插件的页面（`src/client.ts`，与 dsh-mail 的页面同 id、`priority: -1` 遮住上游页；设置导航由核心补丁按 id 去重，只出现一个入口）：显示学校邮箱，填写客户端专用密码，可展开生成步骤；下面常驻开放给 Agent 的读信、发信开关和「新邮件提醒」开关（dsh-mail 的 `notifyEnabled`，默认关闭；读信关着时不能打开），没保存专用密码时说明里提示要先保存。读信第一次打开本页时补成打开，之后以用户选择为准；开关不进入保存状态。只接受学校邮箱，没有邮箱或不是学校邮箱时页面顶部提示（工具拦截见上一节）。服务器不在页面上展示。控件用 DSH 共享组件，行样式与「通用设置」一致。

学校邮箱的常量（服务器、端口、邮箱格式、设置命名空间）只在 `lib/school-mail.js` 一份，三块共用；`tools/test/school-mail-constants.test.mjs` 核对它与 `edition/distribution.json` 给邮件助手的预设一致。

```bash
node --test test/*.test.mjs
```
