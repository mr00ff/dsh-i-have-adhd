/**
 * dsh-i-have-adhd — i-have-adhd 规则集在 DSH（DeepSeek Harness）上的适配实现。
 *
 * 上游：https://github.com/ayghri/i-have-adhd（MIT，v0.4.1，commit 08ef211）
 * 规则正文逐字取自上游 skills/i-have-adhd/SKILL.md，本文件只做宿主适配，不改写规则。
 *
 * 适配要点：
 * - Skill provider：扫描 skills/<name>/SKILL.md，解析 frontmatter，注册 i-have-adhd（rank 600）。
 * - 常驻注入：systemPrompt.section（order 51，紧随 ponytail 的 50），宿主级注册，子代理同样可见。
 * - 会话基线锁定：会话诞生时按 flag 决定是否注入，随后不再变动，保护提示词前缀缓存（ADR-0012）。
 * - 会话内开关：只通过轮末 <system-reminder> 增量通知，不改写历史提示词。
 * - 默认关闭；flag 文件存在即 always-on；兼容读取上游 ~/.claude/.i-have-adhd-always（只读）。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

/** Cordis 插件名。 */
export const name = 'i-have-adhd'
/** 依赖的宿主服务。 */
export const inject = ['skills', 'systemPrompt']

/** Provider 名称，同时作为 skill 名。 */
const PROVIDER_NAME = 'i-have-adhd'
const SKILL_NAME = 'i-have-adhd'
/** 随包技能的 rank（与 dsh-skill 的 BUNDLED_SKILL_RANK 一致）。 */
const SKILL_RANK = 600
/** section 排在 ponytail（50）之后。 */
const SECTION_ORDER = 51
/** 开关提醒消息的 source.kind，用于同轮原地替换。 */
const REMINDER_SOURCE = 'i-have-adhd-mode-update'
/** flag 文件名。 */
const FLAG_NAME = '.i-have-adhd-always'
/** 上游 Claude Code 的 flag 路径；只读兼容，不写、不删。 */
const LEGACY_FLAG_PATH = join(homedir(), '.claude', FLAG_NAME)
/** 目录内技能的绝对路径。 */
const DEFAULT_SKILL_DIR = fileURLToPath(new URL('./skills/', import.meta.url))

// ---------------------------------------------------------------------------
// 配置与路径
// ---------------------------------------------------------------------------

/**
 * 归一化插件配置。只接受最小字段，缺省值即安全值。
 * @param {unknown} raw 宿主传入的 config。
 * @returns {{ enabled: boolean, flagPath: string | undefined, skillDir: string }}
 */
export function resolveConfig(raw) {
  const config = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: config.enabled !== false,
    flagPath:
      typeof config.flagPath === 'string' && config.flagPath.trim() !== ''
        ? expandHome(config.flagPath.trim())
        : undefined,
    legacyFlagPath:
      typeof config.legacyFlagPath === 'string' && config.legacyFlagPath.trim() !== ''
        ? expandHome(config.legacyFlagPath.trim())
        : LEGACY_FLAG_PATH,
    skillDir:
      typeof config.skillDir === 'string' && config.skillDir.trim() !== ''
        ? resolve(expandHome(config.skillDir.trim()))
        : DEFAULT_SKILL_DIR,
  }
}

