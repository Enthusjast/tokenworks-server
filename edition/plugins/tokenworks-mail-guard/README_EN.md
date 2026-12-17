# @ustc/tokenworks-mail-guard

[中文](README.md)

The school edition's part of the mail assistant (`@eduwork/dsh-mail`): send confirmation and school-mail checks, school mailbox defaults, and the Settings → Mail assistant page.

Since 0.3.3 this is one plugin made from two: `tokenworks-mail-guard` (send confirmation) and `tokenworks-mail-defaults` (school mailbox defaults). It keeps the id and package name `tokenworks-mail-guard`.

## Kept apart at run time

The two were separate plugins so that the send confirmation could not be held back by the sign-in service (`oidcAccounts`) or the settings service (`settings`). `lib/index.js` keeps that:

- The plugin requires no service (`inject` is empty), so a missing or failing service does not stop it from activating.
- The send confirmation and school-mail checks (`lib/guard.js`) register first and read `settings` and `oidcAccounts` through optional injection. Without settings every mail tool is refused, without the send switch the confirmation is still shown, and a sign-in state that cannot be read counts as signed out: a missing service blocks, it never allows.
- The school mailbox defaults (`lib/defaults.js`) run inside `ctx.inject(['settings', 'oidcAccounts'], …)`, only while both services are there; an error there only logs a line.

`test/independence.test.mjs` checks these points.

## Send confirmation and school-mail checks (`lib/guard.js`)

Runs in the Host only.

- Every `mail_send` asks for confirmation, including under Full Access.
- The confirmation lists the recipients, Cc, Bcc, subject, attachments and the body; a body over 2000 characters shows its first 1500 and last 500 characters and states how much is left out. The upstream prompt does not show the body. The body only appears in the prompt; the `reason` written to the session log keeps the fields and the body length.
- Each to/cc/bcc entry must be a single address: entries with commas, semicolons, angle brackets, quotes, parentheses, colons, backslashes or spaces are refused so the model splits them. Upstream only checks for `@`, so `"a@x, b@y"` would reach two recipients while the prompt shows one line.
- Adds a system prompt section correcting upstream's "Full Access proceeds without a prompt".
- Before an attachment is saved, writes a `.gitignore` containing `*` into the workspace `.dsh-mail-assistant/` so `git add -A` does not pick attachments up. Skipped when that path is a symlink or not a directory.
- The built-in mail assistant is for school mail only: when the address is not `@ustc.edu.cn` / `@mail.ustc.edu.cn`, the IMAP or SMTP host is not `mail.ustc.edu.cn`, or the settings cannot be read, all five mail tools are refused.
- With no school account signed in (dsh-oidc's `oidcAccounts.status` is not `connected`, or cannot be read), all five mail tools are refused with a request to sign in with USTC unified identity authentication first. This covers the case where one person signs out and the next picks "Use a personal model": the previous person's mail app password is still stored, and this keeps it from being used to read mail. The sign-in entry is the `profileId` setting, `ustc` by default.
- The mail assistant's new-mail reminders (off by default) check the inbox read-only on a timer, outside the tools. Before each check they fire `dsh-mail/reminder-check`; this plugin answers with the same two checks above, so without school mail or a signed-in school account that check is skipped: no mailbox connection, no notification.

How it works: it registers a `tools/pre-execute` listener with `prepend`, so it sees the mail assistant's own decision first. Deny and cancel pass through unchanged; anything else becomes a confirmation with a body preview. The mail assistant's "Allow the agent to send mail" switch still applies.

Remove the send confirmation (`lib/guard.js`) once the upstream prompt shows the body and also asks under Full Access.

## School mailbox defaults and the settings page (`lib/defaults.js`, `src/client.ts`)

- Server and ports come from the `dsh-mail-assistant` patch in `edition/distribution.json`: `mail.ustc.edu.cn`, IMAP 993 and SMTP 465, both implicit TLS. Older installs keep empty servers in the user layer (the upstream page in 0.2.105 wrote them there), so each empty server is filled in and a host the user set is kept. The mail row activates after this plugin, so startup checks every second for up to two minutes until it appears; sign-in and opening Settings → Mail assistant fill them too. 0.2.106 only looked once at startup, so upgraded installs kept empty servers and could not connect even with a saved password.
- After the school sign-in, an empty mail address is filled from the `email` of the sign-in: from the ID Token for gateway sign-in, and from OIDC UserInfo, fetched with the access token, for identity-only sign-in such as USTC's (`userinfoUrl`, default `https://id.ustc.edu.cn/oidc/userinfo`). Only `@ustc.edu.cn` and `@mail.ustc.edu.cn` are accepted, never when `email_verified` is false, and an address the user entered is never replaced. Tokens and responses are not stored or logged.
- Allow the agent to read mail is on by default: at startup it is turned on unless the user has set it. The settings page also turns it on the first time it opens; after that the user's choice stands. Sending stays off by default.
- The page accepts only school addresses and shows a notice when the address is missing or not a school one; tool calls are blocked as described in the previous section. The switches save without entering the busy state, so the buttons do not flicker.

The user only pastes a client-specific password in Settings → Mail assistant. See section 12 of the user guide.

It also replaces Settings → Mail assistant with its own page (`src/client.ts`, same id as the dsh-mail page, `priority: -1` so it shadows that page; a core patch dedupes the settings navigation by id): the school address, the client password with the steps to create it, the agent read/send switches and a "New mail reminders" switch (dsh-mail `notifyEnabled`, off by default; cannot be turned on while reading is off), always shown, with a note that they take effect once a client password is saved. Servers are not shown.

The school mail constants (servers, ports, address format, settings namespace) live only in `lib/school-mail.js`, shared by all three parts; `tools/test/school-mail-constants.test.mjs` checks them against the mail assistant preset in `edition/distribution.json`.

```bash
node --test test/*.test.mjs
```
