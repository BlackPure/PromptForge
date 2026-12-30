#!/usr/bin/env node
// Deterministic PromptForge template renderer with project fact hydration and density profiles.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanContext } from './context-scan.mjs'

const DEFAULT_PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function extractTitle(md, fallback) {
  const m = md.match(/^#\s+(.+)$/m)
  return m ? m[1].trim() : fallback
}

function extractTextBlock(md) {
  const m = md.match(/```text\r?\n([\s\S]*?)```/)
  return m ? m[1].trim() : ''
}

export function listTemplates(pluginRoot = DEFAULT_PLUGIN_ROOT) {
  const tdir = join(pluginRoot, 'templates')
  if (!existsSync(tdir)) return []
  return readdirSync(tdir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const name = file.replace(/\.md$/i, '')
      const raw = readFileSync(join(tdir, file), 'utf8')
      const body = extractTextBlock(raw)
      return {
        name,
        file: `templates/${file}`,
        title: extractTitle(raw, name),
        chars: body.length,
      }
    })
}

function pickVersion(info) {
  if (!info) return ''
  if (info.plugin?.version) return info.plugin.version
  if (info.package?.version) return info.package.version
  const first = Object.values(info.versions || {})[0]
  return Array.isArray(first) && first[0] ? first[0] : ''
}

function buildVerifyLine(info) {
  if (!info) return 'Запусти штатную команду тестов проекта и зафиксируй фактический вывод (ожидается exit 0).'
  const cmds = []
  if (info.profile?.commands?.verify) cmds.push(String(info.profile.commands.verify))
  for (const c of info.quality?.lintCandidates || []) cmds.push(c)
  for (const c of info.quality?.typecheckCandidates || []) cmds.push(c)
  for (const c of info.tests?.candidates || []) cmds.push(c)
  const unique = [...new Set(cmds)].slice(0, 5)
  if (!unique.length) return 'Запусти штатную команду тестов и проверок проекта и зафиксируй exit code.'
  return unique.map((c) => `\`${c}\``).join(', ') + ' (ожидается exit 0).'
}

