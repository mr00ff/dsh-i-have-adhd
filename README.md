# dsh-i-have-adhd

把 [i-have-adhd](https://github.com/ayghri/i-have-adhd) 的 ADHD 输出规则集接到 DeepSeek Harness（dsh）上的插件。

规则本身只有一份 Markdown，逐字来自上游；本插件负责把它变成：

- 一个用户可调用的 skill（`/i-have-adhd`）；
- 一个可常驻的系统提示词 section（order 51，排在 ponytail 之后）；
- 一套不破坏提示词缓存的会话级开关。

## 安装
示例统一使用 `web` profile；本插件在 `bots` profile 同样验证过（见「兼容性与验证」）。

从 GitHub 安装：
```sh
dsh plugin --profile web add github:mr00ff/dsh-i-have-adhd
```

本地开发目录安装：
```sh
dsh plugin --profile web add /home/qwe/code/dsh-plugin/dsh-i-have-adhd
```

安装后确认：
```sh
dsh --profile web --dump-config | grep -A2 i-have-adhd
```

卸载：
```sh
dsh plugin --profile web remove dsh-i-have-adhd
```

> 暂未发布到 npm；通过 GitHub 仓库或本地目录安装。

### DSH 原生安装（不装插件）

DSH 原生读取 Agent Skills，只要一份 `SKILL.md` 就能用（不装插件就没有常驻注入）：

```sh
mkdir -p ~/.dsh/skills/i-have-adhd
cp <本仓库>/vendor/i-have-adhd/SKILL.md ~/.dsh/skills/i-have-adhd/SKILL.md
```

重启 DSH 后生效。两点注意：

- 上游 `SKILL.md` 带 `disable-model-invocation: true`，DSH 会尊重它：技能对用户可调用（`/i-have-adhd`），但不会进入模型可自动调用的技能目录。删掉该行才会让模型主动看到它（会偏离上游语义，一般不建议）。
- 原生安装没有 always-on：上游的常驻开关挂在 Claude Code 的 `SessionStart` hook 上，DSH 没有对应钩子。需要常驻注入与会话级开关请用本插件。

实测（dsh 0.2.2-rc.5）：`~/.dsh/skills/i-have-adhd/SKILL.md` 会被 DSH 的 user-dsh 技能根发现；保留 `disable-model-invocation` 行时模型技能目录中没有它，去掉该行后目录中出现 `i-have-adhd`。

## 使用

默认关闭，与上游一致。

| 操作 | 效果 |
| --- | --- |
| `/i-have-adhd` | 开启本会话（再次调用无副作用） |
| `stop adhd mode` | 关闭本会话（整句匹配、大小写不敏感、去尾部标点） |
| `touch <flagPath>` | 跨会话常驻（always-on），新会话自动注入 |
| 删除 `<flagPath>` | 关闭 always-on；已在运行的会话保持基线不变 |

`<flagPath>` 默认是：

- 有 profile 目录：`~/.dsh/profiles/<profile>/i-have-adhd/.i-have-adhd-always`
- 否则：`~/.dsh/i-have-adhd/.i-have-adhd-always`

也兼容读取上游的 `~/.claude/.i-have-adhd-always`，但只读，不写、不删。

### 与 ponytail 共存

- 本插件的 section `order` 是 51，ponytail 是 50；两者同时生效时，ponytail 先注入。
- 本插件**不监听**裸 `normal mode`，因为 ponytail 已把它当作自己的失活短语。说 `normal mode` 只会关闭 ponytail；要关 ADHD 请说 `stop adhd mode`。
- 规则正文里仍保留上游原文的 `"stop adhd mode" or "normal mode"`，这是有意为之，详见 `CONTEXT.md` 的 ADR-4。

## 配置

`cordis.patch.yml` 或 profile 补丁里的 `config` 支持：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | `false` 时不注册 provider 与 section |
| `flagPath` | string | 见上 | 自定义 always-on flag 路径；支持 `~` |
| `skillDir` | string | 包内 `skills/` | 自定义技能目录（主要用于测试） |

不做配置 UI 卡片；改配置后重启宿主生效。

## 行为细节

- **会话基线锁定**：会话第一次求值 section 时按 flag 锁定 on/off，之后不再改变，保护提示词前缀缓存。
- **会话内开关**：通过轮末 `<system-reminder>` 增量通知，不修改历史提示词。开启时携带规则全文，关闭时只发一句。
- **子代理**：section 宿主级注册；always-on 时子代理也会拿到规则。会话内临时开启按 session 隔离，不向子代理传播。
- **默认关闭**：没有 flag、没有 `/i-have-adhd` 时，本插件对提示词零影响。

## 兼容性与验证

验证过的 dsh 版本：**0.2.2-rc.5**。更低版本未测试；宿主升级后建议重跑 `npm test`，并在目标 profile 重新安装验证。

| profile | 安装 | 配置可见 | 启动 / 运行 |
| --- | --- | --- | --- |
| `bots` | 通过 | `dump-config` 可见 `id: i-have-adhd` | 通过；headless 注入实测（always-on、`/i-have-adhd`、`stop adhd mode`） |
| `web` | 通过 | `dump-config` 可见 `id: i-have-adhd` | 通过；短启动至打印 `dsh web: http://...`（未重启现有实例） |

本地校验：`npm test` 23/23 通过；`npm run verify`、`version:check`、`sync:check` 均通过。

## 开发

```sh
npm test              # node --test
npm run verify        # vendor 一致、版本同步、patch 可解析、provider 正常
npm run version:check # package.json 与上游版本一致
npm run sync:check    # 上游是否有新 commit
npm run sync          # 拉取上游资产并更新 UPSTREAM.json / SYNC.md
```

## 目录

```
index.js                        插件入口（纯 JS，无编译）
cordis.patch.yml                dsh bundle 插入项
skills/i-have-adhd/SKILL.md     发布副本（与 vendor 逐字节一致）
vendor/i-have-adhd/             上游原文：SKILL.md、LICENSE、UPSTREAM.json
scripts/sync-upstream.mjs       上游同步
scripts/verify.mjs              包内校验
scripts/version-sync.mjs        版本同步校验
test/behavior.test.mjs          行为测试
.github/workflows/              每周上游同步 PR
SYNC.md                         同步机制与记录
CONTEXT.md                      设计决策与差异清单
```

## 许可

适配代码 MIT。上游 `SKILL.md` 与 `LICENSE` 版权归 Ayoub Ghriss，MIT；详见根 `LICENSE` 与 `vendor/i-have-adhd/LICENSE`。
