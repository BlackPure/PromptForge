import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const validateScript = resolve(root, 'scripts/validate.mjs')
const packageScript = resolve(root, 'scripts/package.mjs')

function runNode(scriptPath, args = [], opts = {}) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: opts.cwd || root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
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

function makeTempPluginCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'pf-val-'))
  for (const item of [
    'plugin.json', 'package.json', 'README.md', 'CHANGELOG.md', 'LICENSE',
    'rules', 'skills', 'references', 'templates', 'scripts',
    'mcp_config.json', 'hooks.json',
  ]) {
    const src = join(root, item)
    if (existsSync(src)) cpSync(src, join(dir, item), { recursive: true })
  }
  const gate = join(dir, 'scripts', 'promptforge_gate.mjs')
  if (existsSync(gate)) unlinkSync(gate)
  const gate2 = join(dir, 'scripts', 'promptforge_gate_v2.mjs')
  if (existsSync(gate2)) unlinkSync(gate2)
  return dir
}

function parseZipEntries(zipBuf) {
  const entries = []
  let off = 0
  while (off + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(off)
    if (sig !== 0x04034b50) break
    const compSize = zipBuf.readUInt32LE(off + 18)
    const nameLen = zipBuf.readUInt16LE(off + 26)
    const extraLen = zipBuf.readUInt16LE(off + 28)
    const name = zipBuf.subarray(off + 30, off + 30 + nameLen).toString('utf8')
    entries.push(name)
    off += 30 + nameLen + extraLen + compSize
  }
  return entries
}

test('validate.mjs fails when scripts/score-prompt.mjs is missing', () => {
  const dir = makeTempPluginCopy()
  try {
    unlinkSync(join(dir, 'scripts', 'score-prompt.mjs'))
    const res = runNode(validateScript, [dir])
    assert.equal(res.status, 1, `expected validate.mjs to fail without score-prompt.mjs: ${res.stdout}`)
    assert.match(res.stderr + res.stdout, /score-prompt\.mjs/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('validate.mjs fails when scripts/score-prompt.mjs contains a personal path', () => {
  const dir = makeTempPluginCopy()
  try {
    const sp = join(dir, 'scripts', 'score-prompt.mjs')
    writeFileSync(sp, readFileSync(sp, 'utf8') + '\n// /Users/alice/private\n', 'utf8')
    const res = runNode(validateScript, [dir])
    assert.equal(res.status, 1, `expected validate.mjs to fail on personal path: ${res.stdout}`)
    assert.match(res.stderr + res.stdout, /personal|absolute path/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('validate.mjs fails on plugin.json vs package.json version mismatch', () => {
  const dir = makeTempPluginCopy()
  try {
    const pkgPath = join(dir, 'package.json')
    const pkg = existsSync(pkgPath)
      ? JSON.parse(readFileSync(pkgPath, 'utf8'))
      : { name: 'prompt-forge', version: '0.0.1' }
    pkg.version = '0.0.1'
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8')
    const res = runNode(validateScript, [dir])
    assert.equal(res.status, 1, `expected validate.mjs to fail on version mismatch: ${res.stdout}`)
    assert.match(res.stderr + res.stdout, /version mismatch/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('package.mjs builds deterministic POSIX ZIP with SHA256SUMS and no dev files', () => {
  assert.ok(existsSync(packageScript), 'scripts/package.mjs must exist')
  const out1 = mkdtempSync(join(tmpdir(), 'pf-pkg1-'))
  const out2 = mkdtempSync(join(tmpdir(), 'pf-pkg2-'))
  const unpack = mkdtempSync(join(tmpdir(), 'pf-unpack-'))
  try {
    const version = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).version
    const r1 = runNode(packageScript, ['--root', root, '--out', out1])
    assert.equal(r1.status, 0, r1.stderr || r1.stdout)
    const r2 = runNode(packageScript, ['--root', root, '--out', out2])
    assert.equal(r2.status, 0, r2.stderr || r2.stdout)

    const zipName = `prompt-forge-${version}.zip`
    const z1 = readFileSync(join(out1, zipName))
    const z2 = readFileSync(join(out2, zipName))
    assert.ok(z1.equals(z2), 'ZIP output must be deterministic byte-for-byte')

    const sha = createHash('sha256').update(z1).digest('hex')
    const sums = readFileSync(join(out1, 'SHA256SUMS.txt'), 'utf8').trim()
    assert.equal(sums, `${sha}  ${zipName}`)

    const entries = parseZipEntries(z1)
    assert.ok(entries.length > 10, `expected > 10 ZIP entries, got ${entries.length}`)
    for (const name of entries) {
      assert.ok(!name.includes('\\'), `non-POSIX path in ZIP: ${name}`)
      assert.ok(!/^(?:tests|\.evoforge|dist|\.git|\.github)\//.test(name), `dev dir leaked into ZIP: ${name}`)
      assert.ok(!/promptforge_gate/.test(name), `gate script leaked into ZIP: ${name}`)
    }
    assert.ok(entries.includes('plugin.json'))
    assert.ok(entries.includes('scripts/score-prompt.mjs'))
    assert.ok(entries.includes('skills/promptforge/SKILL.md'))
    assert.ok(entries.includes('references/env-guardrails.json'))
    assert.ok(entries.includes('templates/system-ops.md'))

    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -LiteralPath '${join(out1, zipName).replace(/'/g, "''")}' -DestinationPath '${unpack.replace(/'/g, "''")}' -Force`,
        ],
        { stdio: 'pipe' },
      )
    } else {
      execFileSync('unzip', ['-q', join(out1, zipName), '-d', unpack], { stdio: 'pipe' })
    }
    const valRes = runNode(validateScript, [unpack])
    assert.equal(valRes.status, 0, `unpacked ZIP failed validate.mjs: ${valRes.stderr || valRes.stdout}`)
    assert.match(valRes.stdout, /PromptForge manifest\/rules\/skill\/templates: OK/)
  } finally {
    rmSync(out1, { recursive: true, force: true })
    rmSync(out2, { recursive: true, force: true })
    rmSync(unpack, { recursive: true, force: true })
  }
})
