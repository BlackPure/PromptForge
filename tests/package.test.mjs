import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageScript = join(repoRoot, 'scripts', 'package.mjs')

const EXPECTED_ENTRIES = [
  'CHANGELOG.md',
  'LICENSE',
  'README.md',
  'plugin.json',
  'references/prompt-forge.md',
  'rules/AGENTS.md',
  'scripts/context-scan.mjs',
  'scripts/lint-prompt.mjs',
  'scripts/validate.mjs',
  'skills/promptforge/SKILL.md',
  'templates/audit-fix.md',
  'templates/debug.md',
  'templates/feature.md',
  'templates/next-step.md',
  'templates/release-publish.md',
  'templates/research.md',
  'templates/review.md',
].sort()

function listZipEntries(buf) {
  let eocdOffset = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  assert.notEqual(eocdOffset, -1, 'ZIP EOCD signature not found')
  const totalEntries = buf.readUInt16LE(eocdOffset + 10)
  let offset = buf.readUInt32LE(eocdOffset + 16)
  const names = []
  for (let i = 0; i < totalEntries; i++) {
    assert.equal(buf.readUInt32LE(offset), 0x02014b50, `Invalid central directory signature at ${offset}`)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    names.push(buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8'))
    offset += 46 + nameLen + extraLen + commentLen
  }
  return names
}

function extractZip(zipPath, destDir) {
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
      { stdio: 'pipe' },
    )
  } else {
    execFileSync('unzip', ['-q', zipPath, '-d', destDir], { stdio: 'pipe' })
  }
}

test('package.mjs builds reproducible POSIX ZIP with exact allowlist and matching SHA256SUMS.txt', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'pf-pkg-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))
  const outDir = join(workDir, 'dist')
  const extractDir = join(workDir, 'extracted')

  const res = spawnSync(process.execPath, [packageScript, '--out', outDir], {
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(res.status, 0, res.stderr || res.stdout)

  const zipPath = join(outDir, 'prompt-forge-1.7.0.zip')
  const sumsPath = join(outDir, 'SHA256SUMS.txt')
  assert.equal(existsSync(zipPath), true, 'zip artifact missing')
  assert.equal(existsSync(sumsPath), true, 'SHA256SUMS.txt missing')

  const zipBuf = readFileSync(zipPath)
  const entries = listZipEntries(zipBuf)
  for (const name of entries) {
    assert.equal(name.includes('\\'), false, `entry must use POSIX /: ${name}`)
  }
  assert.deepEqual([...entries].sort(), EXPECTED_ENTRIES)

  const actualHash = createHash('sha256').update(zipBuf).digest('hex')
  const sumsText = readFileSync(sumsPath, 'utf8').trim()
  assert.equal(sumsText, `${actualHash}  prompt-forge-1.7.0.zip`)

  extractZip(zipPath, extractDir)
  const valRes = spawnSync(process.execPath, [join(extractDir, 'scripts', 'validate.mjs')], {
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(valRes.status, 0, valRes.stderr || valRes.stdout)
  assert.match(valRes.stdout, /PromptForge manifest\/rules\/skill\/templates: OK/)
  assert.match(valRes.stdout, /PromptForge universality: OK/)
})
