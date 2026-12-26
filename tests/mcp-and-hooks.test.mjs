import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mcpScript = resolve(root, 'scripts/mcp-server.mjs')
const hookScript = resolve(root, 'scripts/readonly-guard-hook.mjs')

function runHook(payload, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [hookScript], {
      cwd: root,
      input: typeof payload === 'string' ? payload : JSON.stringify(payload),
      env: { ...process.env, ...env },
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 10000,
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

function sendNdjsonMcpSession(messages) {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn(process.execPath, [mcpScript], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    proc.stdout.on('data', (chunk) => { out += chunk.toString('utf8') })
    proc.stderr.on('data', (chunk) => { err += chunk.toString('utf8') })
    proc.on('error', rejectPromise)
    proc.on('close', (code) => {
      resolvePromise({ code, out, err })
    })
    for (const msg of messages) {
      proc.stdin.write(JSON.stringify(msg) + '\n')
    }
    proc.stdin.end()
  })
}

function sendContentLengthMcpSession(messages) {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn(process.execPath, [mcpScript], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const chunks = []
    let err = ''
    proc.stdout.on('data', (chunk) => chunks.push(chunk))
    proc.stderr.on('data', (chunk) => { err += chunk.toString('utf8') })
    proc.on('error', rejectPromise)
    proc.on('close', (code) => {
      resolvePromise({ code, buf: Buffer.concat(chunks), err })
    })
    for (const msg of messages) {
      const body = Buffer.from(JSON.stringify(msg), 'utf8')
      proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
      proc.stdin.write(body)
    }
    proc.stdin.end()
  })
}

test('mcp-server.mjs supports NDJSON JSON-RPC 2.0 initialize, tools/list, tools/call, and -32601', async () => {
  assert.ok(existsSync(mcpScript), 'scripts/mcp-server.mjs must exist')
  const { code, out, err } = await sendNdjsonMcpSession([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pf_templates', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pf_scan', arguments: { root } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'pf_render', arguments: { template: 'audit-fix', root, goal: 'Проверить MCP', profile: 'compact' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'pf_check', arguments: { root, text: 'Подготовь diff и unit-тест для проверки.\n' } } },
    { jsonrpc: '2.0', id: 7, method: 'unknown/method' },
  ])
  assert.equal(code, 0, `mcp-server exited ${code}: ${err}`)
  const replies = out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const byId = new Map(replies.map((r) => [r.id, r]))

  assert.equal(byId.get(1)?.result?.serverInfo?.name, 'prompt-forge')
  const tools = byId.get(2)?.result?.tools || []
  const names = tools.map((t) => t.name)
  for (const name of ['pf_scan', 'pf_check', 'pf_render', 'pf_templates']) {
    assert.ok(names.includes(name), `missing tool ${name} in ${JSON.stringify(names)}`)
  }
  assert.ok(!byId.get(3)?.error, `pf_templates failed: ${JSON.stringify(byId.get(3))}`)
  assert.ok(!byId.get(4)?.error, `pf_scan failed: ${JSON.stringify(byId.get(4))}`)
  assert.ok(!byId.get(5)?.error, `pf_render failed: ${JSON.stringify(byId.get(5))}`)
  assert.ok(!byId.get(6)?.error, `pf_check failed: ${JSON.stringify(byId.get(6))}`)
  assert.equal(byId.get(7)?.error?.code, -32601)
})

test('mcp-server.mjs supports Content-Length framing', async () => {
  assert.ok(existsSync(mcpScript), 'scripts/mcp-server.mjs must exist')
  const { code, buf, err } = await sendContentLengthMcpSession([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ])
  assert.equal(code, 0, `mcp-server exited ${code}: ${err}`)
  const text = buf.toString('utf8')
  assert.match(text, /Content-Length:\s*\d+/i)
  assert.match(text, /"pf_scan"/)
})

