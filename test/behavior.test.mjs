/**
 * 行为测试：flag 开关、会话基线锁定、stop 短语、section 文本、frontmatter 解析、
 * provider 目录、vendor 与 skills 一致、宿主接线（provider / section / pre-step）。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  apply,
  createProvider,
  createReminderMessage,
  createState,
  dispatchText,
  findSkillInvocation,
  isStartPhrase,
  isStopPhrase,
  renderSectionText,
  resolveConfig,
  resolveFlagPath,
  splitFrontmatter,
} from '../index.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const VENDOR_SKILL = join(ROOT, 'vendor', 'i-have-adhd', 'SKILL.md')
const BUNDLED_SKILL = join(ROOT, 'skills', 'i-have-adhd', 'SKILL.md')

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-i-have-adhd-test-'))
}

// ---------------------------------------------------------------------------
// frontmatter
// ---------------------------------------------------------------------------

test('splitFrontmatter 拆出 frontmatter 与正文', () => {
  const parsed = splitFrontmatter('---\nname: demo\ndisable-model-invocation: true\n---\n\n正文\n')
  assert.equal(parsed.data.name, 'demo')
  assert.equal(parsed.data['disable-model-invocation'], true)
  assert.equal(parsed.body.trim(), '正文')
})

test('splitFrontmatter 对没有闭合 frontmatter 的文件返回 undefined', () => {
  assert.equal(splitFrontmatter('# 标题\n没有 frontmatter\n'), undefined)
  assert.equal(splitFrontmatter('---\nname: 未闭合\n正文\n'), undefined)
})

test('打包的 SKILL.md frontmatter 符合上游：仅用户可调用', () => {
  const parsed = splitFrontmatter(readFileSync(BUNDLED_SKILL, 'utf8'))
  assert.ok(parsed)
  assert.equal(parsed.data.name, 'i-have-adhd')
  assert.equal(parsed.data['disable-model-invocation'], true)
  assert.match(parsed.body, /Lead with the next action/)
})

// ---------------------------------------------------------------------------
// provider
// ---------------------------------------------------------------------------

test('provider 列出唯一技能 i-have-adhd，rank 600，禁止模型调用', async () => {
  const provider = createProvider()
  const candidates = await provider.list()
  assert.equal(candidates.length, 1)
  const [candidate] = candidates
  assert.equal(candidate.name, 'i-have-adhd')
  assert.equal(candidate.provider, 'i-have-adhd')
  assert.equal(candidate.rank, 600)
  assert.equal(candidate.source, 'bundled')
  assert.deepEqual(candidate.invocation, { modelInvocable: false, userInvocable: true })
})

test('provider.get 返回去掉 frontmatter 的规则正文', async () => {
  const provider = createProvider()
  const [candidate] = await provider.list()
  const skill = await provider.get(candidate)
  assert.ok(skill)
  assert.equal(skill.name, 'i-have-adhd')
  assert.match(skill.content, /Lead with the next action/)
  assert.doesNotMatch(skill.content, /disable-model-invocation/)
})

// ---------------------------------------------------------------------------
// flag 开关与基线锁定
// ---------------------------------------------------------------------------

test('flag 不存在时默认关闭，section 返回空串', () => {
  const dir = tempDir()
  try {
    const flagPath = join(dir, '.i-have-adhd-always')
    const state = createState({ flagPath })
    assert.equal(state.flagOn(), false)
    assert.equal(state.getSession('s1').baseline, 'off')
    assert.equal(renderSectionText(state, 's1', BUNDLED_SKILL), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flag 存在时 always-on，section 返回规则全文', () => {
  const dir = tempDir()
  try {
    const flagPath = join(dir, '.i-have-adhd-always')
    writeFileSync(flagPath, '')
    const state = createState({ flagPath })
    assert.equal(state.flagOn(), true)
    assert.equal(state.getSession('s1').baseline, 'on')
    const text = renderSectionText(state, 's1', BUNDLED_SKILL)
    assert.match(text, /ADHD MODE ACTIVE/)
    assert.match(text, /Lead with the next action/)
    assert.doesNotMatch(text, /disable-model-invocation/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('会话基线锁定：flag 变化不影响已存在的会话，只影响新会话', () => {
  const dir = tempDir()
  try {
    const flagPath = join(dir, '.i-have-adhd-always')
    writeFileSync(flagPath, '')
    const state = createState({ flagPath })
    assert.equal(state.getSession('s1').baseline, 'on')
    rmSync(flagPath)
    // 已有会话基线不变：提示词前缀保持稳定（缓存不被破坏）
    assert.equal(state.getSession('s1').baseline, 'on')
    assert.match(renderSectionText(state, 's1', BUNDLED_SKILL), /ADHD MODE ACTIVE/)
    // 新会话按当前 flag 决定
    assert.equal(state.getSession('s2').baseline, 'off')
    assert.equal(renderSectionText(state, 's2', BUNDLED_SKILL), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('兼容读取上游 ~/.claude flag（只读一次语义）', () => {
  const dir = tempDir()
  try {
    const legacyPath = join(dir, 'legacy-always')
    writeFileSync(legacyPath, '')
    const state = createState({ flagPath: join(dir, 'missing-flag'), legacyFlagPath: legacyPath })
    assert.equal(state.flagOn(), true)
    assert.equal(state.getSession('s1').baseline, 'on')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('会话内开关：/i-have-adhd 开启，stop adhd mode 关闭', () => {
  const dir = tempDir()
  try {
    const state = createState({ flagPath: join(dir, '.i-have-adhd-always') })
    assert.equal(state.getSession('s1').baseline, 'off')
    dispatchText(state, '/i-have-adhd', 's1')
    assert.equal(state.getSession('s1').effective, 'on')
    dispatchText(state, 'stop adhd mode', 's1')
    assert.equal(state.getSession('s1').effective, 'off')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 短语匹配
// ---------------------------------------------------------------------------

test('stop 短语整句精确匹配，大小写不敏感且去尾部标点', () => {
  assert.equal(isStopPhrase('stop adhd mode'), true)
  assert.equal(isStopPhrase('Stop ADHD Mode.'), true)
  assert.equal(isStopPhrase('  stop adhd mode  '), true)
  assert.equal(isStopPhrase('stop adhd mode!'), true)
  assert.equal(isStopPhrase('stop adhd'), false)
  assert.equal(isStopPhrase('please stop adhd mode'), false)
  assert.equal(isStopPhrase('stop adhd mode now'), false)
})

test('不监听裸 normal mode（避免与 ponytail 的失活短语互相干扰）', () => {
  assert.equal(isStopPhrase('normal mode'), false)
  assert.equal(isStopPhrase('Normal Mode.'), false)
})

test('开启短语识别 /i-have-adhd', () => {
  assert.equal(isStartPhrase('/i-have-adhd'), true)
  assert.equal(isStartPhrase('@i-have-adhd'), true)
  assert.equal(isStartPhrase('$i-have-adhd'), true)
  assert.equal(isStartPhrase('/i-have-adhd on'), true)
  assert.equal(isStartPhrase('normal mode'), false)
})

test('宿主 skill 调用标记可被识别', () => {
  assert.equal(
    findSkillInvocation([{ source: { kind: 'skill-invocation', name: 'i-have-adhd' } }]),
    true,
  )
  assert.equal(findSkillInvocation([{ source: { kind: 'skill-invocation', name: 'other' } }]), false)
  assert.equal(findSkillInvocation([{ source: { kind: 'user' } }]), false)
  assert.equal(findSkillInvocation(undefined), false)
})

// ---------------------------------------------------------------------------
// 提醒与状态跃迁
// ---------------------------------------------------------------------------

test('轮末提醒：开启带规则全文，关闭只发一句，且同轮只发一次', () => {
  const dir = tempDir()
  try {
    const state = createState({ flagPath: join(dir, '.i-have-adhd-always') })
    state.getSession('s1')
    assert.equal(state.consumeTransition('s1').changed, false)

    dispatchText(state, '/i-have-adhd', 's1')
    const first = state.consumeTransition('s1')
    assert.equal(first.changed, true)
    assert.equal(first.effective, 'on')
    assert.equal(state.consumeTransition('s1').changed, false)

    const on = createReminderMessage('on', BUNDLED_SKILL)
    assert.match(on.content[0].text, /^<system-reminder>/)
    assert.match(on.content[0].text, /Lead with the next action/)
    assert.equal(on.source.kind, 'i-have-adhd-mode-update')

    dispatchText(state, 'stop adhd mode', 's1')
    const second = state.consumeTransition('s1')
    assert.equal(second.changed, true)
    assert.equal(second.effective, 'off')
    const off = createReminderMessage('off', BUNDLED_SKILL)
    assert.match(off.content[0].text, /ADHD mode is OFF/)
    assert.doesNotMatch(off.content[0].text, /Lead with the next action/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 配置与路径
// ---------------------------------------------------------------------------

test('配置解析：默认启用，flagPath 可覆盖', () => {
  const defaults = resolveConfig(undefined)
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.flagPath, undefined)
  assert.equal(resolveConfig({ enabled: false }).enabled, false)
  assert.equal(resolveConfig({ flagPath: '/tmp/x-flag' }).flagPath, '/tmp/x-flag')
})

test('flag 路径落在 dsh 配置目录，不写死 ~/.claude', () => {
  const path = resolveFlagPath(resolveConfig({}), '/tmp/profile')
  assert.equal(path, '/tmp/profile/i-have-adhd/.i-have-adhd-always')
  assert.doesNotMatch(path, /\.claude/)
})

// ---------------------------------------------------------------------------
// 宿主接线
// ---------------------------------------------------------------------------

function createMockCtx() {
  const registered = []
  const sections = []
  const listeners = new Map()
  return {
    registered,
    sections,
    listeners,
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    skills: {
      registerProvider(factory) {
        registered.push(factory({}))
        return () => {}
      },
    },
    systemPrompt: {
      section(section) {
        sections.push(section)
        return () => {}
      },
    },
    effect(callback) {
      callback()
      return () => {}
    },
    on(event, handler) {
      listeners.set(event, handler)
    },
  }
}

test('apply 注册 provider 与 order 51 的 section', async () => {
  const dir = tempDir()
  try {
    const ctx = createMockCtx()
    apply(ctx, { flagPath: join(dir, '.i-have-adhd-always'), legacyFlagPath: join(dir, 'no-legacy-flag') })
    assert.equal(ctx.registered.length, 1)
    assert.equal(ctx.registered[0].name, 'i-have-adhd')
    assert.equal(ctx.sections.length, 1)
    assert.equal(ctx.sections[0].name, 'i-have-adhd')
    assert.equal(ctx.sections[0].order, 51)
    assert.equal(typeof ctx.sections[0].text, 'function')
    // flag 不存在 → section 为空
    assert.equal(ctx.sections[0].text({ agent: { session: { id: 's1' } } }), '')
    // 写 flag → 新会话注入全文
    writeFileSync(join(dir, '.i-have-adhd-always'), '')
    assert.match(ctx.sections[0].text({ agent: { session: { id: 's2' } } }), /ADHD MODE ACTIVE/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply 在 pre-step 里开关会话并追加轮末提醒，且不重复追加', async () => {
  const dir = tempDir()
  try {
    const ctx = createMockCtx()
    apply(ctx, { flagPath: join(dir, '.i-have-adhd-always'), legacyFlagPath: join(dir, 'no-legacy-flag') })
    const preStep = ctx.listeners.get('agent/pre-step')
    assert.equal(typeof preStep, 'function')

    const payload = (text) => ({
      agent: { session: { id: 's1' } },
      messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }],
    })
    const next = async () => ({ kind: 'enter', messages: [] })

    const opened = await preStep(payload('/i-have-adhd'), next)
    const reminders = opened.messages.filter((m) => m.source.kind === 'i-have-adhd-mode-update')
    assert.equal(reminders.length, 1)
    assert.match(reminders[0].content[0].text, /ADHD MODE ACTIVE for this session/)

    // 同一状态再来一轮：不重复追加
    const again = await preStep(payload('继续'), next)
    assert.equal(
      again.messages.filter((m) => m.source.kind === 'i-have-adhd-mode-update').length,
      0,
    )

    const closed = await preStep(payload('stop adhd mode'), next)
    const closedReminders = closed.messages.filter((m) => m.source.kind === 'i-have-adhd-mode-update')
    assert.equal(closedReminders.length, 1)
    assert.match(closedReminders[0].content[0].text, /ADHD mode is OFF/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply 通过宿主 skill 调用标记开启会话', async () => {
  const dir = tempDir()
  try {
    const ctx = createMockCtx()
    apply(ctx, { flagPath: join(dir, '.i-have-adhd-always'), legacyFlagPath: join(dir, 'no-legacy-flag') })
    const preStep = ctx.listeners.get('agent/pre-step')
    const payload = {
      agent: { session: { id: 's1' } },
      messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '请帮我 /i-have-adhd' }] }],
    }
    const next = async () => ({
      kind: 'enter',
      messages: [{ source: { kind: 'skill-invocation', name: 'i-have-adhd' } }],
    })
    const decision = await preStep(payload, next)
    const reminders = decision.messages.filter((m) => m.source.kind === 'i-have-adhd-mode-update')
    assert.equal(reminders.length, 1)
    assert.match(reminders[0].content[0].text, /ADHD MODE ACTIVE for this session/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enabled: false 时不注册 provider 也不注册 section', () => {
  const ctx = createMockCtx()
  apply(ctx, { enabled: false, legacyFlagPath: join(tmpdir(), 'no-legacy-flag') })
  assert.equal(ctx.registered.length, 0)
  assert.equal(ctx.sections.length, 0)
})

// ---------------------------------------------------------------------------
// vendor 与发布产物
// ---------------------------------------------------------------------------

test('vendor 副本与包内 skills 逐字节一致', () => {
  assert.ok(existsSync(VENDOR_SKILL))
  assert.equal(readFileSync(VENDOR_SKILL, 'utf8'), readFileSync(BUNDLED_SKILL, 'utf8'))
})

test('package.json 版本与上游 UPSTREAM.json 一致', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const upstream = JSON.parse(readFileSync(join(ROOT, 'vendor', 'i-have-adhd', 'UPSTREAM.json'), 'utf8'))
  assert.equal(pkg.version, upstream.version)
  assert.match(upstream.commit, /^[0-9a-f]{40}$/)
})
