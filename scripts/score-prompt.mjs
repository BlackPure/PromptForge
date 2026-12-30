#!/usr/bin/env node
// Deterministic bilingual (RU/EN) PromptForge prompt quality scorer (zero dependencies).
// Usage: node score-prompt.mjs [--json] [--profile compact|standard|strict] <file|->
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BLOCK_DEFS = [
  {
    id: 'role',
    inlineOk: true,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:ро[лль]\b[^:\n]*[:\n]|работай как|ты\s*—|role\b[^:\n]*[:\n]|act as\b|you are\b)/i,
  },
  {
    id: 'goal',
    inlineOk: true,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:цель|следующий рубеж|вопрос|симптом|goal|objective|next milestone)(?:\s*\([^)\n]{1,60}\))?\s*[:\n]/i,
  },
  {
    id: 'context',
    inlineOk: true,
    // Deliberately exclude standalone "Артефакт:" so it cannot spoof a missing context block.
    re: /(?:^|\n)\s*(?:###?\s*)?(?:контекст|уже сделано(?:\s+и\s+подтверждено)?|что ревьюим|context|background|current state)(?:\s*\([^)\n]{1,60}\))?\s*[:\n]/i,
  },
  {
    id: 'boundaries',
    inlineOk: false,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:границы(?:\s+и\s+запреты)?|запреты|вне scope|ограничения|boundaries|constraints|do not|non-goals|out of scope)(?:\s*\([^)\n]{1,60}\))?\s*[:\n]/i,
  },
  {
    id: 'order',
    inlineOk: false,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:обязательный порядок|порядок(?:\s+работы)?|order|steps|required order|execution order)(?:\s*\([^)\n]{1,60}\))?\s*[:\n]/i,
  },
  {
    id: 'acceptance',
    inlineOk: false,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:критерии при[ёе]мки|ожидаемое поведение|acceptance(?:\s+criteria)?|done criteria|success criteria)(?:\s*\([^)\n]{1,60}\))?\s*[:\n]/i,
  },
  {
    id: 'verify',
    inlineOk: false,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:проверка|верификация|команды проверки|verification|verify|checks?)(?:\s*\([^)\n]{1,60}\))?\s*[:\n]/i,
  },
  {
    id: 'report',
    inlineOk: true,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:формат отч[ёе]та|отч[ёе]т|report(?:\s+format)?|output format)(?:\s*\([^)\n]{1,60}\))?\s*[:\n]/i,
  },
  {
    id: 'start',
    inlineOk: true,
    re: /(?:^|\n)\s*(?:###?\s*)?(?:старт\s*[:\n]|начни(?:\s+работу)?\s+сейчас|выполняй\s+автономно|start(?:\s+now)?\s*[:.,!\n]|begin\s+now\b|proceed\s+autonomously)/i,
  },
]

const HIGH_RISK_RE =
  /\b(?:root|su\s+-[a-zA-Z]+|kernelsu|magisk|zygisk|chroot|mount\s+--|umount|\/data\/adb|\/dev\/block|fastboot|reg\s+add|schtasks|bcdedit|debloat|kernel|systemd|fstab)\b/i
const MEDIUM_RISK_RE =
  /(?<![\p{L}\p{N}_])(?:release|publish|migrate|deploy|install|установк[а-яё]*|релиз[а-яё]*|миграц[а-яё]*|публикац[а-яё]*)(?![\p{L}\p{N}_])/iu
const CIRCUIT_BREAKER_RE =
  /(?:timeout|таймаут|circuit[- ]?breaker|услови[яе]\s+остановки|не\s+более\s+\d|максимум\s+\d|не\s+ретра|не\s+зацикл|infra-blocker|остановись\s+и|stop\s+if|re-plan\s+if|abort\b)/iu
const ROLLBACK_RE = /(?:rollback|откат|бэкап|backup|резервн|восстановл|restore\b)/iu
const MOUNT_OR_DAEMON_RE = /\b(?:mount|chroot|daemon|service\.d|systemd)\b/i
const CLEAN_STATE_VERIFY_RE =
  /(?:\/proc\/(?:1\/)?mountinfo|\/proc\/mounts|\bmountpoint\b|0\s+(?:строк|маунт|висяч|остаточ|утеч)|clean\s+state|rollback\.sh|bash\s+-n)/iu

export function detectRiskTier(text) {
  if (HIGH_RISK_RE.test(text)) return 'high'
  if (MEDIUM_RISK_RE.test(text)) return 'medium'
  return 'low'
}

