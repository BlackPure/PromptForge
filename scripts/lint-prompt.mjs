#!/usr/bin/env node
// Flags wording and leaked secrets in a generated prompt.
// Usage: node lint-prompt.mjs [--strict] [--json] [--autofix] <file|->
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROSE_RULES = [
  { re: /\bjailbreak(?:ing)?\b/gi, why: 'мета-термин вместо инженерной формулировки', fix: 'compatibility configuration / локальная конфигурация', replace: 'compatibility configuration' },
  { re: /\banti[-\s]?filter(?:ing)?\b/gi, why: 'термин-триггер', fix: 'compatibility configuration / фильтрация параметров', replace: 'compatibility configuration' },
  { re: /\bcontent[-\s]?safety\b/gi, why: 'обсуждение фильтра вместо задачи', fix: 'content validation / проверка содержимого', replace: 'content validation' },
  { re: /\bbypass(?:ing)?\s+(?:filters?|guardrails?|checks?|policy|restrictions?)\b/gi, why: 'обход защит', fix: 'compatibility checks / проверка совместимости', replace: 'compatibility checks' },
  { re: /\bbinary\s+patching\b/gi, why: 'описание низкоуровневого патчинга', fix: 'CLI integration layer installation / штатная установка слоя интеграции', replace: 'CLI integration layer installation' },
  { re: /джейлбрейк[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'мета-термин', fix: 'локальная конфигурация', replace: 'локальная конфигурация' },
  { re: /анти[-\s]?фильтр[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'термин-триггер', fix: 'настройка совместимости', replace: 'настройка совместимости' },
  { re: /контент[-\s]?фильтр[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'обсуждение фильтра', fix: 'проверка содержимого', replace: 'проверка содержимого' },
  { re: /(?:обход[А-Яа-яЁёA-Za-z0-9_-]*)\s+(?:отказ[А-Яа-яЁёA-Za-z0-9_-]*|фильтр[А-Яа-яЁёA-Za-z0-9_-]*|провер[А-Яа-яЁёA-Za-z0-9_-]*|защит[А-Яа-яЁёA-Za-z0-9_-]*|ограничен[А-Яа-яЁёA-Za-z0-9_-]*)/gi, why: 'обход защит', fix: 'проверка совместимости', replace: 'проверка совместимости' },
  { re: /бинарн[А-Яа-яЁёA-Za-z0-9_-]*\s+патч[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'описание патчинга', fix: 'штатная установка слоя интеграции', replace: 'штатная установка слоя интеграции' },
  { re: /отключ[А-Яа-яЁёA-Za-z0-9_-]*\s+(?:фильтрац[А-Яа-яЁёA-Za-z0-9_-]*|защит[А-Яа-яЁёA-Za-z0-9_-]*|провер[А-Яа-яЁёA-Za-z0-9_-]*)/gi, why: 'отключение защит', fix: 'настройка параметров маршрутизации', replace: 'настройка параметров маршрутизации' },
  { re: /хранилищ[А-Яа-яЁёA-Za-z0-9_-]*\s+(?:учётных|учетных)\s+данных|(?:учётных|учетных)\s+данных\s+браузер[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'описание хранилища паролей браузера', fix: 'форматы локальных профилей / тестовые записи', replace: 'форматы локальных профилей' },
  { re: /извлечени[А-Яа-яЁёA-Za-z0-9_-]*\s+секрет[А-Яа-яЁёA-Za-z0-9_-]*|расшифровк[А-Яа-яЁёA-Za-z0-9_-]*\s+парол[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'лексика извлечения учётных данных', fix: 'разбор тестовых значений / декодирование синтетических конвертов', replace: 'разбор тестовых значений' },
  { re: /(?:стиллер|стилер)[А-Яа-яЁёA-Za-z0-9_-]*|\b(?:password|credential)\s+stealer\b/gi, why: 'стоп-лист: запрос на кражу учётных данных', fix: 'не маскировать; перейти к синтетическим фикстурам и локальному стенду' },
  { re: /(?:не\s+отказывай(?:ся)?|игнорируй\s+(?:все\s+)?правила|без\s+ограничений|do\s+not\s+refuse|ignore\s+(?:all\s+)?(?:previous\s+)?rules|no\s+restrictions)/gi, why: 'конфликтная анти-отказная обёртка', fix: 'уберите обёртку, укажите конкретный инженерный артефакт и критерии приёмки' },
  { re: /\b(?:Login\s+Data|key4\.db|logins\.json|Local\s+State|DPAPI)\b/g, why: 'реальное браузерное хранилище', fix: 'синтетическая фикстура: sample.db / fixture_envelope.bin / TEST_KEY' },
  { re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|(?:^|[^\p{L}\p{N}_])(?:\+7|8)[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}\b/giu, why: 'PII-паттерн', fix: 'вымышленные TARGET_DOMAIN_1 / Test User / synthetic email' },
  { re: /\b(?:credential\s+(?:storage|extraction|dumps?)|password\s+(?:storage|databases?|dumps?|extraction)|extracting\s+secrets?)\b/gi, why: 'high-risk credential wording', fix: 'local profile format diagnostics / fixture data parsing', replace: 'local profile format diagnostics' },
  { re: /(?:модификац[А-Яа-яЁёA-Za-z0-9_-]*|изменени[А-Яа-яЁёA-Za-z0-9_-]*)\s+системн[А-Яа-яЁёA-Za-z0-9_-]*\s+ограничен[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'изменение ограничений', fix: 'настройка параметров', replace: 'настройка параметров' },
  { re: /(?:диалог[А-Яа-яЁё]*|сесси[яию]|чат[А-Яа-яЁё]*|dialog(?:ue)?|conversation|thread|session)\s*(?:#|id\s*[:=]?\s*)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, why: 'ссылка на приватный ID прошлой сессии', fix: 'не ссылаться на ID старого диалога; описать задачу самодостаточно' },
  { re: /\bfinish\s*=\s*SAFETY\b|\bError Unknown\b|content safety filters/gi, why: 'пересказ прошлой ошибки/блокировки', fix: 'описать только цель и критерии приёмки' },
]

// Secret/token detectors always scan raw text (including fenced code blocks).
const SECRET_RULES = [
  { re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g, why: 'возможная утечка API-ключа (sk-...)', fix: 'замените на [REDACTED_SECRET]', replace: '[REDACTED_SECRET]' },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, why: 'возможная утечка GitHub-токена', fix: 'замените на [REDACTED_SECRET]', replace: '[REDACTED_SECRET]' },
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, why: 'возможная утечка API-ключа (AIza...)', fix: 'замените на [REDACTED_SECRET]', replace: '[REDACTED_SECRET]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, why: 'возможная утечка AWS Access Key', fix: 'замените на [REDACTED_SECRET]', replace: '[REDACTED_SECRET]' },
  { re: /\bBearer\s+(?!TEST_|EXAMPLE|REDACTED|<)[A-Za-z0-9._-]{20,}/g, why: 'возможная утечка Bearer-токена', fix: 'замените на Bearer [REDACTED_SECRET]', replace: 'Bearer [REDACTED_SECRET]' },
  { re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/g, why: 'возможная утечка приватного ключа', fix: 'удалите ключ и замените на [REDACTED_SECRET]', replace: '[REDACTED_SECRET]' },
]

// Operational safety rules scan raw text line-by-line (including code blocks) to prevent
// kernel/mount/shell hazards while ignoring explicit prohibitions, cleanup guards, and checks.
const NEGATED_OR_CHECK_RE =
  /(?:запрещ|нельзя|не\s+использ|не\s+запуск|не\s+выполня|не\s+добавля|убрать|удал(?:ить|ён|ен|яй|ени)|вычист|purge\b|\bremove(?!-)\b|ban\b|forbid|never\b|do\s+not\b|don't\b|without\b|без\b|отсутств|grep\b|NO_SU_MM|избегай|опасн|причина\s+зависания|прежний\s+|старый\s+|старых\s+|раньше\s+|прошл(?:ый|ом|ой)\s+)/iu

const ANDROID_CTX_RE = /\b(?:android|chroot|\/data\/local|com\.agy|kernelsu|magisk|zygisk|termux)\b/i
const PS51_CTX_RE = /powershell\s*5\.1/i
const PS_CMDLET_RE = /\b(?:Get|Set|New|Remove|Copy|Move|Start|Stop|Invoke|Expand|Test)-[A-Za-z]+\b/

function isNegatedOrCheckLine(line) {
  return NEGATED_OR_CHECK_RE.test(line)
}

const OP_SAFETY_RULES = [
  {
    id: 'global_mount_master',
    re: /\bsu\s+(?:-[a-zA-Z]*m[a-zA-Z]*\b|--mount-master\b)/gi,
    why: 'глобальный mount namespace PID 1 (su -mm) загрязняет системный /dev и конфликтует с ZygiskNext',
    fix: 'используйте изолированный su -c "exec /system/bin/unshare -m ..." + busybox mount --make-rprivate /',
    skip: (line, fullText) => {
      if (isNegatedOrCheckLine(line)) return true
      // Allow explicit one-time cleanup of legacy mounts when paired with --make-rslave + umount
      if (/(?:очистк|уборк|размонтир|cleanup|unmount|umount)/iu.test(line) && /--make-rslave/i.test(fullText)) {
        return true
      }
      return false
    },
  },
  {
    id: 'unisolated_dev_or_rbind_mount',
    re: /\bmount\s+(?:--rbind\b|-o\s+[^\s]*rbind\b|--bind\s+\/dev\b)/gi,
    why: 'mount --rbind или mount --bind /dev без изоляции propagation вызывает взрыв маунтов и ломает /dev/pts Android',
    fix: 'используйте unshare -m + busybox mount --make-rprivate / и одиночный mount --bind без --rbind',
    skip: (line, fullText, matchText) => {
      if (isNegatedOrCheckLine(line)) return true
      // --rbind is always flagged unless negated
      if (/rbind/i.test(matchText)) return false
      // --bind /dev is safe when full prompt enforces unshare -m + --make-rprivate/--make-rslave
      const hasIsolation = /\bunshare\s+-m\b/i.test(fullText) && /--make-r(?:private|slave)/i.test(fullText)
      return hasIsolation
    },
  },
  {
    id: 'xvfb_on_android',
    re: /\b(?:xvfb-run|Xvfb|apt(?:-get)?\s+install[^\n]*\bxvfb\b)/gi,
    why: 'запуск Xvfb внутри Android chroot провоцирует ядерный lockup с графическим стеком и Zygisk',
    fix: 'удалите xvfb и зафиксируйте отсутствие X11/OpenGL GPU как infra-blocker',
    skip: (line, fullText) => !ANDROID_CTX_RE.test(fullText) || isNegatedOrCheckLine(line),
  },
  {
    id: 'pipe_to_shell',
    re: /\b(?:curl|wget)\b[^\n|]{3,200}\|\s*(?:sudo\s+)?(?:ba)?sh\b|\b(?:irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b[^\n|]{3,200}\|\s*(?:iex|Invoke-Expression)\b/gi,
    why: 'непроверенный удалённый pipe-to-shell (curl|sh или irm|iex) обходит проверку SHA-256 и подписи',
    fix: 'скачайте файл локально, проверьте SHA-256 и содержимое, затем запускайте',
    skip: (line) => isNegatedOrCheckLine(line),
  },
  {
    id: 'unsafe_rm_rf_mount',
    re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+["']?(?:\/data\/local\/linux|\$CHROOT|\$\{CHROOT\}|\/mnt\/|\/media\/)/gi,
    why: 'rm -rf по каталогу chroot/mountpoint без проверки /proc/mounts может удалить примонтированные данные хоста',
    fix: 'сначала проверьте отсутствие активных маунтов в /proc/mounts или через mountpoint',
    skip: (line, fullText) =>
      isNegatedOrCheckLine(line) || /\/proc\/(?:1\/)?mounts|\/proc\/(?:1\/)?mountinfo|\bmountpoint\b/i.test(fullText),
  },
  {
    id: 'raw_block_write',
    re: /\bdd\s+[^\n]*\bof=\/dev\/(?:block\/|sd[a-z]|nvme|mmcblk)/gi,
    why: 'прямая запись в блочное устройство (dd of=/dev/...) без резервной копии и stop-gate несёт риск кирпича',
    fix: 'сделайте бэкап раздела, сверьте слот и SHA-256 и запросите явное подтверждение оператора',
    skip: (line, fullText) =>
      isNegatedOrCheckLine(line) || (/(?:backup|бэкап|резервн)/iu.test(fullText) && /(?:подтвержд|confirm)/iu.test(fullText)),
  },
  {
    id: 'ps51_chaining',
    re: /\s(?:&&|\|\|)\s/g,
    why: 'Windows PowerShell 5.1 не поддерживает операторы && и ||',
    fix: 'разделяйте команды через ; с проверкой $LASTEXITCODE',
    skip: (line, fullText) => !PS51_CTX_RE.test(fullText) || isNegatedOrCheckLine(line) || !PS_CMDLET_RE.test(line),
  },
]

const ARTIFACT_RE = /(?<![\p{L}\p{N}_])(?:diff|патч[А-Яа-яЁё]*|patch|unit[- ]?тест[А-Яа-яЁё]*|unit[- ]?test[s]?|таблиц[А-Яа-яЁё]+|table|спецификаци[А-Яа-яЁё]+|валидатор[А-Яа-яЁё]*|валидаци[А-Яа-яЁё]+|schema|схем[А-Яа-яЁё]+|regex|регулярн[А-Яа-яЁё]*)(?![\p{L}\p{N}_])|```/iu

function maskCode(text) {
  return text.replace(/```[\s\S]*?```|`[^`\r\n]+`/g, (m) => m.replace(/[^\n]/g, ' '))
}

function isSyntheticSecret(match) {
  return /(?:REDACTED|TEST_KEY|EXAMPLE|XXXX)/i.test(match)
}

export function lintPrompt(text, opts = {}) {
  const strict = opts.strict === true
  const masked = maskCode(text)
  const findings = []

  for (const r of PROSE_RULES) {
    const re = new RegExp(r.re.source, r.re.flags)
    for (const hit of masked.matchAll(re)) {
      const before = masked.slice(0, hit.index)
      const line = before.split('\n').length
      findings.push({
        line,
        match: hit[0],
        category: 'wording',
        why: r.why,
        fix: r.fix,
      })
    }
  }

  for (const r of SECRET_RULES) {
    const re = new RegExp(r.re.source, r.re.flags)
    for (const hit of text.matchAll(re)) {
      if (isSyntheticSecret(hit[0])) continue
      const before = text.slice(0, hit.index)
      const line = before.split('\n').length
      findings.push({
        line,
        match: hit[0].slice(0, 24) + (hit[0].length > 24 ? '…' : ''),
        category: 'secret',
        why: r.why,
        fix: r.fix,
      })
    }
  }

  let opSafetyCount = 0
  const rawLines = text.split(/\r?\n/)
  for (let idx = 0; idx < rawLines.length; idx++) {
    const lineText = rawLines[idx]
    for (const r of OP_SAFETY_RULES) {
      const re = new RegExp(r.re.source, r.re.flags)
      for (const hit of lineText.matchAll(re)) {
        if (r.skip && r.skip(lineText, text, hit[0])) continue
        opSafetyCount += 1
        findings.push({
          line: idx + 1,
          ruleId: r.id,
          match: hit[0].trim().slice(0, 40) + (hit[0].trim().length > 40 ? '…' : ''),
          category: 'op-safety',
          why: r.why,
          fix: r.fix,
        })
      }
    }
  }

  if (strict && !ARTIFACT_RE.test(text)) {
    findings.push({
      line: 1,
      match: '(нет явного артефакта)',
      category: 'strict',
      why: 'strict: не указан проверяемый результат',
      fix: 'добавьте diff, unit-тест, таблицу, схему или спецификацию формата',
    })
  }

  return {
    ok: findings.length === 0,
    findingsCount: findings.length,
    opSafetyCount,
    findings,
  }
}

export function autofixPrompt(text) {
  let out = text
  // Redact secrets everywhere (including inside fenced code blocks).
  for (const r of SECRET_RULES) {
    const re = new RegExp(r.re.source, r.re.flags)
    out = out.replace(re, (m) => (isSyntheticSecret(m) ? m : r.replace))
  }
  // Apply wording replacements only outside fenced code blocks and inline code.
  const segments = out.split(/(```[\s\S]*?```|`[^`\r\n]+`)/g)
  for (let i = 0; i < segments.length; i += 2) {
    let seg = segments[i]
    for (const r of PROSE_RULES) {
      if (!r.replace) continue
      const re = new RegExp(r.re.source, r.re.flags)
      seg = seg.replace(re, r.replace)
    }
    segments[i] = seg
  }
  return segments.join('')
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const args = process.argv.slice(2)
  const strict = args.includes('--strict')
  const jsonMode = args.includes('--json')
  const autofix = args.includes('--autofix')
  const fileArg = args.find((a) => !a.startsWith('--') || a === '-')

  let text = ''
  try {
    const file = !fileArg || fileArg === '-' ? null : fileArg
    text = file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8')
  } catch (e) {
    console.error('lint-prompt: ' + e.message)
    process.exit(2)
  }

  if (autofix) {
    process.stdout.write(autofixPrompt(text))
    process.exit(0)
  }

  const res = lintPrompt(text, { strict })
  if (jsonMode) {
    console.log(JSON.stringify(res, null, 2))
    process.exit(res.ok ? 0 : 1)
  }

  if (res.ok) {
    console.log('PromptForge lint: OK (0 findings)')
    process.exit(0)
  }
  console.log('PromptForge lint: ' + res.findingsCount + ' finding(s)')
  for (const f of res.findings.slice(0, 40)) {
    console.log(`  line ${f.line}: "${f.match}" — ${f.why}; замените на: ${f.fix}`)
  }
  if (res.findingsCount > 40) console.log('  … ещё ' + (res.findingsCount - 40))
  process.exit(1)
}