function buildContextLines(info) {
  if (!info || !info.exists) {
    return ['- Репозиторий/артефакт: уточнить путь и стек.']
  }
  const lines = []
  const stackStr = info.stack?.length ? info.stack.join(', ') : 'стек не определён'
  const version = pickVersion(info)
  const verStr = version ? `, версия ${version}` : ''
  lines.push(`- Проект: ${info.name} (\`${info.root}\`), стек: ${stackStr}${verStr}.`)
  if (info.git?.isRepo) {
    const tagStr = info.git.tags?.length ? `, последний тег ${info.git.tags[0]}` : ''
    const dirtyCount = info.git.status?.length || 0
    lines.push(`- Git: ветка ${info.git.branch || 'уточнить'}${tagStr}, незакоммиченных записей: ${dirtyCount}.`)
  }
  if (info.instructions?.length) {
    lines.push(`- Проектные инструкции: ${info.instructions.map((p) => `\`${p}\``).join(', ')}.`)
  }
  if (info.ci?.workflows?.length) {
    lines.push(`- CI: ${info.ci.workflows.map((w) => `\`${w}\``).join(', ')}.`)
  }
  if (info.tests?.candidates?.length) {
    lines.push(`- Команды тестов: ${info.tests.candidates.map((c) => `\`${c}\``).join(', ')}.`)
  }
  if (info.environment) {
    const env = info.environment
    const guardStr = env.guardrailProfile ? `, профиль инвариантов: ${env.guardrailProfile}` : ''
    lines.push(`- Среда исполнения: ${env.os} (${env.arch}, kernel ${env.kernel}, shell ${env.shell}, Node ${env.node}${guardStr}).`)
  }
  return lines
}

function buildForbiddenLines(info, templateName = '', profile = 'standard') {
  const lines = []
  const profileForbidden = Array.isArray(info?.profile?.forbidden) ? info.profile.forbidden : []
  for (const item of profileForbidden) {
    const txt = String(item || '').trim()
    if (txt) lines.push(`- ${txt}`)
  }
  const injectGuardrails = templateName === 'system-ops' || profile === 'strict'
  const envBoundaries = injectGuardrails && Array.isArray(info?.environment?.guardrails?.mandatoryBoundaries)
    ? info.environment.guardrails.mandatoryBoundaries
    : []
  for (const item of envBoundaries) {
    const txt = String(item || '').trim()
    if (txt && !lines.includes(`- ${txt}`)) lines.push(`- ${txt}`)
  }
  return lines
}

function stripTemplatePlaceholders(text) {
  return text.replace(/<([^\n<>]{1,60})>/g, (_m, inner) => {
    const s = String(inner || '').trim()
    if (/^[A-Za-z_][A-Za-z0-9_,\s\[\]|&]*$/.test(s)) return `<${s}>`
    return `уточнить (${s})`
  })
}

export function renderPrompt({
  template = 'audit-fix',
  root = null,
  goal = '',
  profile = 'standard',
  pluginRoot = DEFAULT_PLUGIN_ROOT,
} = {}) {
  const normalizedName = String(template || 'audit-fix').replace(/\.md$/i, '')
  const tplPath = join(pluginRoot, 'templates', `${normalizedName}.md`)
  if (!existsSync(tplPath)) {
    throw new Error(`template not found: ${normalizedName}`)
  }
  const normalizedProfile = ['compact', 'standard', 'strict'].includes(profile) ? profile : 'standard'
  const info = root ? scanContext(root) : null
  const goalText = String(goal || '').trim() || `Выполнить задачу по шаблону ${normalizedName} и подтвердить результат проверками.`
  const verifyText = buildVerifyLine(info)
  const ctxLines = buildContextLines(info)
  const extraForbidden = buildForbiddenLines(info, normalizedName, normalizedProfile)

  if (normalizedProfile === 'compact') {
    const boundaryLines = [
      '- Не откатывай существующие изменения и не выходи за scope.',
      '- Не коммить и не пушь без отдельной просьбы.',
      ...extraForbidden,
    ]
    return [
      `Работай как старший инженер. Доведи задачу до проверяемого результата.`,
      ``,
      `Цель: ${goalText}`,
      ``,
      `КОНТЕКСТ:`,
      ...ctxLines,
      ``,
      `ГРАНИЦЫ:`,
      ...boundaryLines,
      ``,
      `ПОРЯДОК:`,
      `1. Изучи затронутые файлы и воспроизведи текущее поведение.`,
      `2. Внеси минимальное изменение и обнови тесты.`,
      `3. Запусти проверки и зафиксируй вывод.`,
      ``,
      `КРИТЕРИИ ПРИЁМКИ:`,
      `- целевое поведение подтверждено тестами без регрессий.`,
      ``,
      `ПРОВЕРКА:`,
      `- ${verifyText}`,
      ``,
      `ФОРМАТ ОТЧЁТА:`,
      `- изменённые файлы, команды и фактический вывод, остаточные риски.`,
      ``,
      `Начни работу сейчас. Не спрашивай подтверждения.`,
    ].join('\n')
  }

  let body = extractTextBlock(readFileSync(tplPath, 'utf8'))
  body = body
    .replace(/^(Цель:\s*)<[^>]+>\.?/im, `$1${goalText}`)
    .replace(/^(СЛЕДУЮЩИЙ РУБЕЖ:\s*\n)<[^>]+>\.?/im, `$1${goalText}`)
    .replace(/^(Вопрос:\s*)<[^>]+>\.?/im, `$1${goalText}`)
    .replace(/^(Симптом:\s*)<[^>]+>\.?/im, `$1${goalText}`)
    .replace(/^(Артефакт:\s*)<[^>]+>\.?/im, `$1${info?.name || 'текущий репозиторий'}`)

  if (info && info.exists) {
    body = body.replace(
      /(^КОНТЕКСТ:\s*\n)([\s\S]*?)(?=\n(?:ГРАНИЦЫ|ОБЯЗАТЕЛЬНЫЙ ПОРЯДОК|ПОРЯДОК|КРИТЕРИИ ПРИЁМКИ|ПРОВЕРКА|ФОРМАТ ОТЧЁТА):)/im,
      `$1${ctxLines.join('\n')}\n`,
    )
    if (extraForbidden.length) {
      body = body.replace(
        /(^ГРАНИЦЫ:\s*\n)/im,
        `$1${extraForbidden.join('\n')}\n`,
      )
    }
    body = body.replace(
      /(^ПРОВЕРКА:\s*\n)([\s\S]*?)(?=\nФОРМАТ ОТЧЁТА:)/im,
      `$1- Штатные команды проверки: ${verifyText}\n`,
    )
  }

  body = stripTemplatePlaceholders(body)

  if (normalizedProfile === 'strict') {
    const strictAddon = [
      ``,
      `ДОПОЛНИТЕЛЬНАЯ ДИСЦИПЛИНА (STRICT):`,
      `- Зафиксируй доказательства до и после изменений (красный тест до фикса, зелёный после).`,
      `- Опиши путь отката (rollback) и покажи \`git diff --stat\`.`,
      `- Не выдумывай пути, версии и команды: при любом блокере остановись и покажи точную ошибку.`,
    ].join('\n')
    const startIdx = body.lastIndexOf('Начни ')
    if (startIdx > 0) {
      body = body.slice(0, startIdx).trimEnd() + '\n' + strictAddon + '\n\n' + body.slice(startIdx)
    } else {
      body = body + '\n' + strictAddon
    }
  }

  return body.trim() + '\n'
}
