import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pf = resolve(root, 'scripts/pf.mjs')

function runPf(args = [], input) {
  try {
    const stdout = execFileSync(process.execPath, [pf, ...args], {
      cwd: root,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 20000,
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

function makeFixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'pf-cli-fx-'))
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'demo-app',
    version: '2.3.4',
    scripts: { test: 'node --test', lint: 'eslint .' },
  }))
  writeFileSync(join(dir, 'scripts', 'real-script.mjs'), 'console.log(1)\n')
  writeFileSync(join(dir, '.promptforge.json'), JSON.stringify({
    forbidden: ['Не трогай legacy/'],
    commands: { verify: 'npm run lint && npm test' },
  }))
  return dir
}

test('pf.mjs templates --json lists available templates', () => {
  const res = runPf(['templates', '--json'])
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const list = JSON.parse(res.stdout)
  assert.ok(Array.isArray(list) && list.length >= 8)
  assert.ok(list.some((t) => t.name === 'audit-fix'))
})

test('pf.mjs render hydrates facts and supports compact, standard, strict profiles', () => {
  const fx = makeFixtureRepo()
  try {
    const goal = 'Исправить обработку пустого ввода в парсере'
    const compact = runPf(['render', '--template', 'audit-fix', '--root', fx, '--goal', goal, '--profile', 'compact'])
    const standard = runPf(['render', '--template', 'audit-fix', '--root', fx, '--goal', goal, '--profile', 'standard'])
    const strict = runPf(['render', '--template', 'audit-fix', '--root', fx, '--goal', goal, '--profile', 'strict'])

    assert.equal(compact.status, 0, compact.stderr || compact.stdout)
    assert.equal(standard.status, 0, standard.stderr || standard.stdout)
    assert.equal(strict.status, 0, strict.stderr || strict.stdout)

    assert.ok(compact.stdout.length < standard.stdout.length, 'compact profile must be shorter than standard')
    assert.ok(standard.stdout.includes('2.3.4'), 'standard render should hydrate version 2.3.4')
    assert.ok(standard.stdout.includes('Не трогай legacy/'), 'standard render should include profile forbidden rule')
    assert.match(strict.stdout, /откат|rollback|доказательств/i)

    for (const [name, out] of [['compact', compact.stdout], ['standard', standard.stdout], ['strict', strict.stdout]]) {
      const check = runPf(['check', '--root', fx, '--profile', name, '--json', '-'], out)
      assert.equal(check.status, 0, `${name} render failed check: ${check.stdout}\n${check.stderr}`)
      const cj = JSON.parse(check.stdout)
      assert.equal(cj.lint.ok, true, `${name} lint failed: ${JSON.stringify(cj.lint)}`)
      assert.ok(Object.values(cj.score.blocks).every(Boolean), `${name} missing blocks: ${JSON.stringify(cj.score.blocks)}`)
    }
  } finally {
    rmSync(fx, { recursive: true, force: true })
  }
})

test('pf.mjs check catches fabricated npm scripts and missing paths via fact-grounding', () => {
  const fx = makeFixtureRepo()
  try {
    const prompt = [
      'Роль: Работай как старший инженер.',
      'Цель: Проверить скрипты.',
      'Контекст:',
      '- Репозиторий demo-app, версия 2.3.4.',
      '- Файлы: scripts/real-script.mjs и scripts/fake-missing.mjs.',
      'Границы:',
      '- Не коммить и не пушь.',
      'Порядок:',
      '1. Запусти проверки.',
      'Критерии приёмки:',
      '- Все проверки проходят.',
      'Проверка:',
      '- `npm test` и `npm run nonexistent-script` — exit 0.',
      'Формат отчёта:',
      '- Список проверок.',
      'Начни работу сейчас.',
    ].join('\n')
    const res = runPf(['check', '--root', fx, '--json', '-'], prompt)
    assert.equal(res.status, 1, `expected pf check to fail grounding: ${res.stdout}`)
    const j = JSON.parse(res.stdout)
    assert.equal(j.ok, false)
    assert.ok(j.grounding.unknownScripts.includes('npm run nonexistent-script'), `missing unknown script: ${JSON.stringify(j.grounding)}`)
    assert.ok(j.grounding.existingPaths.includes('scripts/real-script.mjs'), `missing existingPath: ${JSON.stringify(j.grounding)}`)
    assert.ok(j.grounding.missingPaths.includes('scripts/fake-missing.mjs'), `missing missingPath: ${JSON.stringify(j.grounding)}`)
  } finally {
    rmSync(fx, { recursive: true, force: true })
  }
})

test('pf.mjs scan returns context-scan JSON', () => {
  const fx = makeFixtureRepo()
  try {
    const res = runPf(['scan', fx, '--json'])
    assert.equal(res.status, 0, res.stderr || res.stdout)
    const j = JSON.parse(res.stdout)
    assert.equal(j.package.name, 'demo-app')
  } finally {
    rmSync(fx, { recursive: true, force: true })
  }
})