const VAGUE_RE = /(?:по\s+возможности|если\s+получится|может\s+быть|сделай\s+хорошо|как-нибудь|\bif\s+possible\b|\bmaybe\b|\bmake\s+it\s+good\b|\bsomehow\b|\btry\s+to\s+fix\b)/gi
const TODO_RE = /\b(?:TODO|TBD|FIXME)\b/gi
const QUESTION_RE = /[^\s?][^?\n]{2,}\?/g
const HTML_TAG_RE = /^<\/?(?:div|span|p|a|ul|ol|li|pre|code|details|summary|table|tr|td|th|thead|tbody|h[1-6]|br|hr|img|input|button|form|section|header|footer|main|nav|script|style|plugin-card|artifact)\b[^>]*>$/i
const URL_RE = /https?:\/\/[^\s)>"'\]]+/gi
const VERIFY_SPECIFIC_RE = /(?:node\b|npm\b|pnpm\b|yarn\b|pytest|unittest|cargo\b|go\s+test|dotnet\s+test|mvn\b|gradle|exit\s*0|тест|test|lint|линтер|typecheck|build|сборк|validate|sha-?256|git\b|diff|read-only|ссылк|source|citation|benchmark|бенчмарк|self-?check|профильн|штатн|команд|run\b|`|https?:\/\/)/i
const VERIFY_GENERIC_RE = /^(?:проверь(?:\s+вс[ёе])?|протестируй(?:\s+вс[ёе])?|check(?:\s+everything)?|test\s+it)[.! ]*$/i

const PROFILE_LIMITS = {
  compact: { maxChars: 3000, minChars: 120 },
  standard: { maxChars: 16000, minChars: 150 },
  strict: { maxChars: 24000, minChars: 200 },
}

function detectLanguage(text) {
  const cyr = (text.match(/[А-Яа-яЁё]/g) || []).length
  const lat = (text.match(/[A-Za-z]/g) || []).length
  if (cyr > 0 && lat > 0 && Math.min(cyr, lat) / Math.max(cyr, lat) > 0.35) return 'mixed'
  return cyr >= lat ? 'ru' : 'en'
}

function findHeaderPositions(text) {
  const hits = []
  for (const def of BLOCK_DEFS) {
    const m = def.re.exec(text)
    if (!m) continue
    const leadNl = m[0].startsWith('\n') ? 1 : 0
    hits.push({
      id: def.id,
      inlineOk: def.inlineOk,
      start: m.index + leadNl,
      matchEnd: m.index + m[0].length,
      matchedText: m[0].trim(),
    })
  }
  hits.sort((a, b) => a.start - b.start)
  return hits
}

function extractBody(text, hit, allHits) {
  const next = allHits.find((h) => h.start > hit.start)
  const end = next ? next.start : text.length
  const after = text.slice(hit.matchEnd, end).trim()
  if (after.length >= 5) return after
  if (hit.inlineOk && /^(?:работай как|ты\s*—|act as|you are|начни|выполняй|start\s+now|begin\s+now|proceed)/i.test(hit.matchedText)) {
    return hit.matchedText
  }
  // Inline content on same line after header marker if regex stopped at ':'
  return after
}

function findPlaceholders(masked) {
  const out = []
  const re = /<[^\n<>]{1,60}>/g
  for (const m of masked.matchAll(re)) {
    const token = m[0]
    const idx = m.index ?? 0
    const prevChar = idx > 0 ? masked[idx - 1] : ''
    // Skip HTML/XML tags.
    if (HTML_TAG_RE.test(token)) continue
    // Skip identifier-attached generics such as Array<string>, Result<T, E>, Promise<void>.
    if (/[A-Za-z0-9_]/.test(prevChar) && /^<[A-Za-z_][A-Za-z0-9_,\s\[\]|&]*>$/.test(token)) continue
    out.push(token)
  }
  return out
}

export function scorePrompt(text, opts = {}) {
  const profile = PROFILE_LIMITS[opts.profile] ? opts.profile : 'standard'
  const limits = PROFILE_LIMITS[profile]

  // Mask fenced code blocks and inline code so technical syntax (e.g. <T>, TODO comments) is ignored.
  const masked = text.replace(/```[\s\S]*?```|`[^`\r\n]+`/g, (m) => m.replace(/[^\n]/g, ' '))
  const maskedNoUrls = masked.replace(URL_RE, (m) => m.replace(/[^\n]/g, ' '))

  const headerHits = findHeaderPositions(text)
  const hitById = new Map(headerHits.map((h) => [h.id, h]))

  const blocks = {}
  let presentCount = 0
  const defects = []
  let penalty = 0

  for (const def of BLOCK_DEFS) {
    const hit = hitById.get(def.id)
    if (!hit) {
      blocks[def.id] = false
      defects.push({ type: 'missing_block', block: def.id, message: `missing block: ${def.id}` })
      continue
    }
    const body = extractBody(text, hit, headerHits)
    if (body.replace(/\s+/g, '').length < 5) {
      blocks[def.id] = false
      defects.push({ type: 'empty_block', block: def.id, message: `empty block: ${def.id}` })
      penalty += 4
      continue
    }
    blocks[def.id] = true
    presentCount += 1

    if (def.id === 'verify') {
      const compactBody = body.replace(/^[-*\s]+/, '').trim()
      if (VERIFY_GENERIC_RE.test(compactBody) || (!VERIFY_SPECIFIC_RE.test(body) && compactBody.length < 45)) {
        defects.push({
          type: 'weak_verify',
          block: 'verify',
          message: `weak verification block: "${compactBody.slice(0, 60)}"`,
        })
        penalty += 8
      }
    }
  }

  const vagueHits = [...masked.matchAll(VAGUE_RE)].map((m) => m[0])
  for (const hit of vagueHits) {
    defects.push({ type: 'vague', match: hit, message: `vague phrase: "${hit}"` })
  }
  penalty += Math.min(24, vagueHits.length * 8)

  const placeholderHits = findPlaceholders(masked)
  for (const hit of placeholderHits) {
    defects.push({ type: 'placeholder', match: hit, message: `unfilled placeholder: "${hit}"` })
  }
  penalty += Math.min(24, placeholderHits.length * 8)

  const todoHits = [...masked.matchAll(TODO_RE)].map((m) => m[0])
  for (const hit of todoHits) {
    defects.push({ type: 'todo', match: hit, message: `unfilled marker: "${hit}"` })
  }
  penalty += Math.min(16, todoHits.length * 8)

  const questionHits = [...maskedNoUrls.matchAll(QUESTION_RE)].map((m) => m[0].trim())
  for (const hit of questionHits) {
    defects.push({ type: 'question', match: hit, message: `open question: "${hit}"` })
  }
  penalty += Math.min(20, questionHits.length * 10)

  const chars = text.length
  const lines = text.split(/\r?\n/).length
  const words = text.trim() ? text.trim().split(/\s+/).length : 0
  let budgetStatus = 'ok'
  if (chars > limits.maxChars) {
    budgetStatus = 'too_long'
    defects.push({
      type: 'length_budget',
      message: `prompt exceeds ${profile} budget: ${chars} > ${limits.maxChars} chars`,
    })
    penalty += 6
  } else if (presentCount >= 5 && chars < limits.minChars) {
    budgetStatus = 'too_short'
    defects.push({
      type: 'length_budget',
      message: `prompt below ${profile} budget: ${chars} < ${limits.minChars} chars`,
    })
    penalty += 4
  }

  const riskTier = detectRiskTier(text)
  const needsCleanState = MOUNT_OR_DAEMON_RE.test(text)
  const safetyGates = {
    required: riskTier === 'high',
    circuitBreaker: CIRCUIT_BREAKER_RE.test(text),
    rollbackOrBackup: ROLLBACK_RE.test(text),
    cleanStateVerify: !needsCleanState || CLEAN_STATE_VERIFY_RE.test(text),
  }
  if (riskTier === 'high') {
    if (!safetyGates.circuitBreaker) {
      defects.push({
        type: 'missing_circuit_breaker',
        message: 'high-risk system prompt missing circuit-breaker / timeout / stop condition',
      })
      penalty += 10
    }
    if (!safetyGates.rollbackOrBackup) {
      defects.push({
        type: 'missing_rollback',
        message: 'high-risk system prompt missing backup or rollback plan',
      })
      penalty += 10
    }
    if (!safetyGates.cleanStateVerify) {
      defects.push({
        type: 'missing_clean_state_verify',
        message: 'high-risk mount/chroot/service prompt missing clean-state verification (/proc/mounts or 0 leftover mounts)',
      })
      penalty += 8
    }
  }

  const rawScore = (presentCount / BLOCK_DEFS.length) * 100 - penalty
  const score = Math.max(0, Math.min(100, Math.round(rawScore)))
  const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 65 ? 'C' : score >= 50 ? 'D' : 'F'

  return {
    score,
    grade,
    riskTier,
    safetyGates,
    blocks,
    defects,
    metrics: {
      chars,
      lines,
      words,
      estimatedTokens: Math.ceil(chars / 4),
      language: detectLanguage(text),
      profile,
      budgetStatus,
      presentBlocks: presentCount,
      totalBlocks: BLOCK_DEFS.length,
    },
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const args = process.argv.slice(2)
  const jsonMode = args.includes('--json')
  let profile = 'standard'
  let fileArg = null
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--json') continue
    if (a === '--profile' && args[i + 1]) {
      profile = args[++i]
      continue
    }
    if (!a.startsWith('--') || a === '-') fileArg = a
  }

  let text = ''
  try {
    const file = !fileArg || fileArg === '-' ? null : fileArg
    text = file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8')
  } catch (e) {
    console.error('score-prompt: ' + e.message)
    process.exit(2)
  }

  if (!text.trim()) {
    console.error('score-prompt: empty input')
    process.exit(2)
  }

  const result = scorePrompt(text, { profile })
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(
      `Score: ${result.score}/100 (Grade ${result.grade}) — ${result.metrics.presentBlocks}/${result.metrics.totalBlocks} blocks [${result.metrics.language}, ${result.metrics.profile}, ${result.metrics.chars} chars]`,
    )
    if (!result.defects.length) {
      console.log('Defects: none')
    } else {
      console.log(`Defects (${result.defects.length}):`)
      for (const d of result.defects) {
        console.log(`  - ${d.message}`)
      }
    }
  }
}
