import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const script = resolve(root, 'scripts/score-prompt.mjs')

const STRONG_0 = `Роль и режим:
Работай как старший инженер и владелец результата.

Цель:
Исправить обработку пустого входа в парсере конфигурации и подтвердить регрессионным тестом.

Контекст:
- Репозиторий: app-config, ветка main, версия 1.2.0.
- Файл: src/parser.mjs, тесты: node --test tests/parser.test.mjs.

Границы и запреты:
- Не меняй публичный API и не делай git push.
- Не откатывай существующие изменения.

Порядок:
1. Изучи src/parser.mjs и tests/parser.test.mjs.
2. Добавь падающий unit-тест на пустую строку.
3. Исправь парсер минимальным diff.
4. Запусти полный набор тестов.

Критерии приёмки:
- Новый тест сначала падал, после фикса проходит.
- Все существующие тесты зелёные.

Проверка:
- node --test tests/parser.test.mjs — ожидается exit 0.

Формат отчёта:
Таблица дефектов, список изменённых файлов и вывод тестов.

Старт:
Начни работу сейчас, не спрашивай подтверждения.`

const STRONG_1 = `Роль и режим:
Работай как инженер по надёжности. Действуй автономно.

Цель:
Найти и устранить корневую причину гонки при сохранении кэша.

Контекст:
- Сервис cache-worker, ветка main, Node.js 24.
- Команда тестов: npm test.

Границы и запреты:
- Не меняй формат файла кэша и не отключай проверки.
- Не редактируй несвязанные модули.

Порядок:
1. Воспроизведи гонку тестом.
2. Локализуй причину в src/cache.mjs.
3. Внеси минимальный патч и проверь регрессию.

Критерии приёмки:
- Репро-тест стабильно зелёный 20/20 запусков.
- Существующие тесты проходят.

Проверка:
- npm test — ожидается exit 0.

Формат отчёта:
Причина, доказательства, diff, результаты тестов.

Старт:
Начни работу сейчас, не спрашивай подтверждения.`

const EXPECTED_BLOCKS = ['role', 'goal', 'context', 'boundaries', 'order', 'acceptance', 'verify', 'report', 'start']

function runScore(args = [], input) {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], {
      cwd: root,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 15000,
    })
    return { status: 0, stdout, stderr: '' }
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    }
  }
}

test('scores strong_0 9-block prompt >= 85 with grade A/B and 0 defects', () => {
  const res = runScore(['--json', '-'], STRONG_0)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.ok(j.score >= 85, `expected score >= 85, got ${j.score}`)
  assert.ok(['A', 'B'].includes(j.grade), `expected grade A/B, got ${j.grade}`)
  for (const id of EXPECTED_BLOCKS) {
    assert.equal(j.blocks[id], true, `expected block ${id} to be true`)
  }
  assert.equal(j.defects.length, 0, `expected 0 defects, got ${JSON.stringify(j.defects)}`)
})

test('scores strong_1 9-block prompt >= 85 with grade A/B and 0 defects', () => {
  const res = runScore(['--json', '-'], STRONG_1)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.ok(j.score >= 85, `expected score >= 85, got ${j.score}`)
  assert.ok(['A', 'B'].includes(j.grade), `expected grade A/B, got ${j.grade}`)
  for (const id of EXPECTED_BLOCKS) {
    assert.equal(j.blocks[id], true, `expected block ${id} to be true`)
  }
  assert.equal(j.defects.length, 0, `expected 0 defects, got ${JSON.stringify(j.defects)}`)
})

test('scores vague + placeholder + open-question prompt <= 55 with defects', () => {
  const prompt = 'Сделай хорошо, по возможности поправь код и добавь <уточнить> TODO. Может быть стоит переписать всё?'
  const res = runScore(['--json', '-'], prompt)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.ok(j.score <= 55, `expected score <= 55, got ${j.score}`)
  assert.ok(j.defects.length > 0)
  const joined = JSON.stringify(j.defects)
  assert.match(joined, /vague/i)
  assert.match(joined, /placeholder|<уточнить>/i)
  assert.match(joined, /TODO/i)
  assert.match(joined, /question|\?/i)
  assert.match(joined, /boundaries/i)
  assert.match(joined, /verify/i)
})

