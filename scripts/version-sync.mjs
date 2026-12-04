/**
 * 校验 package.json 版本与上游版本一致。
 *
 * 上游版本真源是 vendor/i-have-adhd/UPSTREAM.json 的 version 字段；
 * 该字段由 scripts/sync-upstream.mjs 从上游 .claude-plugin/plugin.json 读取并写入。
 * 上游仓库地址：https://github.com/ayghri/i-have-adhd
 */

import { readFileSync } from 'node:fs'

const packageUrl = new URL('../package.json', import.meta.url)
const upstreamUrl = new URL('../vendor/i-have-adhd/UPSTREAM.json', import.meta.url)

function readJson(url, label) {
  try {
    return JSON.parse(readFileSync(url, 'utf8'))
  } catch (error) {
    console.error(`version-sync: 无法读取 ${label}：${error.message}`)
    process.exit(1)
  }
}

const pkg = readJson(packageUrl, 'package.json')
const upstream = readJson(upstreamUrl, 'vendor/i-have-adhd/UPSTREAM.json')

if (typeof upstream.version !== 'string' || upstream.version === '') {
  console.error('version-sync: UPSTREAM.json 缺少 version')
  process.exit(1)
}

if (pkg.version !== upstream.version) {
  console.error(`version-sync: 版本不一致：package.json=${pkg.version}，上游=${upstream.version}`)
  process.exit(1)
}

console.log(`ok: version ${pkg.version}`)
