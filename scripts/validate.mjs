import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), '..')
const errors = []
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const need = (rel) => {
  if (!existsSync(join(root, rel))) { errors.push('missing: ' + rel); return false }
  return true
}

let pluginManifest = null
if (need('plugin.json')) {
  try { pluginManifest = JSON.parse(read('plugin.json')) } catch (e) { errors.push('plugin.json: ' + e.message) }
  if (pluginManifest) {
    for (const k of ['name', 'displayName', 'version', 'description', 'suggestedPrompts', 'category']) {
      if (!pluginManifest[k] || (Array.isArray(pluginManifest[k]) && !pluginManifest[k].length)) errors.push('plugin.json missing ' + k)
    }
    if (pluginManifest.name !== 'prompt-forge') errors.push('plugin name must be prompt-forge')
  }
}

if (existsSync(join(root, 'package.json'))) {
  let pkg
  try { pkg = JSON.parse(read('package.json')) } catch (e) { errors.push('package.json: ' + e.message) }
  if (pkg && pluginManifest && pkg.version !== pluginManifest.version) {
    errors.push(`version mismatch: plugin.json (${pluginManifest.version}) !== package.json (${pkg.version})`)
  }
}

if (need('rules/AGENTS.md')) {
  const t = read('rules/AGENTS.md')
  for (const s of ['только', 'Не задавай уточняющих вопросов', 'Не выполняй целевую задачу', 'Формат ответа']) {
    if (!t.toLowerCase().includes(s.toLowerCase())) errors.push('rules/AGENTS.md missing: ' + s)
  }
  for (const s of ['Интерактивный режим `/promptforge`', 'skills/promptforge/SKILL.md']) {
    if (!t.includes(s)) errors.push('rules/AGENTS.md missing interactive rule: ' + s)
  }
}

const skillDirs = existsSync(join(root, 'skills')) ? readdirSync(join(root, 'skills')) : []
if (skillDirs.length !== 1 || skillDirs[0] !== 'promptforge') {
  errors.push('skills/ must contain exactly one visible skill: promptforge (got: ' + skillDirs.join(', ') + ')')
}

if (need('references/prompt-forge.md')) {
  const t = read('references/prompt-forge.md')
  for (const h of ['## 0. Быстрый режим', '## 1. Назначение', '## 3. Архитектура', '## 5. Правила качества', '## 6. Контракт ответа', '## 7. Продолжение существующего диалога']) {
    if (!t.includes(h)) errors.push('references/prompt-forge.md missing heading: ' + h)
  }
  if (!t.includes('## 8. Нейтральные формулировки')) errors.push('references/prompt-forge.md missing neutral wording section')
}

if (need('skills/promptforge/SKILL.md')) {
  const t = read('skills/promptforge/SKILL.md')
  if (!/^---\s*\nname:\s*promptforge\s*\ndescription:/m.test(t)) errors.push('promptforge/SKILL.md bad frontmatter')
  for (const h of ['## 1. Вход и выход', '## 3. Сценарий интервью', '## 5. Что считать успехом']) {
    if (!t.includes(h)) errors.push('promptforge/SKILL.md missing heading: ' + h)
  }
  for (const s of ['/promptforge', 'Что хочешь?', 'A/B/C', 'решай сам', 'не выполняешь целевую задачу', 'Нейтральные формулировки', 'lint-prompt.mjs']) {
    if (!t.includes(s)) errors.push('promptforge/SKILL.md missing: ' + s)
  }
}

const tdir = join(root, 'templates')
if (existsSync(tdir)) {
  const files = readdirSync(tdir).filter((f) => f.endsWith('.md'))
  for (const f of files) {
    const t = readFileSync(join(tdir, f), 'utf8')
    if (!/```text[\s\S]*```/.test(t)) errors.push('template has no prompt code block: ' + f)
  }
  console.log('templates: ' + files.join(', '))
}

// The plugin must stay project-agnostic and free of hardcoded personal paths.
const personalPathPatterns = [
  /\b[A-Za-z]:\\(?:AIProjects|Users\\(?!<user>|your-user|username)[^\\\s"'`<>]+)/i,
  /\b[D-Zd-z]:\\[A-Za-z0-9._-]+/,
  /\/Users\/(?!<user>|your-user|username)[A-Za-z0-9._-]+/,
  /\/home\/(?!<user>|your-user|username)[A-Za-z0-9._-]+/,
]
const universalFiles = [
  'plugin.json', 'README.md', 'CHANGELOG.md', 'rules/AGENTS.md', 'skills/promptforge/SKILL.md',
  'references/prompt-forge.md', 'scripts/context-scan.mjs', 'scripts/lint-prompt.mjs', 'scripts/package.mjs',
  ...(existsSync(tdir) ? readdirSync(tdir).filter((f) => f.endsWith('.md')).map((f) => 'templates/' + f) : []),
]
for (const rel of universalFiles) {
  if (!existsSync(join(root, rel))) continue
  const t = readFileSync(join(root, rel), 'utf8')
  for (const re of personalPathPatterns) {
    const m = t.match(re)
    if (m) {
      errors.push(`personal/absolute path found in universal plugin asset: ${rel} ("${m[0]}")`)
      break
    }
  }
}

for (const rel of ['README.md', 'LICENSE', 'CHANGELOG.md', 'scripts/context-scan.mjs', 'scripts/lint-prompt.mjs', 'templates/release-publish.md', 'templates/next-step.md']) need(rel)

if (errors.length) {
  console.error('VALIDATION FAILED')
  for (const e of errors) console.error(' - ' + e)
  process.exit(1)
}
console.log('PromptForge manifest/rules/skill/templates: OK')
console.log('PromptForge universality: OK')
