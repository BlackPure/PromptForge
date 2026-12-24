import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const validateScript = join(repoRoot, 'scripts', 'validate.mjs')

function runValidate(targetDir) {
  return spawnSync(process.execPath, [validateScript, targetDir], {
    encoding: 'utf8',
    windowsHide: true,
  })
}

function createValidFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pf-validate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  for (const rel of ['plugin.json', 'rules', 'skills', 'references', 'templates']) {
    cpSync(join(repoRoot, rel), join(dir, rel), { recursive: true })
  }
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  for (const s of ['validate.mjs', 'context-scan.mjs', 'lint-prompt.mjs']) {
    cpSync(join(repoRoot, 'scripts', s), join(dir, 'scripts', s))
  }

  const pluginJson = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'))
  writeFileSync(
    join(dir, 'README.md'),
    [
      '# PromptForge Fixture',
      '',
      'Install into `%USERPROFILE%\\.gemini\\config\\plugins\\prompt-forge`.',
      'Example path: `C:\\path\\to\\your-project`.',
      'Placeholder POSIX path: `/Users/<user>/project` and `/home/username/project`.',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(join(dir, 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 BlackPure\n', 'utf8')
  writeFileSync(join(dir, 'CHANGELOG.md'), `# Changelog\n\n## [${pluginJson.version}] - 2026-12-24\n`, 'utf8')
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'prompt-forge', version: pluginJson.version, private: true, type: 'module' }, null, 2),
    'utf8',
  )
  return { dir, pluginJson }
}

test('valid fixture passes validation including generic placeholder paths', (t) => {
  const { dir } = createValidFixture(t)
  const res = runValidate(dir)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  assert.match(res.stdout, /PromptForge manifest\/rules\/skill\/templates: OK/)
  assert.match(res.stdout, /PromptForge universality: OK/)
})

test('missing required field in plugin.json fails validation', (t) => {
  const { dir, pluginJson } = createValidFixture(t)
  delete pluginJson.description
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(pluginJson, null, 2), 'utf8')
  const res = runValidate(dir)
  assert.equal(res.status, 1)
  assert.match(res.stderr, /plugin\.json missing description/)
})

test('extra directory inside skills/ fails validation', (t) => {
  const { dir } = createValidFixture(t)
  mkdirSync(join(dir, 'skills', 'extra-skill'), { recursive: true })
  const res = runValidate(dir)
  assert.equal(res.status, 1)
  assert.match(res.stderr, /skills\/ must contain exactly one visible skill/)
})

test('missing LICENSE fails validation', (t) => {
  const { dir } = createValidFixture(t)
  rmSync(join(dir, 'LICENSE'))
  assert.equal(existsSync(join(dir, 'LICENSE')), false)
  const res = runValidate(dir)
  assert.equal(res.status, 1)
  assert.match(res.stderr, /missing: LICENSE/)
})

test('missing CHANGELOG.md fails validation', (t) => {
  const { dir } = createValidFixture(t)
  rmSync(join(dir, 'CHANGELOG.md'))
  const res = runValidate(dir)
  assert.equal(res.status, 1)
  assert.match(res.stderr, /missing: CHANGELOG\.md/)
})

test('version mismatch between plugin.json and package.json fails validation', (t) => {
  const { dir } = createValidFixture(t)
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'prompt-forge', version: '9.9.9', private: true, type: 'module' }, null, 2),
    'utf8',
  )
  const res = runValidate(dir)
  assert.equal(res.status, 1)
  assert.match(res.stderr, /version mismatch/i)
})

for (const samplePath of [
  'D:\\MyLocalWork\\App',
  'C:\\Users\\alice\\proj',
  '/Users/alice/proj',
  '/home/bob/proj',
]) {
  test(`hardcoded personal path "${samplePath}" fails validation`, (t) => {
    const { dir } = createValidFixture(t)
    writeFileSync(join(dir, 'README.md'), `# Demo\n\nLocal path: ${samplePath}\n`, 'utf8')
    const res = runValidate(dir)
    assert.equal(res.status, 1, `expected failure for path ${samplePath}, got stdout=${res.stdout}`)
    assert.match(res.stderr, /personal|absolute|path/i)
  })
}
