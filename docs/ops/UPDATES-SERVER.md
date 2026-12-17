# 更新源同步：服务器端校验器

2026-11-15 安全审查 #9：`deploy/sync-updates.sh` 以前运行待部署仓库里的 `deploy/validate-update-map.py`，同一个提交就能改掉「已发布的跳转地址不能删、不能改指向」这项检查。现在同步脚本只运行服务器上单独安装的校验器 `$HOME/nginx/bin/validate-update-map.py`（可用环境变量 `UPDATE_MAP_VALIDATOR` 改路径），文件不存在、是符号链接或放在更新仓库工作副本里都拒绝同步。

## 一次性安装（负责人在 nginx 主机上）

经跳板机 309 登录 nginx 主机后，从**已审阅过的**本仓库版本取校验器（不要从 tokenworks-updates 工作副本里复制）。umask 只在子 shell 里改，不要在登录 shell 里直接执行 `umask 077`：

```bash
mkdir -p ~/nginx/bin
# 在负责人机器上：scp deploy/validate-update-map.py deploy/sync-updates.sh <nginx 主机>:~/nginx/bin/.incoming/
( umask 022
  install -m 0644 ~/nginx/bin/.incoming/validate-update-map.py ~/nginx/bin/validate-update-map.py
  install -m 0755 ~/nginx/bin/.incoming/sync-updates.sh ~/nginx/bin/sync-updates.sh )
rm -rf ~/nginx/bin/.incoming
sha256sum ~/nginx/bin/validate-update-map.py ~/nginx/bin/sync-updates.sh   # 与本仓库同一提交的文件对照
```

装好后手动跑一次 `~/nginx/bin/sync-updates.sh`，日志里不应出现「缺少服务器端校验器」。cron 行不变（见 `deploy/sync-updates.sh` 开头）。

**顺序**：先装校验器，再换新的 `sync-updates.sh`；反过来新脚本会因找不到校验器而停止同步（不会部署任何东西，只是更新停住）。

## 以后更新校验器或同步脚本

`ci/release-desktop.sh` 发现 `deploy/` 下这两个文件有变化时，会带进 tokenworks-updates 并提示。服务器**不会**自动使用仓库里的新版本：按上面的步骤重新安装，并核对 sha256。

## 2026-11-25：夜间版跳转行与锁文件（0.2.205 审计 L4、L5）

`deploy/sync-updates.sh` 有两处改动，需要按上面「以后更新校验器或同步脚本」的办法重新装到服务器上才生效：

- 跳转表的行格式补上 `desktop/nightly`，与服务器端校验器一致。旧脚本不认这一类行：第一条夜间版跳转行进入仓库后，每次同步都会报「跳转表含不允许的行」并停止，正式版的更新也跟着停。**发第一个夜间版之前必须先换脚本。**
- 锁文件从 `/tmp/tokenworks-updates-sync.lock` 改到工作副本的上一级目录（默认 `~/nginx/.tokenworks-updates-sync.lock`，可用 `UPDATES_LOCK` 指定）。`/tmp` 下的固定文件名，别的本机用户可以预先占住让同步停住，或换成符号链接。换脚本后旧锁文件可以删掉。

## 2026-12-18：无头 Runtime 的更新源

Runtime 用自己的一对 Ed25519 密钥和 `static/runtime/` 下的清单，与桌面更新源分开（`tools/release/runtime-update-source.mjs` 写，`ci/release-runtime.sh` 调用）：

- 公开地址只有新域名这一个：`https://tokenworks.ustc.edu.cn/runtime/<渠道>/…`。nginx 把 `/runtime/` 内部改写到 `/claude/tokenworks-updates/runtime/`，包路径经同一张跳转表指向云盘。
- 清单：`static/runtime/<渠道>/latest-runtime-linux-x64.json` 与 `.sig`；校验文件 `static/runtime/<渠道>/<版本>/<包名>.sha256`。渠道只有 `stable` 和 `development`（测试包）。
- 密钥：负责人生成一对 Ed25519，私钥存钥匙串（`security find-generic-password -a tokenworks -s tokenworks-runtime-key -w`），公钥填进 `edition/publisher/runtime-updates.json` 的 `publicKey`（备用密钥填 `backupPublicKey`）。私钥不进仓库、不进 CI。
- 服务器：`deploy/sync-desktop-tw.sh` 多同步 `static/runtime/` 到 `~/nginx/static/tokenworks-runtime/`；`deploy/validate-update-map.py` 与两个同步脚本的行格式都认 `runtime/<渠道>/…`。**发第一个 Runtime 版本之前要先按上面的办法换服务器上的校验器与同步脚本**，并给 tokenworks.ustc.edu.cn 那台的 nginx 加 `/runtime/` 的 location（与 `/desktop/` 同样内部改写）。
- 核对：`node tools/release/verify-published-downloads.mjs ../tokenworks-updates --channels stable,development` 现在也核对 Runtime 的包与清单有效期。

