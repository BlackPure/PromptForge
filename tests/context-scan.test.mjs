import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const scanner = resolve(root, 'scripts/context-scan.mjs')

function runScan(args = [], opts = {}) {
  try {
    const stdout = execFileSync(process.execPath, [scanner, ...args], {
      cwd: opts.cwd || root,
      env: opts.env || process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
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

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('--json flag is accepted before root, after root, and without root', () => {
  const before = runScan(['--json', root])
  assert.equal(before.status, 0, before.stderr || before.stdout)
  assert.equal(JSON.parse(before.stdout).root, root)

  const after = runScan([root, '--json'])
  assert.equal(after.status, 0, after.stderr || after.stdout)
  assert.equal(JSON.parse(after.stdout).root, root)

  const onlyFlag = runScan(['--json'], { cwd: root })
  assert.equal(onlyFlag.status, 0, onlyFlag.stderr || onlyFlag.stdout)
  assert.equal(JSON.parse(onlyFlag.stdout).root, root)
})

test('plugin introspection returns PromptForge components and null for non-plugin dir', () => {
  const res = runScan(['--json', root])
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const data = JSON.parse(res.stdout)

  assert.ok(data.plugin && typeof data.plugin === 'object')
  assert.equal(data.plugin.name, 'prompt-forge')
  const pluginVersion = JSON.parse(readFileSync(resolve(root, 'plugin.json'), 'utf8')).version
  assert.equal(data.plugin.version, pluginVersion)
  assert.ok(Array.isArray(data.plugin.skills) && data.plugin.skills.length >= 1)
  assert.ok(data.plugin.skills.some((s) => (typeof s === 'string' ? s : s.path).includes('skills/promptforge/SKILL.md')))
  assert.ok(data.plugin.rules.includes('rules/AGENTS.md'))
  assert.ok(data.plugin.templates.length >= 7)
  assert.ok(data.plugin.templates.includes('templates/audit-fix.md'))
  assert.ok(data.plugin.scripts.includes('scripts/context-scan.mjs'))
  assert.ok(data.plugin.scripts.includes('scripts/validate.mjs'))

  const empty = makeTempDir('pf-nonplugin-')
  try {
    const emptyRes = runScan(['--json', empty])
    assert.equal(emptyRes.status, 0, emptyRes.stderr || emptyRes.stdout)
    assert.equal(JSON.parse(emptyRes.stdout).plugin, null)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test('detects modern test/validator commands for PromptForge, Node, pytest, and unittest', () => {
  const wsRes = runScan(['--json', root])
  assert.equal(wsRes.status, 0, wsRes.stderr || wsRes.stdout)
  const wsCands = JSON.parse(wsRes.stdout).tests?.candidates || []
  assert.ok(wsCands.includes('node scripts/validate.mjs'), `missing validate.mjs in ${JSON.stringify(wsCands)}`)
  assert.ok(wsCands.includes('node --test'), `missing node --test in ${JSON.stringify(wsCands)}`)

  const pyTestDir = makeTempDir('pf-pytest-')
  try {
    mkdirSync(join(pyTestDir, 'tests'))
    writeFileSync(join(pyTestDir, 'pyproject.toml'), '[project]\nname = "fx"\nversion = "0.1.0"\n')
    writeFileSync(join(pyTestDir, 'tests', 'test_app.py'), 'def test_ok():\n    assert True\n')
    const pyRes = runScan(['--json', pyTestDir])
    assert.equal(pyRes.status, 0, pyRes.stderr || pyRes.stdout)
    const pyCands = JSON.parse(pyRes.stdout).tests?.candidates || []
    assert.ok(pyCands.includes('python -m pytest'), `missing pytest in ${JSON.stringify(pyCands)}`)
  } finally {
    rmSync(pyTestDir, { recursive: true, force: true })
  }

  const unitDir = makeTempDir('pf-unittest-')
  try {
    mkdirSync(join(unitDir, 'tests'))
    writeFileSync(join(unitDir, 'tests', 'test_unit.py'), 'import unittest\n')
    const unitRes = runScan(['--json', unitDir])
    assert.equal(unitRes.status, 0, unitRes.stderr || unitRes.stdout)
    const unitCands = JSON.parse(unitRes.stdout).tests?.candidates || []
    assert.ok(unitCands.includes('python -m unittest'), `missing unittest in ${JSON.stringify(unitCands)}`)
  } finally {
    rmSync(unitDir, { recursive: true, force: true })
  }

  const nodeDir = makeTempDir('pf-node-')
  try {
    mkdirSync(join(nodeDir, 'tests'))
    writeFileSync(join(nodeDir, 'tests', 'foo.test.mjs'), 'import test from "node:test"; test("ok", () => {})\n')
    const nodeRes = runScan(['--json', nodeDir])
    assert.equal(nodeRes.status, 0, nodeRes.stderr || nodeRes.stdout)
    const nodeCands = JSON.parse(nodeRes.stdout).tests?.candidates || []
    assert.ok(nodeCands.includes('node --test'), `missing node --test in ${JSON.stringify(nodeCands)}`)
  } finally {
    rmSync(nodeDir, { recursive: true, force: true })
  }
})

test('importantFiles includes core PromptForge rules, skill, scripts, and reference', () => {
  const res = runScan(['--json', root])
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const imp = JSON.parse(res.stdout).importantFiles || []
  for (const rel of [
    'rules/AGENTS.md',
    'skills/promptforge/SKILL.md',
    'scripts/validate.mjs',
    'scripts/lint-prompt.mjs',
    'scripts/score-prompt.mjs',
    'references/prompt-forge.md',
  ]) {
    assert.ok(imp.includes(rel), `missing ${rel} in ${JSON.stringify(imp)}`)
  }
})

test('git execution succeeds without GIT_CONFIG_NOSYSTEM or global safe.directory', () => {
  const repo = makeTempDir('pf-git-')
  const fakeHome = makeTempDir('pf-home-')
  try {
    const setupEnv = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      HOME: fakeHome,
    }
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, env: setupEnv, stdio: 'pipe' })
    writeFileSync(join(repo, 'README.md'), '# test\n')
    execFileSync('git', ['-c', 'safe.directory=*', 'add', 'README.md'], { cwd: repo, env: setupEnv, stdio: 'pipe' })
    execFileSync(
      'git',
      ['-c', 'safe.directory=*', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'],
      { cwd: repo, env: setupEnv, stdio: 'pipe' }
    )

    const scanEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', HOME: fakeHome }
    delete scanEnv.GIT_CONFIG_NOSYSTEM
    const res = runScan([repo, '--json'], { env: scanEnv })
    assert.equal(res.status, 0, res.stderr || res.stdout)
    const git = JSON.parse(res.stdout).git
    assert.equal(git.isRepo, true)
    assert.ok(git.branch && git.branch.length > 0, `expected branch, got ${JSON.stringify(git)}`)
    assert.ok(Array.isArray(git.commits) && git.commits.length > 0, `expected commits, got ${JSON.stringify(git)}`)
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test('markdown output includes plugin summary and test candidate commands', () => {
  const res = runScan([root])
  assert.equal(res.status, 0, res.stderr || res.stdout)
  assert.match(res.stdout, /prompt-forge/)
  const pluginVersion = JSON.parse(readFileSync(resolve(root, 'plugin.json'), 'utf8')).version
  assert.ok(res.stdout.includes(pluginVersion), `expected version ${pluginVersion} in markdown output`)
  assert.match(res.stdout, /skills:\s*\d+/i)
  assert.match(res.stdout, /templates:\s*\d+/i)
  assert.match(res.stdout, /node scripts\/validate\.mjs/)
  assert.match(res.stdout, /node --test/)
})

test('excludes directory named checksums from artifacts while keeping SHA256SUMS.txt file', () => {
  const dir = makeTempDir('pf-artifacts-')
  try {
    mkdirSync(join(dir, 'dist', 'checksums'), { recursive: true })
    writeFileSync(join(dir, 'dist', 'SHA256SUMS.txt'), 'abc  app.zip\n')
    const res = runScan(['--json', dir])
    assert.equal(res.status, 0, res.stderr || res.stdout)
    const artifacts = JSON.parse(res.stdout).build?.artifacts || []
    const paths = artifacts.map((a) => a.path)
    assert.ok(paths.includes('dist/SHA256SUMS.txt'), `expected SHA256SUMS.txt in ${JSON.stringify(paths)}`)
    assert.ok(!paths.includes('dist/checksums'), `directory dist/checksums leaked into artifacts: ${JSON.stringify(paths)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dynamically populates importantFiles for a third-party Antigravity plugin', () => {
  const dir = makeTempDir('pf-other-plugin-')
  try {
    mkdirSync(join(dir, 'skills', 'my-tool'), { recursive: true })
    mkdirSync(join(dir, 'rules'), { recursive: true })
    mkdirSync(join(dir, 'references'), { recursive: true })
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'other-plugin', version: '0.2.0' }))
    writeFileSync(join(dir, 'skills', 'my-tool', 'SKILL.md'), '---\nname: my-tool\n---\n')
    writeFileSync(join(dir, 'rules', 'CUSTOM.md'), '# custom rule\n')
    writeFileSync(join(dir, 'references', 'guide.md'), '# guide\n')
    const res = runScan(['--json', dir])
    assert.equal(res.status, 0, res.stderr || res.stdout)
    const imp = JSON.parse(res.stdout).importantFiles || []
    assert.ok(imp.includes('skills/my-tool/SKILL.md'), `missing dynamic skill in ${JSON.stringify(imp)}`)
    assert.ok(imp.includes('rules/CUSTOM.md'), `missing dynamic rule in ${JSON.stringify(imp)}`)
    assert.ok(imp.includes('references/guide.md'), `missing dynamic reference in ${JSON.stringify(imp)}`)
    assert.ok(!imp.includes('skills/promptforge/SKILL.md'), `hardcoded promptforge skill leaked into ${JSON.stringify(imp)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('detects git tags, CI workflow commands, instructions, monorepo, extra stacks, quality, and profile', () => {
  const dir = makeTempDir('pf-deep-scan-')
  const fakeHome = makeTempDir('pf-deep-home-')
  try {
    const setupEnv = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      HOME: fakeHome,
    }
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, env: setupEnv, stdio: 'pipe' })
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'mono',
      version: '1.0.0',
      workspaces: ['packages/*'],
      scripts: { test: 'node --test', lint: 'eslint .', typecheck: 'tsc --noEmit' },
    }))
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    writeFileSync(join(dir, 'tsconfig.json'), '{}')
    writeFileSync(join(dir, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.20)\n')
    writeFileSync(join(dir, 'AndroidManifest.xml'), '<manifest package="com.example.app" />\n')
    writeFileSync(join(dir, 'CLAUDE.md'), '# project rules\n')
    writeFileSync(join(dir, 'CONTRIBUTING.md'), '# contribute\n')
    writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), [
      'name: CI',
      'jobs:',
      '  test:',
      '    steps:',
      '      - run: npm run lint',
      '      - run: npm test',
    ].join('\n'))
    writeFileSync(join(dir, '.promptforge.json'), JSON.stringify({
      forbidden: ['Не трогай migrations/'],
      commands: { verify: 'npm run lint && npm test' },
    }))
    execFileSync('git', ['-c', 'safe.directory=*', 'add', '.'], { cwd: dir, env: setupEnv, stdio: 'pipe' })
    execFileSync(
      'git',
      ['-c', 'safe.directory=*', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'],
      { cwd: dir, env: setupEnv, stdio: 'pipe' },
    )
    execFileSync('git', ['-c', 'safe.directory=*', 'tag', 'v0.9.0'], { cwd: dir, env: setupEnv, stdio: 'pipe' })
    execFileSync('git', ['-c', 'safe.directory=*', 'tag', 'v1.0.0'], { cwd: dir, env: setupEnv, stdio: 'pipe' })

    const res = runScan(['--json', dir])
    assert.equal(res.status, 0, res.stderr || res.stdout)
    const info = JSON.parse(res.stdout)

    assert.ok(Array.isArray(info.git?.tags) && info.git.tags[0] === 'v1.0.0', `expected tags starting with v1.0.0, got ${JSON.stringify(info.git?.tags)}`)
    assert.ok(info.ci?.workflows?.includes('.github/workflows/ci.yml'), `missing CI workflow: ${JSON.stringify(info.ci)}`)
    assert.ok(info.ci?.commands?.includes('npm run lint'), `missing CI run command: ${JSON.stringify(info.ci)}`)
    assert.ok(info.instructions?.includes('CLAUDE.md') && info.instructions?.includes('CONTRIBUTING.md'), `missing instructions: ${JSON.stringify(info.instructions)}`)
    assert.equal(info.monorepo?.isMonorepo, true, `expected monorepo true: ${JSON.stringify(info.monorepo)}`)
    assert.ok(info.stack.includes('C/C++ (CMake)'), `missing CMake stack: ${JSON.stringify(info.stack)}`)
    assert.ok(info.stack.includes('Android'), `missing Android stack: ${JSON.stringify(info.stack)}`)
    assert.ok(info.quality?.lintCandidates?.length > 0, `missing lintCandidates: ${JSON.stringify(info.quality)}`)
    assert.ok(info.quality?.typecheckCandidates?.length > 0, `missing typecheckCandidates: ${JSON.stringify(info.quality)}`)
    assert.deepEqual(info.profile?.forbidden, ['Не трогай migrations/'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(fakeHome, { recursive: true, force: true })
  }
})