test('readonly-guard-hook.mjs allows when unlocked, denies writes when locked, and auto-clears on exit/execute', () => {
  assert.ok(existsSync(hookScript), 'scripts/readonly-guard-hook.mjs must exist')
  const dir = mkdtempSync(join(tmpdir(), 'pf-hook-'))
  const lock = join(dir, 'readonly.lock')
  try {
    // 1. Unlocked -> allow
    const allowWrite = runHook(
      { hookEventName: 'PreToolUse', toolCall: { name: 'write_file', args: { Path: '/tmp/a' } } },
      { PROMPTFORGE_LOCK_FILE: lock },
    )
    assert.equal(allowWrite.status, 0)
    assert.equal(JSON.parse(allowWrite.stdout).decision, 'allow')

    // 2. Lock active -> deny write_file, edit_file, mutating run_command
    writeFileSync(lock, JSON.stringify({ active: true, ts: Date.now() }))
    for (const tc of [
      { name: 'write_file', args: { Path: '/tmp/a' } },
      { name: 'edit_file', args: { Path: '/tmp/a' } },
      { name: 'run_command', args: { CommandLine: 'rm -rf foo' } },
      { name: 'run_command', args: { CommandLine: 'git commit -m test' } },
      { name: 'run_command', args: { CommandLine: 'npm run release' } },
    ]) {
      const res = runHook({ hookEventName: 'PreToolUse', toolCall: tc }, { PROMPTFORGE_LOCK_FILE: lock })
      assert.equal(res.status, 0)
      assert.equal(JSON.parse(res.stdout).decision, 'deny', `expected deny for ${JSON.stringify(tc)}`)
    }

    // 3. Read-only run_command allowed while locked
    for (const cmd of [
      'node scripts/context-scan.mjs .',
      'node scripts/pf.mjs check -',
      'git status --short',
    ]) {
      const res = runHook(
        { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: cmd } } },
        { PROMPTFORGE_LOCK_FILE: lock },
      )
      assert.equal(res.status, 0)
      assert.equal(JSON.parse(res.stdout).decision, 'allow', `expected allow for read-only cmd: ${cmd}`)
    }

    // 4. Auto-clear on "выполняй"
    const execUnlock = runHook(
      { hookEventName: 'PreToolUse', lastUserInput: 'выполняй', toolCall: { name: 'write_file', args: { Path: '/tmp/a' } } },
      { PROMPTFORGE_LOCK_FILE: lock },
    )
    assert.equal(execUnlock.status, 0)
    assert.equal(JSON.parse(execUnlock.stdout).decision, 'allow')
    assert.equal(existsSync(lock), false, 'lock file should be removed on выполняй')

    // 5. Auto-clear on /promptforge exit
    writeFileSync(lock, JSON.stringify({ active: true, ts: Date.now() }))
    const exitUnlock = runHook(
      { hookEventName: 'PreToolUse', lastUserInput: '/promptforge exit', toolCall: { name: 'edit_file', args: { Path: '/tmp/a' } } },
      { PROMPTFORGE_LOCK_FILE: lock },
    )
    assert.equal(exitUnlock.status, 0)
    assert.equal(JSON.parse(exitUnlock.stdout).decision, 'allow')
    assert.equal(existsSync(lock), false, 'lock file should be removed on /promptforge exit')

    // 6. Expired lock (> 2h) fails open and cleans up
    writeFileSync(lock, JSON.stringify({ active: true, ts: Date.now() - 3 * 60 * 60 * 1000 }))
    const oldDate = new Date(Date.now() - 3 * 60 * 60 * 1000)
    utimesSync(lock, oldDate, oldDate)
    const expRes = runHook(
      { hookEventName: 'PreToolUse', toolCall: { name: 'write_file', args: { Path: '/tmp/a' } } },
      { PROMPTFORGE_LOCK_FILE: lock },
    )
    assert.equal(expRes.status, 0)
    assert.equal(JSON.parse(expRes.stdout).decision, 'allow')
    assert.equal(existsSync(lock), false, 'expired lock file should be removed')

    // 7. Invalid/empty stdin fails open
    const bad = runHook('{not-json', { PROMPTFORGE_LOCK_FILE: lock })
    assert.equal(bad.status, 0)
    assert.equal(bad.stdout.trim(), '{}')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
