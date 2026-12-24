import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const scanScript = join(repoRoot, 'scripts', 'context-scan.mjs')

function snapshotTree(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') continue
      const full = join(dir, entry.name)
      const rel = full.slice(root.length + 1).replace(/\\/g, '/')
      if (entry.isDirectory()) walk(full)
      else {
        const st = statSync(full)
        out.push(`${rel}:${st.size}:${st.mtimeMs}`)
      }
    }
  }
  walk(root)
  return out
}

function runScanJson(targetDir) {
  const res = spawnSync(process.execPath, [scanScript, targetDir, '--json'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(res.status, 0, res.stderr || res.stdout)
  return JSON.parse(res.stdout)
}

test('reads plugin.json version, stack, importantFiles, and stays read-only', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({ name: 'demo-plugin', version: '2.3.4' }, null, 2),
    'utf8',
  )
  writeFileSync(join(dir, 'LICENSE'), 'MIT License\n', 'utf8')
  writeFileSync(join(dir, 'README.md'), '# Demo Plugin\n', 'utf8')

  const before = snapshotTree(dir)
  const info = runScanJson(dir)
  const after = snapshotTree(dir)

  assert.deepEqual(after, before, 'context-scan must not modify workspace files')
  assert.ok(info.stack.includes('Antigravity Plugin'), `expected Antigravity Plugin in stack: ${JSON.stringify(info.stack)}`)
  assert.deepEqual(info.versions['plugin.json'], ['2.3.4'])
  assert.ok(info.importantFiles.includes('plugin.json'), `expected plugin.json in importantFiles: ${JSON.stringify(info.importantFiles)}`)
  assert.ok(info.importantFiles.includes('LICENSE'), `expected LICENSE in importantFiles: ${JSON.stringify(info.importantFiles)}`)
})

test('sanitizes credentials embedded in git remote URL', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-scan-git-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'README.md'), '# Repo\n', 'utf8')
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['remote', 'add', 'origin', 'https://user:secret_token@github.com/example/repo.git'], {
    cwd: dir,
    stdio: 'ignore',
  })

  const info = runScanJson(dir)
  assert.equal(info.git.isRepo, true)
  assert.equal(info.git.remote, 'https://github.com/example/repo.git')
  assert.equal(info.git.remote.includes('secret_token'), false)
})

test('scans PromptForge repository itself and extracts plugin.json version 1.7.0', () => {
  const info = runScanJson(repoRoot)
  assert.ok(info.versions['plugin.json']?.includes('1.7.0'), `versions=${JSON.stringify(info.versions)}`)
  assert.ok(info.importantFiles.includes('plugin.json'), `importantFiles=${JSON.stringify(info.importantFiles)}`)
  assert.ok(info.stack.includes('Antigravity Plugin'), `stack=${JSON.stringify(info.stack)}`)
})
