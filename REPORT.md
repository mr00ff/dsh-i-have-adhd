# dsh-i-have-adhd 第一版验收报告

- 日期：2026-12-04
- 上游基线：<https://github.com/ayghri/i-have-adhd>，MIT，v0.4.1，commit `08ef2113990e2578f5f3097763211f0d53dc0f87`
- 宿主：dsh 0.2.2-rc.5，profile `bots`
- 结果：**验收项全部通过**；未推 GitHub、未发 npm、未改动上游目录、未执行任何上游可执行资产。

## 1. 交付物清单

全部位于 `/home/qwe/code/dsh-plugin/dsh-i-have-adhd/`（`git init` 完成，未 commit）。

| 文件 | 作用 |
| --- | --- |
| `index.js` | 唯一入口（纯 JS，无编译）。skill provider、section 注入、会话状态机、pre-step 开关、轮末 reminder |
| `package.json` | `name: dsh-i-have-adhd`，`version: 0.4.1`，`type: module`，`main: index.js`，`dsh.bundle.patch`，测试/校验脚本 |
| `package-lock.json` | 依赖锁（`yaml@^2.4.2`） |
| `cordis.patch.yml` | bundle 插入项：`id: i-have-adhd` / `name: dsh-i-have-adhd` |
| `skills/i-have-adhd/SKILL.md` | 发布副本，与 vendor 逐字节一致 |
| `vendor/i-have-adhd/SKILL.md` | 上游原文（142 行规则，逐字保留） |
| `vendor/i-have-adhd/LICENSE` | 上游 MIT 许可证 |
| `vendor/i-have-adhd/UPSTREAM.json` | repo / commit / version / license / author / syncedAt |
| `scripts/sync-upstream.mjs` | 上游同步：`--check`（`git ls-remote`）与默认同步（浅 clone，只复制资产）；`--pr-body` 生成 PR 正文 |
| `scripts/verify.mjs` | 一致性校验：vendor↔发布副本逐字节、版本同步、规则锚点、patch 可解析、provider 行为 |
| `scripts/version-sync.mjs` | `package.json.version` 与 `UPSTREAM.json.version` 比对 |
| `test/behavior.test.mjs` | 23 个 `node --test` 行为测试 |
| `SYNC.md` | 同步机制、安全边界、人工适配清单、同步记录 |
| `CONTEXT.md` | 7 条 ADR、与上游差异表、已知限制 |
| `README.md` | 安装/卸载、用法、配置字段、行为细节、开发命令 |
| `LICENSE` | 适配代码 MIT + 上游版权声明 |
| `.github/workflows/sync-upstream.yml` | 每周一 `23 2 * * 1` UTC + 手动触发的同步 PR 工作流 |
| `.gitignore` | `node_modules/`、`*.log`、`.DS_Store` |

## 2. 测试与校验（实际输出）

```
$ npm test          # node --test
ℹ tests 23
ℹ pass 23
ℹ fail 0

$ npm run verify
ok: vendor 一致、版本同步、patch 可解析、provider 正常

$ npm run version:check
ok: version 0.4.1

$ npm run sync:check
ok: 已是最新 08ef2113990e2578f5f3097763211f0d53dc0f87
```

覆盖点：

- frontmatter 解析（正常、未闭合、打包文件字段）
- provider：唯一技能、rank 600、`modelInvocable:false` / `userInvocable:true`、`get` 返回去 frontmatter 正文
- flag：不存在即 off；存在即 always-on；legacy 只读兼容
- 会话基线锁定：flag 变化不影响已有会话，只影响新会话
- 短语：`stop adhd mode` 整句精确、大小写不敏感、去尾部标点；裸 `normal mode` 不生效；`/i-have-adhd`、`@i-have-adhd`、`$i-have-adhd` 识别
- 宿主调用标记 `source.kind === 'skill-invocation'` 识别
- reminder：开启带全文、关闭只发一句、同轮只发一次
- 配置与路径：默认启用、`flagPath` 覆盖、路径不落在 `~/.claude`
- apply mock：注册 provider、section order 51、pre-step 开关与 reminder 去重、`enabled:false` 完全不注册
- vendor 与发布副本逐字节一致、版本与上游一致

## 3. 安装 / 卸载验证

### bots profile（保留安装）

```
$ dsh plugin --profile bots add /home/qwe/code/dsh-plugin/dsh-i-have-adhd
```

- `~/.dsh/profiles/bots/package.json` dependencies 出现：
  `"dsh-i-have-adhd": "link:/home/qwe/code/dsh-plugin/dsh-i-have-adhd"`
