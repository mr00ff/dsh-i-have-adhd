/**
 * 包内自检：vendor 与 skills 一致、上游元数据完整、版本同步、patch 可解析、
 * provider 能列出唯一技能。任何一项失败都以非零退出。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'

import { createProvider, splitFrontmatter } from '../index.js'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(SCRIPT_DIR)
const VENDOR = join(ROOT, 'vendor', 'i-have-adhd')
const VENDOR_SKILL = join(VENDOR, 'SKILL.md')
const VENDOR_LICENSE = join(VENDOR, 'LICENSE')
const VENDOR_META = join(VENDOR, 'UPSTREAM.json')
const SKILL = join(ROOT, 'skills', 'i-have-adhd', 'SKILL.md')

let failures = 0

function fail(message) {
  failures += 1
  console.error(`verify: ${message}`)
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(`无法解析 ${path}：${error.message}`)
    return undefined
  }
}

// 1. vendor 文件齐全，且没有夹带上游可执行资产（供应链边界）。
if (!existsSync(VENDOR_SKILL)) fail(`缺少 ${VENDOR_SKILL}`)
if (!existsSync(VENDOR_LICENSE)) fail(`缺少 ${VENDOR_LICENSE}`)
if (!existsSync(VENDOR_META)) fail(`缺少 ${VENDOR_META}`)

if (existsSync(VENDOR)) {
  const allowed = new Set(['SKILL.md', 'LICENSE', 'UPSTREAM.json'])
  for (const entry of readdirSync(VENDOR, { withFileTypes: true })) {
    if (!allowed.has(entry.name)) fail(`vendor 目录出现未允许的文件：${entry.name}`)
  }
}

// 2. 发布产物与 vendor 逐字节一致（sync-upstream 负责复制）。
if (existsSync(VENDOR_SKILL) && existsSync(SKILL)) {
  const vendorText = readFileSync(VENDOR_SKILL, 'utf8')
  const skillText = readFileSync(SKILL, 'utf8')
  if (vendorText !== skillText) fail('skills/i-have-adhd/SKILL.md 与 vendor 副本不一致，请运行 npm run sync')
  if (vendorText.trim() === '') fail('vendor SKILL.md 为空')
}

// 3. frontmatter 与规则锚点。
if (existsSync(SKILL)) {
  const parsed = splitFrontmatter(readFileSync(SKILL, 'utf8'))
  if (!parsed) {
    fail('skills/i-have-adhd/SKILL.md 缺少可解析的 frontmatter')
  } else {
    if (parsed.data.name !== 'i-have-adhd') fail(`frontmatter name 应为 i-have-adhd，实际 ${parsed.data.name}`)
    if (parsed.data['disable-model-invocation'] !== true) {
      fail('frontmatter 缺少 disable-model-invocation: true（模型不可主动调用）')
    }
    if (typeof parsed.data.description !== 'string' || parsed.data.description.trim() === '') {
      fail('frontmatter description 为空')
    }
    for (const anchor of ['Lead with the next action', 'Pre-send check', 'stop adhd mode']) {
      if (!parsed.body.includes(anchor)) fail(`规则正文缺少锚点：${anchor}`)
    }
  }
}

// 4. 上游元数据与版本同步。
const upstream = existsSync(VENDOR_META) ? readJson(VENDOR_META) : undefined
const pkg = readJson(join(ROOT, 'package.json'))
if (upstream) {
  for (const key of ['repo', 'commit', 'version']) {
    if (typeof upstream[key] !== 'string' || upstream[key] === '') fail(`UPSTREAM.json 缺少 ${key}`)
  }
  if (upstream.repo !== 'https://github.com/ayghri/i-have-adhd') fail(`UPSTREAM.json repo 非预期：${upstream.repo}`)
  if (!/^[0-9a-f]{40}$/.test(upstream.commit ?? '')) fail('UPSTREAM.json commit 不是完整 40 位 SHA')
}
if (pkg && upstream && pkg.version !== upstream.version) {
  fail(`package.json 版本 ${pkg.version} 与上游 ${upstream.version} 不一致`)
}

// 5. package.json 的入口与 bundle patch 真实存在。
if (pkg) {
  const main = join(ROOT, pkg.main ?? '')
  if (!pkg.main) fail('package.json 缺少 main')
  else if (!existsSync(main) || !statSync(main).isFile()) fail(`main 指向的文件不存在：${pkg.main}`)

  const patch = pkg.dsh?.bundle?.patch
  if (typeof patch !== 'string' || patch === '') fail('package.json 缺少 dsh.bundle.patch')
  else if (!existsSync(join(ROOT, patch))) fail(`dsh.bundle.patch 指向的文件不存在：${patch}`)
}

// 6. cordis.patch.yml 可解析且插入项正确。
const patchPath = join(ROOT, 'cordis.patch.yml')
if (!existsSync(patchPath)) {
  fail('缺少 cordis.patch.yml')
} else {
  try {
    const layers = parseYaml(readFileSync(patchPath, 'utf8'))
    const inserted = Array.isArray(layers) ? layers.flatMap((layer) => layer?.insert ?? []) : []
    const entry = inserted.find((item) => item?.id === 'i-have-adhd')
    if (!entry) fail('cordis.patch.yml 没有 insert id: i-have-adhd')
    else if (entry.name !== 'dsh-i-have-adhd') fail(`cordis.patch.yml name 应为 dsh-i-have-adhd，实际 ${entry.name}`)
  } catch (error) {
    fail(`cordis.patch.yml 不是合法 YAML：${error.message}`)
  }
}

// 7. provider 能列出唯一技能，且调用策略符合上游。
const provider = createProvider()
const candidates = await provider.list()
const list = Array.isArray(candidates) ? candidates : candidates.candidates
if (!Array.isArray(list) || list.length !== 1) {
  fail(`provider.list 应返回 1 个技能，实际 ${Array.isArray(list) ? list.length : '未知'}`)
} else {
  const candidate = list[0]
  if (candidate.name !== 'i-have-adhd') fail(`provider 技能名应为 i-have-adhd，实际 ${candidate.name}`)
  if (candidate.rank !== 600) fail(`provider rank 应为 600，实际 ${candidate.rank}`)
  if (candidate.provider !== 'i-have-adhd') fail(`provider 名应为 i-have-adhd，实际 ${candidate.provider}`)
  if (candidate.invocation?.modelInvocable !== false) fail('provider 应禁止模型主动调用（modelInvocable: false）')
  if (candidate.invocation?.userInvocable !== true) fail('provider 应允许用户调用（userInvocable: true）')
  const skill = await provider.get(candidate)
  if (!skill) fail('provider.get 未返回技能定义')
  else if (!skill.content.includes('Lead with the next action')) fail('provider.get 返回的正文缺少规则内容')
}

if (failures > 0) {
  console.error(`verify: ${failures} 项失败`)
  process.exit(1)
}

console.log('ok: vendor 一致、版本同步、patch 可解析、provider 正常')