function expandHome(value) {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

/**
 * 解析 DSH 数据根，语义与 @deepseek-ai/dsh-home-paths 一致：
 * 显式配置 > $DSH_HOME（空白视为未设置）> ~/.dsh。
 */
export function resolveDshHome(configured, env = process.env) {
  const fromEnv = env.DSH_HOME
  const base =
    configured ?? (typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv : join(homedir(), '.dsh'))
  return resolve(expandHome(base))
}

/**
 * flag 所在目录。profileContext.dir 可用时按 profile 隔离（同 ponytail 的做法），
 * 否则落到 $DSH_HOME/i-have-adhd。
 */
export function resolveConfigDir(profileDir) {
  return typeof profileDir === 'string' && profileDir !== ''
    ? join(profileDir, 'i-have-adhd')
    : join(resolveDshHome(), 'i-have-adhd')
}

/**
 * 解析实际 flag 路径：显式配置优先，其次 profile 目录，最后全局数据根。
 * 相对路径按当前工作目录解析。
 */
export function resolveFlagPath(config, profileDir) {
  if (config.flagPath !== undefined) {
    return isAbsolute(config.flagPath) ? config.flagPath : resolve(process.cwd(), config.flagPath)
  }
  return join(resolveConfigDir(profileDir), FLAG_NAME)
}

// ---------------------------------------------------------------------------
// SKILL.md：frontmatter 与正文
// ---------------------------------------------------------------------------

/**
 * 拆分 Markdown 顶部的 YAML frontmatter 与正文。
 * 未闭合的 `---` 不算 frontmatter（整份文件按正文处理）。
 * @param {string} raw 文件原文。
 * @returns {{ data: Record<string, unknown>, body: string } | undefined}
 */
export function splitFrontmatter(raw) {
  const text = String(raw ?? '').replace(/^﻿/, '')
  const match = /^---[^\S\r\n]*\r?\n([\s\S]*?)\r?\n---[^\S\r\n]*(?:\r?\n|$)/.exec(text)
  if (match === null) return undefined
  let data
  try {
    data = parse(match[1]) ?? {}
  } catch {
    return undefined
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined
  return { data, body: text.slice(match[0].length) }
}

/** 读取技能正文（去掉 frontmatter），失败返回 undefined。 */
export function readSkillBody(skillPath = join(DEFAULT_SKILL_DIR, SKILL_NAME, 'SKILL.md')) {
  try {
    const parsed = splitFrontmatter(readFileSync(skillPath, 'utf8'))
    return parsed?.body.trim()
  } catch {
    return undefined
  }
}

/**
 * 从 frontmatter 推导调用策略：上游用 disable-model-invocation: true，
 * 本插件映射为 modelInvocable: false、userInvocable: true。
 */
export function invocationFrom(data) {
  return {
    modelInvocable: data['disable-model-invocation'] !== true,
    userInvocable: data['user-invocable'] !== false,
  }
}

// ---------------------------------------------------------------------------
// Skill provider
// ---------------------------------------------------------------------------

/**
 * 创建 skills 服务上的 provider。
 * @param {{ skillDir?: string, logger?: { warn?: (message: string) => void } }} options
 */
export function createProvider(options = {}) {
  const root = options.skillDir ?? DEFAULT_SKILL_DIR
  const warn = options.logger?.warn ?? (() => {})

  function assemble(filePath) {
    const parsed = splitFrontmatter(readFileSync(filePath, 'utf8'))
    if (!parsed) return undefined
    const { data, body } = parsed
    const skillName = typeof data.name === 'string' ? data.name : undefined
    const description = typeof data.description === 'string' ? data.description : undefined
    if (!skillName || !description) return undefined
    const whenToUse = typeof data.whenToUse === 'string' ? data.whenToUse : undefined
    const metadata =
      typeof data.metadata === 'object' && data.metadata !== null && !Array.isArray(data.metadata)
        ? data.metadata
        : undefined
    return {
      name: skillName,
      description,
      ...(whenToUse ? { whenToUse } : {}),
      invocation: invocationFrom(data),
      source: 'bundled',
      provider: PROVIDER_NAME,
      ...(metadata ? { metadata } : {}),
      path: filePath,
      resourceBase: { kind: 'directory', path: dirname(filePath) },
      content: body.trim(),
    }
  }

  return {
    name: PROVIDER_NAME,
    async list() {
      let entries
      try {
        entries = readdirSync(root, { withFileTypes: true })
      } catch {
        warn(`[i-have-adhd] 未找到 skill 目录：${root}`)
        return { candidates: [], complete: false }
      }
      const candidates = []
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const filePath = join(root, entry.name, 'SKILL.md')
        let assembled
        try {
          assembled = assemble(filePath)
        } catch (error) {
          warn(`[i-have-adhd] 跳过 ${filePath}：${String(error)}`)
          continue
        }
        if (!assembled) {
          warn(`[i-have-adhd] 跳过 ${entry.name}：缺少或无效的 frontmatter`)
          continue
        }
        const { content: _content, resourceBase: _resourceBase, ...candidate } = assembled
        candidates.push({
          ...candidate,
          rank: SKILL_RANK,
          locator: { path: filePath, directory: dirname(filePath) },
        })
      }
      return candidates
    },
    async get(candidate) {
      const target = candidate?.path ?? candidate?.locator?.path
      if (!target) return undefined
      try {
        const skill = assemble(target)
        if (!skill || skill.name !== candidate.name) return undefined
        return skill
      } catch {
        return undefined
      }
    },
  }
}

// ---------------------------------------------------------------------------
// 会话状态与开关
// ---------------------------------------------------------------------------

const ON = 'on'
const OFF = 'off'
const MAX_SESSIONS = 64
const DEFAULT_SESSION = 'default'

/**
 * 会话状态机。
 *
 * 不变量：
 * - 每个会话的 baseline 在首次见到时按 flag 锁定，之后永不改变（保护提示词缓存）。
 * - effective 是当前实际生效状态，会话内可切换。
 * - lastEmitted 用于把“状态变化”变成恰好一次轮末提醒。
 * @param {{ flagPath: string, legacyFlagPath?: string }} options
 */
export function createState(options) {
  const sessions = new Map()

  function flagOn() {
    try {
      if (existsSync(options.flagPath)) return true
      if (options.legacyFlagPath && options.legacyFlagPath !== options.flagPath) {
        return existsSync(options.legacyFlagPath)
      }
      return false
    } catch {
      return false
    }
  }

  function getSession(sessionId) {
    const key = sessionId || DEFAULT_SESSION
    let state = sessions.get(key)
    if (state) {
      sessions.delete(key)
      sessions.set(key, state)
      return state
    }
    if (sessions.size >= MAX_SESSIONS) {
      for (const oldest of sessions.keys()) {
        sessions.delete(oldest)
        break
      }
    }
    const enabled = flagOn()
    state = {
      sessionId: key,
      baseline: enabled ? ON : OFF,
      effective: enabled ? ON : OFF,
      lastEmitted: enabled ? ON : OFF,
    }
    sessions.set(key, state)
    return state
  }

  function setEffective(sessionId, value) {
    getSession(sessionId).effective = value === ON ? ON : OFF
  }

  function consumeTransition(sessionId) {
    const state = getSession(sessionId)
    if (state.effective === state.lastEmitted) {
      return { changed: false, effective: state.effective }
    }
    state.lastEmitted = state.effective
    return { changed: true, effective: state.effective }
  }

  return {
    flagOn,
    getSession,
    setEffective,
    consumeTransition,
    /** 当前 flag 决定的新会话状态，供测试与诊断使用。 */
    baselineForNewSession: () => (flagOn() ? ON : OFF),
  }
}

/** 判断一条用户文本是否是整句失活指令 `stop adhd mode`（大小写不敏感，去尾部标点）。 */
export function isStopPhrase(text) {
  const value = String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:。！？，；：、\s]+$/u, '')
  return value === 'stop adhd mode'
}

