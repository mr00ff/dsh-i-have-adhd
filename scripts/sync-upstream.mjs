/**
 * 上游同步脚本。
 *
 * --check   只比较远端 HEAD 与 vendor/i-have-adhd/UPSTREAM.json：
 *           相同 exit 0；落后打印最新 SHA/版本并 exit 1；网络失败也 exit 1。
 * 默认      浅 clone 上游，只复制 SKILL.md 与 LICENSE，更新 UPSTREAM.json 与 SYNC.md。
 * --pr-body <path>  额外生成 GitHub PR 描述（CI 用）。
 *
 * 供应链边界：本脚本只读取上游文件，绝不执行上游的 hooks、extensions、scripts，
 * 也不运行 npm install。上游不可达时失败而不是静默跳过。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const UPSTREAM_REPO = 'https://github.com/ayghri/i-have-adhd.git'
const UPSTREAM_HTTP = 'https://github.com/ayghri/i-have-adhd'
const META_PATH = join(ROOT, 'vendor', 'i-have-adhd', 'UPSTREAM.json')
const VENDOR_DIR = join(ROOT, 'vendor', 'i-have-adhd')
const SKILL_DIR = join(ROOT, 'skills', 'i-have-adhd')
const SYNC_PATH = join(ROOT, 'SYNC.md')

const argv = process.argv.slice(2)
const checkOnly = argv.includes('--check')
const prBodyIndex = argv.indexOf('--pr-body')
const prBodyPath = prBodyIndex >= 0 ? argv[prBodyIndex + 1] : undefined

function die(message) {
  console.error(`sync-upstream: ${message}`)
  process.exit(1)
}

function readMeta() {
  try {
    const meta = JSON.parse(readFileSync(META_PATH, 'utf8'))
    return meta && typeof meta === 'object' ? meta : undefined
  } catch {
    return undefined
  }
}

/** 取上游默认分支 HEAD 的完整 SHA。 */
function remoteHead() {
  let output
  try {
    output = execFileSync('git', ['ls-remote', UPSTREAM_REPO, 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    die(`无法访问上游仓库 ${UPSTREAM_REPO}：${error.message}`)
  }
  const sha = output.trim().split(/\s+/)[0]
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) die(`上游返回了无效 SHA：${JSON.stringify(output)}`)
  return sha
}

/** 浅 clone 到临时目录，返回读取上游资产与版本的回调；结束后清理。 */
function withUpstreamCheckout(sha, callback) {
  const temp = mkdtempSync(join(tmpdir(), 'i-have-adhd-sync-'))
  const checkout = join(temp, 'repo')
  try {
    execFileSync('git', ['clone', '--depth', '1', '--single-branch', '--quiet', UPSTREAM_REPO, checkout], {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const clonedSha = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    if (!/^[0-9a-f]{40}$/.test(clonedSha)) die(`clone 后无法读取 SHA：${clonedSha}`)
    if (sha !== undefined && clonedSha !== sha) {
      die(`远端在同步期间发生了变化（期望 ${sha}，实际 ${clonedSha}），请重试`)
    }
    return callback({
      sha: clonedSha,
      skill: readFileSync(join(checkout, 'skills', 'i-have-adhd', 'SKILL.md'), 'utf8'),
      license: readFileSync(join(checkout, 'LICENSE'), 'utf8'),
      version: readVersion(checkout),
    })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

/** 上游版本真源：.claude-plugin/plugin.json。 */
function readVersion(checkout) {
  const pluginPath = join(checkout, '.claude-plugin', 'plugin.json')
  if (!existsSync(pluginPath)) die(`上游缺少 ${pluginPath}`)
  try {
    const plugin = JSON.parse(readFileSync(pluginPath, 'utf8'))
    if (typeof plugin.version !== 'string' || plugin.version === '') die('上游 plugin.json 缺少 version')
    return plugin.version
  } catch (error) {
    die(`无法解析上游 plugin.json：${error.message}`)
  }
}

function short(sha) {
  return sha.slice(0, 7)
}

function writeMeta(previous, upstream) {
  const today = new Date().toISOString().slice(0, 10)
  const meta = {
    repo: UPSTREAM_HTTP,
    commit: upstream.sha,
    version: upstream.version,
    license: 'MIT',
    author: 'Ayoub G.',
    syncedAt: today,
  }
  writeFileSync(META_PATH, JSON.stringify(meta, undefined, 2) + '\n')
  return previous?.commit
}

function writeSyncRecord(previousCommit, upstream, rulesChanged) {
  let text = ''
  try {
    text = readFileSync(SYNC_PATH, 'utf8')
  } catch {
    text = '# 上游同步记录\n\n## 同步记录\n'
  }
  const today = new Date().toISOString().slice(0, 10)
  const record = `- ${today} — \`${short(previousCommit ?? upstream.sha)}\` → \`${short(upstream.sha)}\`（上游 v${upstream.version}；${rulesChanged ? '规则正文有变化，需人工复核' : '规则正文无变化'}）`
  const heading = '## 同步记录'
  const index = text.indexOf(heading)
  if (index === -1) {
    text = `${text.trimEnd()}\n\n${heading}\n\n${record}\n`
  } else {
    const lines = text.slice(index + heading.length).split('\n')
    let insertAt = 0
    while (insertAt < lines.length && lines[insertAt].trim() === '') insertAt += 1
    lines.splice(insertAt, 0, record, '')
    text = text.slice(0, index + heading.length) + lines.join('\n')
  }
  writeFileSync(SYNC_PATH, text)
}

function writePrBody(path, previousCommit, upstream, rulesChanged) {
  const lines = [
    '## 上游同步',
    '',
    `- 仓库：${UPSTREAM_HTTP}`,
    `- 版本：v${upstream.version}`,
    `- 提交：\`${previousCommit ?? '（首次同步）'}\` → \`${upstream.sha}\``,
    `- 规则正文：${rulesChanged ? '有变化，需人工复核' : '无变化'}`,
    '',
    '### 变更文件',
    '',
    '- `vendor/i-have-adhd/SKILL.md`（上游原文）',
    '- `vendor/i-have-adhd/LICENSE`（上游原文）',
    '- `vendor/i-have-adhd/UPSTREAM.json`（commit / version / syncedAt）',
    '- `skills/i-have-adhd/SKILL.md`（发布副本，与 vendor 逐字节一致）',
    '- `SYNC.md`（同步记录）',
    '',
    '### 上游文件 → dsh 实现位置',
    '',
    '| 上游文件 | dsh 实现位置 |',
    '| --- | --- |',
    '| `skills/i-have-adhd/SKILL.md` | `skills/i-have-adhd/SKILL.md`（Skill provider 正文）＋ `index.js` 的 `systemPrompt.section` 注入文本 |',
    '| `hooks/always-on.mjs` / `hooks/always-on.sh` | `index.js` 的 flag 读取与 `systemPrompt.section`（不复制、不执行上游 hook） |',
    '| `.claude-plugin/plugin.json` | `vendor/i-have-adhd/UPSTREAM.json` 与 `package.json` 的版本 |',
    '| `hooks/hooks.json` | `cordis.patch.yml`（DSH 生命周期接线） |',
    '',
    '### 人工适配清单',
    '',
    '1. 若上游改了规则正文，确认 `index.js` 的 `renderSectionText` / `createReminderMessage` 前缀仍适用。',
    '2. 若上游新增了 flag 路径或宿主名，更新 `index.js` 的 `FLAG_NAME` 与文档（不要写死 `~/.claude`）。',
    '3. 若上游版本号变化，`package.json` 必须同步到同一版本，否则 `npm run verify` 会失败。',
    '4. 不要复制或执行上游的 `hooks/`、`extensions/`、`scripts/`。',
    '',
    '由 `scripts/sync-upstream.mjs` 生成。',
  ]
  writeFileSync(path, lines.join('\n') + '\n')
}

// ---------------------------------------------------------------------------

const previous = readMeta()
const head = remoteHead()

if (checkOnly) {
  if (!previous || typeof previous.commit !== 'string') {
    die(`缺少 ${META_PATH}，请先运行 npm run sync`)
  }
  if (previous.commit === head) {
    console.log(`ok: 已是最新 ${head}`)
    process.exit(0)
  }
  const upstream = withUpstreamCheckout(head, (data) => data)
  console.log(`outdated: ${previous.commit} -> ${head}（上游 v${upstream.version}）`)
  process.exit(1)
}

if (previous?.commit === head) {
  console.log(`ok: 已是最新 ${head}`)
  if (prBodyPath) {
    writeFileSync(prBodyPath, `## 上游同步\n\n上游没有新提交（${head}），无需变更。\n`)
  }
  process.exit(0)
}

withUpstreamCheckout(head, (upstream) => {
  const rulesChanged = !previous || readFileIfExists(join(VENDOR_DIR, 'SKILL.md')) !== upstream.skill
  writeFileSync(join(VENDOR_DIR, 'SKILL.md'), upstream.skill)
  writeFileSync(join(VENDOR_DIR, 'LICENSE'), upstream.license)
  writeFileSync(join(SKILL_DIR, 'SKILL.md'), upstream.skill)
  writeMeta(previous, upstream)
  writeSyncRecord(previous?.commit, upstream, rulesChanged)
  if (prBodyPath) writePrBody(prBodyPath, previous?.commit, upstream, rulesChanged)
  console.log(`synced: ${previous?.commit ?? '(none)'} -> ${upstream.sha}（上游 v${upstream.version}）`)
  console.log('下一步：npm run verify && npm test；若版本变化，把 package.json 的 version 改成上游版本。')
})

function readFileIfExists(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}
