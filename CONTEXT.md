# 设计上下文（CONTEXT）

本文件记录 dsh-i-have-adhd 的关键决策与取舍，供后续维护者与上游同步时参照。

## 目标

把上游 i-have-adhd（纯规则集）接到 DSH 的插件模型上：

- 规则正文逐字保留，不做改写；
- 默认关闭，与上游一致；
- 支持 always-on（flag 文件）与会话内开关；
- 不破坏提示词缓存；
- 子代理也能拿到规则；
- 上游可持续同步，且同步过程不引入供应链风险。

## ADR-1：纯 JS，无编译

`index.js` 是唯一入口，直接 `import { parse } from 'yaml'` 解析 frontmatter。理由：上游资产只有一份 Markdown，适配层没有类型复杂度；构建步骤只会增加安装期失败面。`package.json` 的 `main` 指向 `index.js`，`files` 直接发布 `skills/` 与 `vendor/`。

## ADR-2：默认关闭 + flag 文件 always-on

- 新会话默认 `off`。
- `flagPath` 存在即 always-on，新会话全部注入。flag 路径按 `profileContext.dir` 隔离（`<profileDir>/i-have-adhd/.i-have-adhd-always`），读不到 profile 时退回 `$DSH_HOME/i-have-adhd/`。
- 兼容读取上游 `~/.claude/.i-have-adhd-always`，但**只读**：不迁移、不删除、不写入。这样删除 legacy 文件就能关闭，且不会与上游 Claude Code 的 flag 状态互相覆盖。

## ADR-3：会话基线锁定（对齐 ponytail ADR-0012）

`systemPrompt.section` 的 `text` 函数在某个会话第一次求值时，按当前 flag 锁定该会话的 `baseline`（on/off），此后无论 flag 或会话内开关怎么变，`baseline` 都不变。

原因：系统提示词位于请求前缀，任何会话中变化都会让缓存从变化点开始失效。锁定基线后：

- always-on 的会话从头到尾都带规则；
- 默认关闭的会话从头到尾都不带规则；
- 会话内 `/i-have-adhd` 或 `stop adhd mode` 只通过轮末 `<system-reminder>` 增量通知模型，不改写历史提示词。

代价：基线 off 的会话在开启后，规则以 reminder 形式存在而非系统提示词；基线 on 的会话在关闭后，系统提示词里仍有规则，但 reminder 明确要求回到默认风格。两者都在文档中说明。

## ADR-4：只监听 `stop adhd mode`，不监听 `normal mode`

`normal mode` 已被 ponytail 用作失活短语（`isDeactivationCommand` 同时匹配 `stop ponytail` 与 `normal mode`）。如果本插件也监听裸 `normal mode`，两个插件会在同一句话上同时切换，用户无法只关其中一个。

因此 dsh 实现只把整句 `stop adhd mode` 当作 ADHD 的失活指令（大小写不敏感、去尾部标点）。上游 SKILL.md 正文里仍写着 `"stop adhd mode" or "normal mode"`，按任务要求逐字保留，不改写规则；这是规则文本与 dsh 实现之间**已知且有意的差异**。

用户若说 `normal mode`：ponytail 关闭，ADHD 仍保持当前状态。要关 ADHD 必须说 `stop adhd mode`。

## ADR-5：section order 51

ponytail 的 section order 是 50（persona 与工具之间）。本插件用 51，排在 ponytail 之后。两者职责不同：ponytail 管“建什么、怎么少建”，ADHD 管“怎么把结果讲给读者”。同时开启时两条规则都生效，顺序只影响注入文本的相邻关系。

## ADR-6：子代理继承

section 在宿主级注册，不在某个 agent 的 scope 里注册，因此所有 agent（含子代理）都会调用同一个 `text` 函数：

- always-on 时，子代理按自己的 session 首次求值，读到 flag 为 on，自动拿到全文；
- 会话内临时开启是 per-session 的，子代理有独立 session，不继承主会话的临时开关（多会话隔离优先，避免一个会话的开关串到无关会话）。

## ADR-7：上游同步只复制资产

`scripts/sync-upstream.mjs` 只浅 clone 并读取：

- `skills/i-have-adhd/SKILL.md`
- `LICENSE`
- `.claude-plugin/plugin.json`（只读 version）

不复制也不执行上游的 `hooks/`、`extensions/`、`scripts/`，不运行上游的 npm install。CI 同样只跑本仓库的 `verify` 与 `test`。这是供应链边界，不能为了方便而放宽。

## 与上游的差异清单

| 项 | 上游（Claude Code） | dsh 实现 |
| --- | --- | --- |
| 注入方式 | SessionStart hook 输出全文 | `systemPrompt.section`（order 51） |
| 调用方式 | 用户 `/i-have-adhd` 加载 skill | Skill provider（rank 600，仅用户可调用）+ pre-step 识别 |
| 默认状态 | 关闭 | 关闭 |
| 常驻开关 | `~/.claude/.i-have-adhd-always` | `<dsh 配置目录>/.i-have-adhd-always`；legacy 只读兼容 |
| 失活短语 | `stop adhd mode` / `normal mode` | 仅 `stop adhd mode`（`normal mode` 归 ponytail） |
| 会话内开启 | skill 注入一次 | 开启整个会话，轮末 reminder 携带全文 |
| 缓存策略 | 无（每次会话重启注入） | 会话基线锁定 + 轮末增量通知 |
| 子代理 | 依赖宿主 SessionStart | 宿主级 section，子代理自动可见 |
| 可执行资产 | hooks / extensions / scripts | 无；只读 Markdown |
| 版本 | 0.4.1 | 0.4.1（与上游同步，任务要求） |

## 已知限制

- 会话内开关状态只存在内存，进程重启后按 flag 重新决定；resume 会话会丢失临时开关。
- `flagPath`、`enabled`、`skillDir` 是启动期配置，改动需要重启宿主（没有 UI 卡片）。
- 没有实现上游的 evals；同步脚本不复制 `evals/`。
- 上游正文中的 `normal mode` 字样保留但 dsh 不监听，见 ADR-4。