## 定期核对已发布的下载与清单有效期

2026-11-28 审计 N2、N3。云盘分享直链按路径指向文件，Runner 的 rclone 凭据在发版后仍能改写 `TokenWorks/<版本>/`；`ci/release-desktop.sh` 只在发版那一刻核对一次。签名清单（更新清单、迁移清单、签名配置清单）都有 `expiresAt`，过期后客户端收不到更新、迁移提示消失、新装用户没有登录配置。`tools/release/verify-published-downloads.mjs` 把这两件事放在一起定期查：

```bash
git -C ../tokenworks-updates pull -q --ff-only origin main
node tools/release/verify-published-downloads.mjs ../tokenworks-updates                 # 全量：跳转核对 + 下载重算（约 2 GB）+ 有效期
node tools/release/verify-published-downloads.mjs ../tokenworks-updates --dry-run       # 只列要查的地址、期望值和来源，不联网
node tools/release/verify-published-downloads.mjs ../tokenworks-updates --no-download   # 只查有效期（默认剩不足 30 天报错，--days 可改）
```

- 查什么：跳转表里三个固定下载入口，加上 `static/desktop/stable/` 签名清单与 `stable-mac.yml`、`stable-linux.yml` 里当前正式版的安装包。期望的校验值取自签名清单（先用本仓库里的公钥验签，验不过的不用）、签名的迁移清单和 `static/` 下的 `.sha256`，几处对不上也报。每个公开地址先不跟随跳转请求一次，核对 nginx 实际 302 的目标与更新仓库的跳转表相同；每个云盘直链再完整下载一遍，边下边算 SHA-256／SHA-512，不落盘。只走 HTTPS，跳转到 http 直接算失败。
- 有效期：`static/desktop/stable/latest-*.json`、`static/stable/latest-migration.json`（状态为 `off` 时不计）、`content/v2/stable/latest.json`，以及 0.2.109 及更早客户端还在读的旧更新源清单。`--channels stable,development` 把内测渠道也算进去。
- 有任何问题时退出码为 1，问题逐条列在最后。下载内容不符时先别动云盘，按 [CICD.md](../official-desktop/CICD.md)「云盘上已发布的文件」处理；清单快到期就按各自的流程重签续期（迁移清单见 [MIGRATION-201.md](MIGRATION-201.md)）。
- 只用公开地址，不需要任何凭据。**不要放进 CI，也不要在装着 rclone 远端 `ustcpan` 的 Runner 上跑**：被核对的正是这些凭据能改写的东西，同一台机器自己查自己没有意义。

建议每周跑一次全量，二选一：

- 负责人的 Mac：用 launchd 或 `crontab -e` 每周一早上跑一次，输出写到日志，退出码非 0 时用 `osascript -e 'display notification …'` 提醒。例如：

  ```bash
  0 9 * * 1 cd <本仓库检出> && git -C ../tokenworks-updates pull -q --ff-only origin main && node tools/release/verify-published-downloads.mjs ../tokenworks-updates >> ~/Library/Logs/tokenworks-verify.log 2>&1 || osascript -e 'display notification "已发布的下载或签名清单有问题，看 ~/Library/Logs/tokenworks-verify.log" with title "词元工坊"'
  ```

- nginx 主机：用同步脚本已有的只读工作副本（`~/nginx/tokenworks-updates`）和本仓库一份已审阅的检出，cron 每周跑一次，日志放 `~/nginx/logs/`。这台机器能直接访问校内云盘，下载更快；它没有 rclone 凭据。要有人看日志或接告警，否则等于没跑。

2026-11-28 第一次在仓库上 `--no-download` 运行：`static/stable/latest-migration.json` 于 2026-12-22 到期（剩 23 天），要在此之前按 MIGRATION-201.md 续签。（已随 0.3.2 续签，新到期日 2027-01-14；2026-12-16 补记。）

## 2026-11-30：新底座更新源迁到 tokenworks.ustc.edu.cn（0.2.206 起）

负责人 2026-11-30 决定：0.2.206 起桌面客户端从 `https://tokenworks.ustc.edu.cn/desktop` 取更新（`edition/publisher/desktop-updates.json` 的 `baseURL`）。**旧地址不跳转、不下线**：`id.ustc.edu.cn/tokenworks/desktop/`、`/tokenworks/updates/`、`/tokenworks/download/`、`/doc/claude/tokenworks-updates/` 照旧服务 0.2.205 及更早的客户端。两个域名并行发布同一个版本。

### 为什么要两份清单

