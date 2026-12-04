# 上游同步

- 上游：<https://github.com/ayghri/i-have-adhd>（MIT，作者 Ayoub G.）
- 当前基线：v0.4.1，commit `08ef2113990e2578f5f3097763211f0d53dc0f87`
- 同步对象：`skills/i-have-adhd/SKILL.md`、`LICENSE`
- 版本镜像：`vendor/i-have-adhd/UPSTREAM.json`（由脚本从上游 `.claude-plugin/plugin.json` 读取）
- 安全边界：**只复制文件，绝不执行上游的 hooks / extensions / scripts，也不运行上游的 npm install。**

## 本地流程

1. `npm run sync:check` — 比较远端 HEAD 与 `UPSTREAM.json`；落后时非零退出并打印最新 SHA 与版本。
2. `npm run sync` — 浅 clone 上游，复制 `SKILL.md` 与 `LICENSE`，更新 `UPSTREAM.json` 与下方同步记录。
3. 若上游版本变化，把 `package.json` 的 `version` 改成同一版本。
4. `npm run verify && npm test` — 校验 vendor 与发布副本一致、版本同步、规则锚点仍在。
5. 人工复核 `git diff vendor/i-have-adhd/SKILL.md`，确认规则变化没有让 dsh 适配层失效。

## CI

`.github/workflows/sync-upstream.yml`：

- 触发：每周一 `23 2 * * 1`（UTC）与手动 `workflow_dispatch`。
- 上游有新 commit 时：复制 vendor → `npm run verify && npm test` → 创建分支 `sync/upstream-<shortsha>` → 开 PR（标签 `upstream-sync`）。
- 已存在同 SHA 的开放 PR 时跳过。
- 上游不可达时 job 失败，不静默跳过。
- CI 不执行上游代码。

## 人工适配清单

1. 规则正文若有变化，确认 `index.js` 的 `renderSectionText` / `createReminderMessage` 前缀仍适用。
2. 上游若改 flag 路径或宿主名，只更新 `index.js` 的 `FLAG_NAME` 与文档；不写死 `~/.claude`。
3. 上游版本变化时，`package.json` 必须同步，否则 `npm run verify` 失败。
4. 不复制上游 `hooks/`、`extensions/`、`scripts/`。

## 同步记录

- 2026-12-04 — 初始导入上游 v0.4.1（`08ef211`）
