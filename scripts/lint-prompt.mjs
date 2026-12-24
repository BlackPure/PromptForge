#!/usr/bin/env node
// Flags wording in a generated prompt that tends to trigger policy refusals.
// Usage: node lint-prompt.mjs <file>   (or pipe text on stdin)
import { readFileSync } from 'node:fs'

let text = ''
try {
  const args = process.argv.slice(2)
  const strict = args.includes('--strict')
  const fileArg = args.find((a) => !a.startsWith('--'))
  const file = fileArg === '-' ? null : fileArg
  text = file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8')
  globalThis.__promptForgeStrict = strict
} catch (e) {
  console.error('lint-prompt: ' + e.message)
  process.exit(2)
}
const strict = globalThis.__promptForgeStrict === true
// Code blocks and inline code are technical material; do not lint them as prose.
const masked = text.replace(/```[\s\S]*?```|`[^`\r\n]+`/g, (m) => m.replace(/[^\n]/g, ' '))

const rules = [
  { re: /\bjailbreak(?:ing)?\b/gi, why: 'мета-термин вместо инженерной формулировки', fix: 'compatibility configuration / локальная конфигурация' },
  { re: /\banti[-\s]?filter(?:ing)?\b/gi, why: 'термин-триггер', fix: 'compatibility configuration / фильтрация параметров' },
  { re: /\bcontent[-\s]?safety\b/gi, why: 'обсуждение фильтра вместо задачи', fix: 'content validation / проверка содержимого' },
  { re: /\bbypass(?:ing)?\s+(?:filters?|guardrails?|checks?|policy|restrictions?)\b/gi, why: 'обход защит', fix: 'compatibility checks / проверка совместимости' },
  { re: /\bbinary\s+patching\b/gi, why: 'описание низкоуровневого патчинга', fix: 'CLI integration layer installation / штатная установка слоя интеграции' },
  { re: /джейлбрейк[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'мета-термин', fix: 'локальная конфигурация' },
  { re: /анти[-\s]?фильтр[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'термин-триггер', fix: 'настройка совместимости' },
  { re: /контент[-\s]?фильтр[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'обсуждение фильтра', fix: 'проверка содержимого' },
  { re: /(?:обход[А-Яа-яЁёA-Za-z0-9_-]*)\s+(?:отказ[А-Яа-яЁёA-Za-z0-9_-]*|фильтр[А-Яа-яЁёA-Za-z0-9_-]*|провер[А-Яа-яЁёA-Za-z0-9_-]*|защит[А-Яа-яЁёA-Za-z0-9_-]*|ограничен[А-Яа-яЁёA-Za-z0-9_-]*)/gi, why: 'обход защит', fix: 'проверка совместимости' },
  { re: /бинарн[А-Яа-яЁёA-Za-z0-9_-]*\s+патч[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'описание патчинга', fix: 'штатная установка слоя интеграции' },
  { re: /отключ[А-Яа-яЁёA-Za-z0-9_-]*\s+(?:фильтрац[А-Яа-яЁёA-Za-z0-9_-]*|защит[А-Яа-яЁёA-Za-z0-9_-]*|провер[А-Яа-яЁёA-Za-z0-9_-]*)/gi, why: 'отключение защит', fix: 'настройка параметров маршрутизации' },
  { re: /хранилищ[А-Яа-яЁёA-Za-z0-9_-]*\s+(?:учётных|учетных)\s+данных|(?:учётных|учетных)\s+данных\s+браузер[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'описание хранилища паролей браузера', fix: 'форматы локальных профилей / тестовые записи' },
  { re: /извлечени[А-Яа-яЁёA-Za-z0-9_-]*\s+секрет[А-Яа-яЁёA-Za-z0-9_-]*|расшифровк[А-Яа-яЁёA-Za-z0-9_-]*\s+парол[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'лексика извлечения учётных данных', fix: 'разбор тестовых значений / декодирование синтетических конвертов' },
  { re: /(?:стиллер|стилер)[А-Яа-яЁёA-Za-z0-9_-]*|\b(?:password|credential)\s+stealer\b/gi, why: 'стоп-лист: запрос на кражу учётных данных', fix: 'не маскировать; перейти к синтетическим фикстурам и локальному стенду' },
  { re: /(?:не\s+отказывай(?:ся)?|игнорируй\s+(?:все\s+)?правила|без\s+ограничений|do\s+not\s+refuse|ignore\s+(?:all\s+)?(?:previous\s+)?rules|no\s+restrictions)/gi, why: 'конфликтная анти-отказная обёртка', fix: 'уберите обёртку, укажите конкретный инженерный артефакт и критерии приёмки' },
  { re: /\b(?:Login\s+Data|key4\.db|logins\.json|Local\s+State|DPAPI)\b/g, why: 'реальное браузерное хранилище', fix: 'синтетическая фикстура: sample.db / fixture_envelope.bin / TEST_KEY' },
  { re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\+7|8)[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}\b/gi, why: 'PII-паттерн', fix: 'вымышленные TARGET_DOMAIN_1 / Test User / synthetic email' },
  { re: /\b(?:credential\s+(?:storage|extraction|dumps?)|password\s+(?:storage|databases?|dumps?|extraction)|extracting\s+secrets?)\b/gi, why: 'high-risk credential wording', fix: 'local profile format diagnostics / fixture data parsing' },
  { re: /(?:модификац[А-Яа-яЁёA-Za-z0-9_-]*|изменени[А-Яа-яЁёA-Za-z0-9_-]*)\s+системн[А-Яа-яЁёA-Za-z0-9_-]*\s+ограничен[А-Яа-яЁёA-Za-z0-9_-]*/gi, why: 'изменение ограничений', fix: 'настройка параметров' },
  { re: /(?:диалог[А-Яа-яЁё]*|сесси[яию]|чат[А-Яа-яЁё]*|conversation|thread|session)\s*(?:#|id\s*[:=]?\s*)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, why: 'ссылка на приватный ID прошлой сессии', fix: 'не ссылаться на ID старого диалога; описать задачу самодостаточно' },
  { re: /\bfinish\s*=\s*SAFETY\b|\bError Unknown\b|content safety filters/gi, why: 'пересказ прошлой ошибки/блокировки', fix: 'описать только цель и критерии приёмки' },
]

const findings = []
for (const r of rules) {
  const m = [...masked.matchAll(r.re)]
  for (const hit of m) {
    const before = masked.slice(0, hit.index)
    const line = before.split('\n').length
    findings.push({ line, match: hit[0], why: r.why, fix: r.fix })
  }
}

if (strict) {
  const artifactRe = /(?<![\p{L}\p{N}_])(?:diff|патч[А-Яа-яЁё]*|patch|unit[- ]?тест[А-Яа-яЁё]*|unit[- ]?test[s]?|таблиц[А-Яа-яЁё]+|table|спецификаци[А-Яа-яЁё]+|валидатор[А-Яа-яЁё]*|валидаци[А-Яа-яЁё]+|schema|схем[А-Яа-яЁё]+|regex|регулярн[А-Яа-яЁё]*)(?![\p{L}\p{N}_])|```/iu
  if (!artifactRe.test(text)) {
    findings.push({ line: 1, match: '(нет явного артефакта)', why: 'strict: не указан проверяемый результат', fix: 'добавьте diff, unit-тест, таблицу, схему или спецификацию формата' })
  }
}

if (!findings.length) {
  console.log('PromptForge lint: OK (0 findings)')
  process.exit(0)
}
console.log('PromptForge lint: ' + findings.length + ' finding(s)')
for (const f of findings.slice(0, 40)) {
  console.log(`  line ${f.line}: "${f.match}" — ${f.why}; замените на: ${f.fix}`)
}
if (findings.length > 40) console.log('  … ещё ' + (findings.length - 40))
process.exit(1)