/**
 * 判断一条用户文本是否整句是 `/i-have-adhd`（也接受 @ / $ 前缀）。
 * 非整句写法由宿主 skill 调用识别兜底（见 findSkillInvocation）。
 */
export function isStartPhrase(text) {
  const value = String(text ?? '').trim()
  return /^[/@$]i-have-adhd(?:\s+.*)?$/i.test(value)
}

/**
 * 在 pre-step 的下游消息里寻找宿主产生的 skill 调用标记。
 * dsh-tool-skill 对用户显式 `/name` 的调用会产出 source.kind === 'skill-invocation'。
 */
export function findSkillInvocation(messages) {
  if (!Array.isArray(messages)) return false
  return messages.some(
    (message) => message?.source?.kind === 'skill-invocation' && message.source.name === SKILL_NAME,
  )
}

/** 从 content 中提取纯文本（字符串或 text block 数组）。 */
export function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => typeof block?.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/** 从消息数组提取全部用户文本。 */
export function extractMessagesText(messages) {
  if (!Array.isArray(messages)) return ''
  return messages
    .filter((message) => message?.source?.kind === 'user' || message?.role === 'user')
    .map((message) => extractText(message.content))
    .filter(Boolean)
    .join('\n')
    .trim()
}

/** 从宿主上下文提取会话 ID（与 ponytail 的探针形状一致）。 */
export function resolveSessionId(target) {
  if (!target || typeof target !== 'object') return undefined
  return (
    target.agent?.session?.id ??
    target.scope?.session?.id ??
    target.session?.id ??
    undefined
  )
}

/**
 * 处理一次 pre-step 的文本输入：先按用户原文判断，再在 next() 之后查看
 * 宿主生成的 skill 调用标记。返回是否发生了状态切换。
 */
export function dispatchText(state, text, sessionId) {
  if (isStopPhrase(text)) {
    state.setEffective(sessionId, OFF)
    return true
  }
  if (isStartPhrase(text)) {
    state.setEffective(sessionId, ON)
    return true
  }
  return false
}

// ---------------------------------------------------------------------------
// 提示词文本
// ---------------------------------------------------------------------------

/**
 * always-on / 会话内开启时注入的完整规则文本。
 * 每次现读 SKILL.md，保证同步后无需重启；失败时返回空串（section 契约不抛）。
 */
export function renderRules(skillPath = join(DEFAULT_SKILL_DIR, SKILL_NAME, 'SKILL.md')) {
  const body = readSkillBody(skillPath)
  if (!body) return ''
  return body
}

/** section 文本：只在会话基线为 on 时返回规则全文。 */
export function renderSectionText(state, sessionId, skillPath) {
  const session = state.getSession(sessionId)
  if (session.baseline !== ON) return ''
  const body = renderRules(skillPath)
  if (!body) return ''
  return [
    'ADHD MODE ACTIVE. The ruleset below applies to every response.',
    '"stop adhd mode" turns it off for this session.',
    '',
    body,
  ].join('\n')
}

