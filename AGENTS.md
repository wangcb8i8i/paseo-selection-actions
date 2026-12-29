# 项目规约

- 提交与推送的权限分开：agent 可以自行 `git commit`；但 `git push`（包括推送 `v<version>` tag）必须等用户的明确命令，未获命令前不推送、不打 tag，也不提前升版本。收到推送命令后，再按下面的规则递增版本并提交（可单独补一个版本提交，与本批改动一起推送）。
- 每次推送前必须递增 `package.json` 的 `version`（`npm version patch|minor --no-git-tag-version` 会同步锁文件），版本改动与代码同批提交、一起推送。
- 版本号递增规范（当前处于 0.x，破坏性变更也只升 minor，不升 major）：
  - `minor`：新增功能，或用户可感知的行为变更/移除。
  - `patch`：缺陷修复、文案与默认值微调、文档与 CI 等不改变既有行为的改动。
  - 每次推送递增一次、只进一位：同一批改动含多个 commit 时在 push 前统一递增一次；纯文档/CI/chore 的推送也升 patch。
- 每个版本都要出现在 GitHub Release：每次推送时打并推送 `v<version>` tag（`git tag v<version>` 后 `git push origin v<version>`），由 `build-plugin-zip` 工作流自动创建 Release（挂 `selection-actions-<version>.zip`）；tag 必须等于 `v<package.json version>`，不一致 CI 会失败。工作流不再发布 npm 包。
- 回填旧版本：Actions → build-plugin-zip → Run workflow，`tag` 填已存在的 tag 名；补建 GitHub Release 与 zip 附件；没有 tag 的历史版本需先补 tag。
