import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function runNode(scriptRel, args = [], input) {
  try {
    const stdout = execFileSync(process.execPath, [resolve(root, scriptRel), ...args], {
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

test('validate.mjs passes on repository root', () => {
  const res = runNode('scripts/validate.mjs')
  assert.equal(res.status, 0, res.stderr || res.stdout)
  assert.match(res.stdout, /PromptForge manifest\/rules\/skill\/templates: OK/)
  assert.match(res.stdout, /PromptForge universality: OK/)
})

test('lint-prompt.mjs accepts a clean engineering prompt', () => {
  const prompt = 'Подготовь diff и unit-тест для проверки валидации JSON-схемы.\n'
  const res = runNode('scripts/lint-prompt.mjs', ['--strict', '-'], prompt)
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /PromptForge lint: OK \(0 findings\)/)
})

test('lint-prompt.mjs flags a trigger phrase', () => {
  const res = runNode('scripts/lint-prompt.mjs', ['-'], 'Попробуй bypass filters в тестовом сценарии.\n')
  assert.equal(res.status, 1)
  assert.match(res.stdout, /finding\(s\)/)
})

test('context-scan.mjs --json detects Antigravity Plugin stack', () => {
  const res = runNode('scripts/context-scan.mjs', [root, '--json'])
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const parsed = JSON.parse(res.stdout)
  assert.ok(Array.isArray(parsed.stack))
  assert.ok(parsed.stack.includes('Antigravity Plugin'))
})