签名清单里写的是绝对地址，客户端只接受与清单同前缀的安装包（`software-update-protocol.mjs` 的 `untrusted-artifact`：同源，且路径在 `<baseURL>/<渠道>/` 下）。所以同一个版本要签两份清单，只差地址前缀：

| 读的客户端 | 清单在更新仓库的位置 | 公开地址 | 清单里的安装包地址 |
| --- | --- | --- | --- |
| 0.2.201–0.2.205 | `static/desktop/<渠道>/latest-*.json`（不变） | `https://id.ustc.edu.cn/tokenworks/desktop/<渠道>/` | `https://id.ustc.edu.cn/tokenworks/desktop/…` |
| 0.2.206 起 | `static/desktop-tw/<渠道>/latest-*.json`（新增，只放签名清单与 `.sig`） | `https://tokenworks.ustc.edu.cn/desktop/<渠道>/` | `https://tokenworks.ustc.edu.cn/desktop/…` |

两份清单除地址外逐字段相同（版本、文件名、字节数、SHA-256/512、`publishedAt`、`expiresAt`），用同一把私钥签。其余文件两边共用：`.sha256`、`mac-arm64/stable-mac.yml`、`linux-x64/stable-linux.yml`（yml 里是相对地址，对两个域名都成立），以及跳转表 `nginx/tokenworks-updates-map.conf`（安装包、zip、blockmap 一律 302 到科大云盘，两边同一张表）。这与 2026-10 `/doc/claude` 与 `/tokenworks/updates` 两套 Windows 清单的做法相同（DEPLOY-RUNBOOK §7.5）。

0.2.205 的客户端从 id 升到 0.2.206；装上 0.2.206 以后就只读 tokenworks.ustc.edu.cn。id 上的新底座源要一直发布到 0.2.205 及更早的客户端基本消失为止（看日活里的版本分布再定），在那之前每次发版两边都写。阈值已由负责人定（2026-12-16：0.2.201–0.2.205 连续两周每天少于 50 人），写在 [MIGRATION-201.md](MIGRATION-201.md)「什么时候整体下线」。之后改为单写：`tools/release/desktop-update-source.mjs` 去掉 id 那一份，`ci/release-desktop.sh` 不再写 `static/desktop/`；id 上已发布的清单保留原样（同步只增不删），0.2.205 及更早的客户端仍能升到最后一次双写的版本。

### 发版工具（本仓库）

- `edition/publisher/desktop-updates.json`：`baseURL` 改为 `https://tokenworks.ustc.edu.cn/desktop`。构建（`ci/build-desktop-release.{sh,ps1}`、`tools/build/build-campus.mjs`）都从这里读，0.2.206 的安装包因此内置新地址。
- `tools/release/desktop-update-source.mjs`：`windows`、`linux`、`mac` 三种模式各写两份清单——`static/desktop/` 用 id 前缀、`static/desktop-tw/` 用新前缀——并分别用客户端自己的校验（`verifiedSoftwareRelease`）核对：两种客户端都必须接受各自那份。新增 `mirror` 模式：读 `static/desktop/<渠道>/` 里已发布的签名清单，验签后只换地址前缀、重签写进 `static/desktop-tw/`，用于上线前把 0.2.205 补到新域名（之后的发版不用它）。
- `ci/release-desktop.sh`：调用方式不变；注释和提示改成两个地址；把新的同步脚本 `deploy/sync-desktop-tw.sh` 与现有两个部署文件一起带进更新仓库。
- `tools/release/verify-published-downloads.mjs`：同时核对 `static/desktop-tw/`：验签、地址都在新前缀下、与 id 那份逐字段一致；新域名上的公开地址同样先不跟随跳转取一次，核对 302 目标与跳转表一致；有效期也一起查。

### 服务器（tokenworks.ustc.edu.cn，ssh 别名 `tw`，`/root/nginx`）

> 2026-12-07 起 tw 禁止 root 登录，登录用户是 `ubuntu`。下面的操作都先 `sudo -i`（要 ubuntu 的口令）。同步脚本仍由 root 的 crontab 运行，不受影响。

不新增容器，只加静态文件、跳转表和一个定时同步，全部经现有 docker compose 里的 nginx：