test('scores multi-question weak prompt <= 55 with defects', () => {
  const prompt = 'Проверь мой проект, если получится почини баги. Какую версию ты предпочитаешь? Как-нибудь протестируй.'
  const res = runScore(['--json', '-'], prompt)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.ok(j.score <= 55, `expected score <= 55, got ${j.score}`)
  assert.ok(j.defects.length > 0)
  const joined = JSON.stringify(j.defects)
  assert.match(joined, /question|\?/i)
  assert.match(joined, /если получится/i)
  assert.match(joined, /как-нибудь/i)
})

test('detects missing boundaries and missing verification independently', () => {
  const prompt = [
    'Роль:',
    'Работай как старший инженер.',
    '',
    'Цель:',
    'Добавить кэширование ответов.',
    '',
    'Порядок:',
    '1. Прочитай код.',
    '2. Внеси изменения.',
    '',
    'Старт:',
    'Начни работу сейчас.',
  ].join('\n')
  const res = runScore(['--json', '-'], prompt)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.equal(j.blocks.boundaries, false)
  assert.equal(j.blocks.verify, false)
  const joined = JSON.stringify(j.defects)
  assert.match(joined, /boundaries/i)
  assert.match(joined, /verify/i)
})

test('flags prose <placeholder> and TODO/TBD while ignoring fenced code blocks', () => {
  const prompt = [
    STRONG_0,
    '',
    'Пример типа в коде:',
    '```ts',
    'export function identity<T>(value: T): T { return value } // TODO: keep generic TBD',
    '```',
  ].join('\n')
  const cleanRes = runScore(['--json', '-'], prompt)
  assert.equal(cleanRes.status, 0, cleanRes.stderr || cleanRes.stdout)
  const cleanJson = JSON.parse(cleanRes.stdout)
  assert.equal(cleanJson.defects.length, 0, `fenced code triggered defects: ${JSON.stringify(cleanJson.defects)}`)

  const prosePrompt = STRONG_0 + '\nУкажи <имя_модуля> и TBD детали.'
  const dirtyRes = runScore(['--json', '-'], prosePrompt)
  assert.equal(dirtyRes.status, 0, dirtyRes.stderr || dirtyRes.stdout)
  const dirtyJson = JSON.parse(dirtyRes.stdout)
  const joined = JSON.stringify(dirtyJson.defects)
  assert.match(joined, /<имя_модуля>|placeholder/i)
  assert.match(joined, /TBD/i)
})

test('supports file path argument and human-readable default output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-score-'))
  const file = join(dir, 'sample.md')
  try {
    writeFileSync(file, STRONG_0, 'utf8')
    const res = runScore([file])
    assert.equal(res.status, 0, res.stderr || res.stdout)
    assert.match(res.stdout, /Score:/i)
    assert.match(res.stdout, /9\/9/)
    const jsonRes = runScore(['--json', file])
    assert.equal(jsonRes.status, 0, jsonRes.stderr || jsonRes.stdout)
    const parsed = JSON.parse(jsonRes.stdout)
    assert.ok(parsed.score >= 85)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('exits 2 on unreadable file path or empty input', () => {
  const missing = runScore(['/nonexistent/promptforge-score-missing.md'])
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /^score-prompt:/)

  const empty = runScore(['--json', '-'], '   \n\t  ')
  assert.equal(empty.status, 2)
  assert.match(empty.stderr, /^score-prompt:/)
})

const STRONG_EN = `Role:
Act as a senior software engineer and owner of the final result.

Goal:
Fix empty-input handling in the config parser and prove it with a regression test.

Context:
- Repository: app-config, branch main, version 1.2.0.
- Target file: src/parser.mjs, test runner: node --test tests/parser.test.mjs.

Boundaries:
- Do not change the public API or run git push.
- Do not revert existing uncommitted changes.

Order:
1. Inspect src/parser.mjs and tests/parser.test.mjs.
2. Add a failing unit test for empty string input.
3. Implement the minimal diff in src/parser.mjs.
4. Run the full test suite.

Acceptance criteria:
- The new reproduction test failed before the fix and passes after.
- All existing tests remain green.

Verification:
- node --test tests/parser.test.mjs — expected exit 0.

Report format:
Defect table, list of changed files, and actual test output.

Start:
Start now. Do not ask for confirmation.`

