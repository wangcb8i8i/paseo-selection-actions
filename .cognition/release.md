# npm 发布约束

对象：包 `selection-actions`，账号 `wangcb8i8i`。

- **2FA 只有安全密钥**：npm 2026 年起不再支持 Authenticator app（TOTP）；账号的 2FA 只有 security key（Touch ID / 实体密钥）。看到“需要 OTP”不要去翻验证器 app 或让用户加站点。
  - 翻案：npm 恢复 TOTP，或账号换成别的 2FA 方式。
- **发布必须有人在真实浏览器按指纹**：`npm publish` 遇 2FA 会打印 `https://www.npmjs.com/auth/cli/...` 并轮询等待，必须在能弹系统认证的浏览器里完成。Paseo 内置浏览器是无头 Chrome，出不了 Touch ID/WebAuthn；要 `open` 真实 Chrome。
  - 翻案：npm 支持非交互直发（automation/OIDC token），或 Paseo 浏览器能出平台认证器。
- **发布命令必须有 TTY**：无 TTY（管道、后台脚本）时 `npm publish` 直接 EOTP 退出，拿不到 authUrl。用 `expect` 或 `script` 包一层，见到 `Press ENTER` 回车，npm 会自己开浏览器；授权窗口约 120 秒，超时要重跑。
  - 翻案：npm CLI 给出可脚本化的非交互授权参数。
- **新包首发布先出占位版**：registry 先出现 `0.0.0-stage`（描述为 temporary placeholder，`latest` 指向它），约 1–2 分钟后自动落成正式版本。此时 `npm view` 只看得到 `0.0.0-stage` 不等失败，别急着重发。
  - 翻案：npm 取消 staged 占位机制。
- **`~/.npmrc` 里的令牌已失效**：`npm whoami` 返回 401。写操作不走它：要么 `npm login --auth-type=web`，要么用临时 `NPM_CONFIG_USERCONFIG` 指向另写的 npmrc（`.scratch/` 已 gitignore，用完删）。
  - 翻案：用户重新登录覆盖该文件后。
- **`npm stage` 命令需 npm ≥ 11.15**：本机默认 npm 11.6 没有 `stage` 子命令；要用只能 `npx npm@12 ...`。
  - 翻案：本机 npm 升级到 11.15+。
- **网络一律走本机代理**：直连 github.com / registry.npmjs.org 会 75 秒后超时（或 HTTP2 framing 错）。`git push`、`npm publish`、`curl` 前先 `export https_proxy=http://127.0.0.1:7890 http_proxy=http://127.0.0.1:7890 all_proxy=http://127.0.0.1:7890`。
  - 翻案：代理端口变更或直连恢复。
- **发版最短链路**：改 `package.json` version → commit + `git tag` + push（带代理）→ 写临时 npmrc 与 expect 包装的 `npm publish`（见上条 TTY 约束）→ 用户切真实 Chrome 按一次 Touch ID → `npm view` 确认非 `0.0.0-stage` 后删 `.scratch`。
  - 翻案：npm 支持无交互发布后。
