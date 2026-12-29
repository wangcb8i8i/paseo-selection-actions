# 项目规约

- 提交与推送的权限分开：agent 可以自行 `git commit`；但 `git push`（包括推送 `v<version>` tag）必须等用户的明确命令，未获命令前不推送、不打 tag，也不提前升版本。收到推送命令后，再按下面的规则递增版本并提交（可单独补一个版本提交，与本批改动一起推送）。
- 每次推送前必须递增 `package.json` 的 `version`（`npm version patch|minor --no-git-tag-version` 会同步锁文件），版本改动与代码同批提交、一起推送。
- 版本号递增规范（当前处于 0.x，破坏性变更也只升 minor，不升 major）：
  - `minor`：新增功能，或用户可感知的行为变更/移除。
  - `patch`：缺陷修复、文案与默认值微调、文档与 CI 等不改变既有行为的改动。
  - 每次推送递增一次、只进一位：同一批改动含多个 commit 时在 push 前统一递增一次；纯文档/CI/chore 的推送也升 patch。
- 每个版本都要出现在 GitHub Release：每次推送时打并推送 `v<version>` tag（`git tag v<version>` 后 `git push origin v<version>`），由 `build-plugin-zip` 工作流自动创建 Release（挂 `selection-actions-<version>.zip`）；tag 必须等于 `v<package.json version>`，不一致 CI 会失败。工作流不再发布 npm 包。
- 回填旧版本：Actions → build-plugin-zip → Run workflow，`tag` 填已存在的 tag 名；补建 GitHub Release 与 zip 附件；没有 tag 的历史版本需先补 tag。

# 回复里的 ```ui 块（第三方 genui 插件，改不了它）

- 语法是自研 JS 子集而非 JS：字符串/模板转义只认 `\n \t \r \\ \" \' \$ \uXXXX` 与反引号；`\s`、`\[`、`\]` 都会报 unknown escape。不要在 ui 字符串里写正则字面量，反斜杠必须写两份（正则的 `\s` 写成 `\\s`、`\[` 写成 `\\[`）；提到 `[genui]` 就写纯文本，别写 `\[genui\]`。
- 字符串里不能出现未转义的 ASCII 双引号 `"`——它直接结束这个字符串，后面的中文字符会被当成代码报 `unexpected character`。中文里要强调词句，用直角引号「」或全角引号“”，绝不用 ASCII `"`；确实要引号内容就写 `\"`。
- 多行表达式/数组用括号包住；模板字符串不跨行；不写正则字面量。
- 违反任一条，整个 ```ui 块不渲染，回合结束后还会被 `[genui]` 报错消息打回重发，白耗一个回合。
- 发送前的自查：在 ```ui 代码里找每一个 `"`，确认它只出现在字符串的起止位置（成对且成列），字符串内部没有裸 `"`。