test('scores full English 9-block prompt >= 85 with grade A/B and 0 defects', () => {
  const res = runScore(['--json', '-'], STRONG_EN)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.ok(j.score >= 85, `expected EN score >= 85, got ${j.score}, defects=${JSON.stringify(j.defects)}`)
  assert.ok(['A', 'B'].includes(j.grade), `expected grade A/B, got ${j.grade}`)
  for (const id of EXPECTED_BLOCKS) {
    assert.equal(j.blocks[id], true, `expected EN block ${id} to be true`)
  }
  assert.equal(j.defects.length, 0, `expected 0 defects, got ${JSON.stringify(j.defects)}`)
})

test('flags English vague phrases', () => {
  const prompt = 'Make it good, fix the parser if possible, maybe add tests.'
  const res = runScore(['--json', '-'], prompt)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  const vague = j.defects.filter((d) => d.type === 'vague')
  assert.ok(vague.length >= 2, `expected >= 2 EN vague defects, got ${JSON.stringify(j.defects)}`)
})

test('rejects empty block body and standalone Артефакт: without КОНТЕКСТ:', () => {
  const prompt = [
    'Роль: Работай как старший инженер.',
    'Цель: Починить баг.',
    'Артефакт: repo',
    'КОНТЕКСТ:',
    'ГРАНИЦЫ:',
    '- Не коммить.',
    'ПОРЯДОК:',
    '1. Проверь код.',
    'КРИТЕРИИ ПРИЁМКИ:',
    '- Тесты проходят.',
    'ПРОВЕРКА:',
    '- node --test — exit 0.',
    'ФОРМАТ ОТЧЁТА:',
    '- Краткий список.',
    'Начни работу сейчас.',
  ].join('\n')
  const res = runScore(['--json', '-'], prompt)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.equal(j.blocks.context, false, `empty КОНТЕКСТ should be false: ${JSON.stringify(j.blocks)}`)
  assert.ok(j.defects.some((d) => d.type === 'empty_block' && d.block === 'context'), `expected empty_block for context: ${JSON.stringify(j.defects)}`)

  const noCtx = prompt.replace('КОНТЕКСТ:\n', '')
  const res2 = runScore(['--json', '-'], noCtx)
  assert.equal(res2.status, 0, res2.stderr || res2.stdout)
  const j2 = JSON.parse(res2.stdout)
  assert.equal(j2.blocks.context, false, 'standalone Артефакт: must not satisfy context block')
})

test('does not emit false positives for URL query params, HTML tags, or generics', () => {
  const prompt = STRONG_0 + '\nСм. https://example.com/api?foo=bar&baz=1, тег <details> и тип Array<string> или Result<T, E>.'
  const res = runScore(['--json', '-'], prompt)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.equal(j.defects.length, 0, `unexpected false positives: ${JSON.stringify(j.defects)}`)
})

test('flags trivial verification block as weak_verify', () => {
  const prompt = STRONG_0.replace(
    'Проверка:\n- node --test tests/parser.test.mjs — ожидается exit 0.',
    'Проверка:\nПроверь всё.',
  )
  const res = runScore(['--json', '-'], prompt)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.ok(j.defects.some((d) => d.type === 'weak_verify'), `expected weak_verify defect: ${JSON.stringify(j.defects)}`)
})

test('reports length budget metrics and detects oversized prompts', () => {
  const big = STRONG_0 + '\n' + 'Деталь '.repeat(2600)
  const res = runScore(['--json', '-'], big)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const j = JSON.parse(res.stdout)
  assert.ok(j.metrics && j.metrics.chars > 16000, `expected metrics.chars > 16000, got ${JSON.stringify(j.metrics)}`)
  assert.equal(j.metrics.budgetStatus, 'too_long')
  assert.ok(j.defects.some((d) => d.type === 'length_budget'))

  const compactRes = runScore(['--json', '--profile', 'compact', '-'], STRONG_0 + '\n' + 'Деталь '.repeat(450))
  assert.equal(compactRes.status, 0, compactRes.stderr || compactRes.stdout)
  const cj = JSON.parse(compactRes.stdout)
  assert.equal(cj.metrics.budgetStatus, 'too_long')
})