/**
 * 构造轮末 <system-reminder>。开启时携带全文；关闭时只发一句。
 * @param {'on'|'off'} effective
 */
export function createReminderMessage(effective, skillPath) {
  const text =
    effective === ON
      ? [
          '<system-reminder>',
          'ADHD MODE ACTIVE for this session. The complete ruleset below applies to all subsequent responses in this session:',
          '',
          renderRules(skillPath),
          '</system-reminder>',
        ].join('\n')
      : [
          '<system-reminder>',
          'ADHD mode is OFF for this session. Return to your default style.',
          '</system-reminder>',
        ].join('\n')
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: REMINDER_SOURCE, effective },
  }
}

// ---------------------------------------------------------------------------
// 宿主接线
// ---------------------------------------------------------------------------

function readService(ctx, serviceName) {
  try {
    return ctx[serviceName]
  } catch {
    return undefined
  }
}

/**
 * Cordis 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} rawConfig
 */
export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  if (!config.enabled) {
    ctx.logger?.info?.('[i-have-adhd] 已在配置中禁用（enabled: false）')
    return
  }

  const profileContext = readService(ctx, 'profileContext')
  const profileDir = typeof profileContext?.dir === 'string' ? profileContext.dir : undefined
  const flagPath = resolveFlagPath(config, profileDir)
  const state = createState({ flagPath, legacyFlagPath: config.legacyFlagPath })

  // 目录不存在时给出一次提示：always-on 需要用户自己写 flag 文件。
  try {
    if (!existsSync(dirname(flagPath))) mkdirSync(dirname(flagPath), { recursive: true })
  } catch {
    // 目录创建失败不阻断插件：flag 不存在即关闭。
  }

  // ---- Skill provider ----
  const skills = readService(ctx, 'skills')
  if (skills && typeof skills.registerProvider === 'function') {
    const register = () =>
      skills.registerProvider(() =>
        createProvider({ skillDir: config.skillDir, logger: { warn: (message) => ctx.logger?.warn?.(message) } }),
      )
    if (typeof ctx.effect === 'function') ctx.effect(register)
    else register()
  }

  // ---- 常驻注入（宿主级，子代理同样生效）----
  const systemPrompt = readService(ctx, 'systemPrompt')
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    systemPrompt.section({
      name: 'i-have-adhd',
      order: SECTION_ORDER,
      text: (context) => {
        try {
          return renderSectionText(state, resolveSessionId(context), join(config.skillDir, SKILL_NAME, 'SKILL.md'))
        } catch {
          return ''
        }
      },
    })
  }

  // ---- 生命周期事件 ----
  const on = typeof ctx.on === 'function' ? ctx.on.bind(ctx) : undefined
  if (!on) return

  on('agent/created', (payload) => {
    try {
      const sessionId = payload?.agent?.session?.id
      // 首次 getSession 即完成基线锁定；startup/resume 之外（clear/compact）不重锁。
      if (sessionId && (payload?.source === 'startup' || payload?.source === 'resume')) {
        state.getSession(sessionId)
      }
    } catch {
      // agent/created 是 serial 模式，坏监听器会失败整个 agent 创建，必须吞掉异常。
    }
  })

  on('session/event', (session, event) => {
    try {
      if (event?.type !== 'user/message') return
      dispatchText(state, extractText(event.data?.content), session?.id)
    } catch {
      // 兜底通道失败不影响主流程。
    }
  })

  on('agent/pre-step', async (payload, next) => {
    const sessionId = resolveSessionId(payload)
    try {
      dispatchText(state, extractMessagesText(payload?.messages), sessionId)
    } catch {
      // 解析失败仍然放行请求。
    }

    const decision = await next()
    if (!decision || typeof decision !== 'object' || decision.kind !== 'enter') return decision

    // 宿主把非整句的 `/i-have-adhd` 转成了 skill 调用；看到标记就开启本会话。
    try {
      if (findSkillInvocation(decision.messages)) state.setEffective(sessionId, ON)
    } catch {
      // ignore
    }

    const transition = state.consumeTransition(sessionId)
    if (!transition.changed) return decision

    const reminder = createReminderMessage(
      transition.effective,
      join(config.skillDir, SKILL_NAME, 'SKILL.md'),
    )
    const messages = Array.isArray(decision.messages) ? [...decision.messages] : []
    const existing = messages.findIndex((message) => message?.source?.kind === REMINDER_SOURCE)
    if (existing === -1) messages.push(reminder)
    else messages[existing] = reminder
    return { ...decision, messages }
  })

  ctx.logger?.info?.(
    `[i-have-adhd] 已加载 — 默认 ${state.flagOn() ? 'on（flag 存在）' : 'off'}；flag：${flagPath}`,
  )
}

export default { name, inject, apply }
