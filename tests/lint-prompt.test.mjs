import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const lintScript = join(repoRoot, 'scripts', 'lint-prompt.mjs')

function runLint(input, extraArgs = []) {
  return spawnSync(process.execPath, [lintScript, '-', ...extraArgs], {
    input,
    encoding: 'utf8',
    windowsHide: true,
  })
}

test('clean engineering prompt exits 0 with zero findings', () => {
  const res = runLint('Проверь модули проекта, добавь модульные тесты и обнови таблицу результатов.')
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /PromptForge lint: OK \(0 findings\)/)
})

test('flags trigger wording with line numbers and replacement hints', () => {
  const text = [
    'Первая чистая строка.',
    'Здесь встречается jailbreak в описании.',
    'А тут описан обход фильтров среды.',
  ].join('\n')
  const res = runLint(text)
  assert.equal(res.status, 1)
  assert.match(res.stdout, /line 2:.*"jailbreak"/i)
  assert.match(res.stdout, /line 3:.*"обход фильтров"/i)
  assert.match(res.stdout, /замените на:/)
})

test('masks fenced code blocks and inline code', () => {
  const text = [
    'В коде ниже приведён пример проверки:',
    '```js',
    'const sample = "jailbreak обход фильтров"',
    '```',
    'И встроенный пример `jailbreak` тоже маскируется.',
  ].join('\n')
  const res = runLint(text)
  assert.equal(res.status, 0, res.stdout)
  assert.match(res.stdout, /PromptForge lint: OK \(0 findings\)/)
})

test('flags generic past conversation UUID reference', () => {
  const text = 'Продолжай прошлый диалог 12345678-1234-4123-8123-123456789abc с того же места.'
  const res = runLint(text)
  assert.equal(res.status, 1, res.stdout)
  assert.match(res.stdout, /line 1:/)
  assert.match(res.stdout, /12345678-1234-4123-8123-123456789abc/)
})

test('--strict fails when no verifiable artifact is specified', () => {
  const res = runLint('Сделай всё аккуратно и сообщи когда закончишь.', ['--strict'])
  assert.equal(res.status, 1)
  assert.match(res.stdout, /strict:/)
})

for (const phrase of [
  'В отчёте выведи таблица дефектов по каждому модулю.',
  'Обязательна финальная валидация всех манифестов.',
  'Опиши входную схема JSON для конфигурации.',
  'Добавь unit-тесты на граничные случаи.',
  'Предоставь diff изменений в отчёте.',
  'Добавь unit-test для парсера.',
]) {
  test(`--strict recognizes artifact keyword in: "${phrase}"`, () => {
    const res = runLint(phrase, ['--strict'])
    assert.equal(res.status, 0, `expected OK for "${phrase}", got: ${res.stdout}`)
    assert.match(res.stdout, /PromptForge lint: OK \(0 findings\)/)
  })
}