- `dsh.profile.bundles` 末尾自动加入 `dsh-i-have-adhd`（reconcile 生效，无需手改）
- `~/.dsh/profiles/bots/cordis.patch.yml` 与安装前备份一致（插件自带 patch，未污染 profile 补丁）
- `dsh --profile bots --dump-config` 可见：

```
# == dsh-i-have-adhd
- id: i-have-adhd
  name: dsh-i-have-adhd
```

- `dsh --profile bots --no-open --port 0` 短启动成功（打印 `dsh web: http://127.0.0.1:...`，exit 0），说明插件树加载无致命错误。

### headless 临时 profile（运行时注入实测，已卸载并恢复）

用临时 profile + 本地假 LLM 服务器抓取真实请求体，7 条请求，结论：

1. **always-on 注入**：system 消息含 `ADHD MODE ACTIVE` 与规则全文（约 9505 字符）。
2. **stop 短语 + 缓存保护**：resume 后发送 `stop adhd mode`，system 规则文本保持不变（基线锁定），messages 追加 `<system-reminder> ADHD mode is OFF ...`。
3. **skill provider 生效**：关闭 legacy flag 后发送 `/i-have-adhd`，请求含 `<skill_content name="i-have-adhd">`，并追加含全文的 `ADHD MODE ACTIVE for this session` reminder；system 段无规则（符合基线 off 设计）。

结束后：headless profile 已 `remove` 插件，`package.json` 与 `cordis.patch.yml` 恢复原状；本次产生的 3 个测试 session 目录已删除；假服务器已停止。

## 4. 与上游的差异

| 项 | 上游（Claude Code） | 本插件（dsh） |
| --- | --- | --- |
| 注入方式 | `SessionStart` hook 输出全文 | `systemPrompt.section`，order 51 |
| 调用方式 | `/i-have-adhd` 加载 skill | Skill provider（rank 600，仅用户可调用）+ pre-step 识别 |
| 默认状态 | 关闭 | 关闭 |
| 常驻开关 | `~/.claude/.i-have-adhd-always` | `<profileDir>/i-have-adhd/.i-have-adhd-always`（或 `$DSH_HOME/i-have-adhd/`）；legacy 只读兼容 |
| 失活短语 | `stop adhd mode` / `normal mode` | 仅 `stop adhd mode`；`normal mode` 归 ponytail |
| 会话内开启 | skill 注入一次 | 开启整个会话，轮末 reminder 携带全文 |
| 缓存策略 | 无（每次会话重启注入） | 会话基线锁定 + 轮末增量通知（ADR-0012） |
| 子代理 | 依赖宿主 SessionStart | 宿主级 section，always-on 时子代理自动可见 |
| 可执行资产 | hooks / extensions / scripts | 无；只读 Markdown |
| 版本 | 0.4.1 | 0.4.1（镜像上游） |

规则正文没有改写。上游正文里仍写着 `"stop adhd mode" or "normal mode"`，按任务要求逐字保留，dsh 侧不监听 `normal mode`，这是**已知且有意的差异**（见 `CONTEXT.md` ADR-4）。

## 5. 未验证项（如实列出）

1. **真实浏览器 UI 未手动操作**：没有在 web UI 里点开 skill 菜单、进行多轮对话。运行时注入是通过 headless 抓取真实请求体验证的，web 只验证了能启动。
2. **子代理运行时未直接观察**：section 为宿主级注册，逻辑上子代理可见；headless 单会话未触发子代理，没有抓取子代理请求体。
3. **bots profile 的默认 flag 路径未单独写文件验证**：始终由 legacy flag（`~/.claude/.i-have-adhd-always`，本机已存在）覆盖 always-on 场景；`resolveFlagPath` 的 profile 路径由单元测试覆盖，未在 bots profile 实写 flag。
4. **未 git commit**：只执行了 `git init`，任务未要求提交。
5. **未复制上游 `evals/`**：任务标注可选，未做。
6. **同步 CI 未在 GitHub 上实际运行**：仓库未推送，工作流只做了本地静态检查（YAML 语法、脚本参数）。
7. **`npm run sync`（默认同步路径）未对真实远端执行**：只跑了 `--check`（已是最新）。浅 clone + 复制逻辑由代码审阅与 `--pr-body` 生成路径覆盖。

## 6. 回滚方式

- 卸载 bots profile 插件：

```sh
dsh plugin --profile bots remove dsh-i-have-adhd
```

- 安装前备份：`/tmp/bots-cordis.patch.yml.bak`（本次未用到；profile 补丁未被改动）。
- 删除插件目录即完全移除；插件不向 `~/.claude` 写入任何内容。