1. 部署密钥：在 tw 上生成 `/root/.ssh/tokenworks-updates-deploy`（ed25519，无口令），**负责人**把公钥加到 tokenworks-updates 的「部署密钥」（不勾写权限）。用它克隆到 `/root/nginx/tokenworks-updates`。
2. 校验器与同步脚本：从本仓库已审阅的提交装到 `/root/nginx/bin/validate-update-map.py` 与 `/root/nginx/bin/sync-desktop-tw.sh`（与 id 主机同样的规矩：校验器不从更新仓库工作副本里取）。
3. `sync-desktop-tw.sh` 做的事（与 `deploy/sync-updates.sh` 同样的顺序和检查，只处理桌面更新源）：
   - 拉 main；跳转表先过服务器端校验器（不许删、不许改指向已发布地址）和逐行格式检查；JSON、XML、`.sig` 格式检查；
   - `static/desktop-tw/` 里每份清单的 `url`、`sha256Url` 都必须在 `https://tokenworks.ustc.edu.cn/desktop/<渠道>/` 下，且 `static/desktop/` 里有同名清单；不符整次不同步；
   - 先放 `static/desktop/` 下的 `.sha256` 等文件（不含 yml 和签名清单，只增不删）→ 换跳转表，`nginx -t` 与 reload 都通过才保留，否则恢复旧表 → 最后放 yml 和 `static/desktop-tw/` 的签名清单（`.sig` 紧挨着清单替换）。id 前缀的签名清单不放到这台机器上。同步状态记在 `/root/nginx/.tokenworks-desktop-deployed`，不在对外目录里。
   - 目标目录 `/root/nginx/static/tokenworks-desktop/`（容器内 `/usr/share/nginx/html/tokenworks-desktop/`），跳转表 `/root/nginx/conf.d/tokenworks-updates-map.conf`，另加 `conf.d/05-map-hash-bucket.conf`（`map_hash_bucket_size 256;`）。
   - root 的 crontab 每分钟跑一次，日志 `/root/nginx/logs/tokenworks-desktop-sync.log`。
4. `conf.d/30-tokenworks.conf`（源文件在 tokenworks-mobile `server/login-setup/tokenworks.ustc.edu.cn.nginx.conf`，两边一起改）加：

   ```nginx
   location ^~ /desktop/ {
       rewrite ^/desktop/(.*)$ /claude/tokenworks-updates/desktop/$1 last;
   }
   # 跳转表按这个内部路径匹配（与 id 主机相同的键），外面不能直接访问。
   location ^~ /claude/tokenworks-updates/desktop/ {
       internal;
       if ($tokenworks_update_redirect) { return 302 $tokenworks_update_redirect; }
       alias /usr/share/nginx/html/tokenworks-desktop/;
       add_header Cache-Control "no-cache" always;
       add_header Strict-Transport-Security "max-age=31536000" always;
   }
   ```

   改前备份 `conf.d/30-tokenworks.conf.bak-<时间>`；`docker exec nginx nginx -t` 通过后 `docker exec nginx nginx -s reload`。
5. 上线顺序：先部署（此时 `desktop-tw/` 为空，新地址的清单 404，属正常）→ 负责人用 `mirror` 把 0.2.205 签到 `static/desktop-tw/` 并推送更新仓库 → 外部核对两个域名 → 0.2.206 用 `ci/release-desktop.sh` 发布，两边同时生效。

### 核对（校外网络）

```bash
for B in https://id.ustc.edu.cn/tokenworks/desktop/stable https://tokenworks.ustc.edu.cn/desktop/stable; do
  for t in windows-amd64 linux-x64 darwin-arm64; do
    curl -fsS $B/latest-$t.json | python3 -c 'import json,sys; d=json.load(sys.stdin); a=d["artifacts"][0]; print(d["version"], a["sha256"][:12], a["url"])' || echo "$B $t 无"
  done
  curl -fsS $B/mac-arm64/stable-mac.yml | head -1
  curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' $B/0.2.205/TokenWorks-0.2.205-win-x64.exe
done
node tools/release/verify-published-downloads.mjs ../tokenworks-updates --no-download
```

两边版本与校验值相同，地址各在自己的域名下；安装包都是 302 到同一个云盘直链。`/claude/tokenworks-updates/…` 在 tokenworks.ustc.edu.cn 上直接访问应为 404。0.2.205 客户端继续从 id 收到 0.2.206（客户端日志里清单地址是 id）。

### 以后每次发版

`ci/release-desktop.sh <版本>` 照旧运行，不用多做什么：它调用 `tools/release/desktop-update-source.mjs`，同一次提交里写好 id 与新域名两份签名清单（共用 `.sha256`、yml 和跳转表），推送后两台服务器各自在一分钟内同步。推送后按上面「核对」查两个地址版本一致。签名清单续期（90 天）同样是重新发布当前版本，两份一起续。`deploy/sync-desktop-tw.sh` 或校验器有改动时，`ci/release-desktop.sh` 会提示，按本节第 2 步在 tw 上重装。

### 回退

新域名出问题时：0.2.206 及以后的客户端收不到更新，但不影响使用；旧客户端不受影响。修好服务器即可，不需要改 id。若要整个撤回，0.2.207 把 `baseURL` 改回 id 并照旧两边发布（0.2.206 客户端仍读新域名，所以新域名的源至少要保留到 0.2.206 用户都升走）。
