#!/usr/bin/env node
// Fail-open PreToolUse read-only guardrail for interactive /promptforge sessions.
// Only blocks write/mutating tool calls when an active, non-expired lock file exists.
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const MAX_LOCK_AGE_MS = 2 * 60 * 60 * 1000
const WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
])
const EXIT_RE = /^\s*(?:\/promptforge\s+exit|выход|хватит|стоп|выполняй|запускай|go)(?=$|[\s.,!?;:])/i
const READONLY_PF_SCRIPT_RE = /^node\s+(?:["']?[^"'\s]*?)?(?:context-scan|lint-prompt|score-prompt|pf|validate)\.mjs\b/i
const READONLY_SHELL_RE = /^(?:git\s+(?:status|diff|log|branch|tag|rev-parse|remote)|ls|cat|head|tail|wc|pwd|which|echo|printf)\b/i
const MUTATING_SHELL_RE = /(?:(?:^|[^-])>{1,2}\s|\btee\b|\brm\b|\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\bchmod\b|\bchown\b|\bgit\s+(?:add|commit|push|tag|reset|checkout|clean|rebase|merge|stash)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run|install|publish|ci|exec)\b|\bpython3?\s+-c\b)/i

function resolveLockFile(payload) {
  if (process.env.PROMPTFORGE_LOCK_FILE) return process.env.PROMPTFORGE_LOCK_FILE
  const rawSid = String(payload?.conversationId || payload?.sessionId || '')
  const clean = rawSid.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
  return clean ? join(tmpdir(), `promptforge-readonly-${clean}.lock`) : join(tmpdir(), 'promptforge-readonly.lock')
}

function clearLock(lockPath) {
  try {
    if (existsSync(lockPath)) unlinkSync(lockPath)
  } catch {}
}

function isLockActive(lockPath) {
  if (!existsSync(lockPath)) return false
  try {
    const st = statSync(lockPath)
    if (Date.now() - st.mtimeMs > MAX_LOCK_AGE_MS) {
      clearLock(lockPath)
      return false
    }
    const raw = readFileSync(lockPath, 'utf8').trim()
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (typeof parsed.ts === 'number' && Date.now() - parsed.ts > MAX_LOCK_AGE_MS) {
          clearLock(lockPath)
          return false
        }
      } catch {}
    }
    return true
  } catch {
    return false
  }
}

function isReadOnlyCommand(cmd) {
  const s = String(cmd || '').trim()
  if (!s) return true
  if (MUTATING_SHELL_RE.test(s)) return false
  return READONLY_PF_SCRIPT_RE.test(s) || READONLY_SHELL_RE.test(s)
}

function decide(payload) {
  const lockPath = resolveLockFile(payload)
  const lastUserInput = String(payload?.lastUserInput || '')
  if (lastUserInput && EXIT_RE.test(lastUserInput)) {
    clearLock(lockPath)
    return { decision: 'allow' }
  }
  if (!isLockActive(lockPath)) {
    return { decision: 'allow' }
  }

  const tc = payload?.toolCall || {}
  const name = String(tc.name || '')
  const args = tc.args && typeof tc.args === 'object' ? tc.args : {}

  if (WRITE_TOOLS.has(name)) {
    return {
      decision: 'deny',
      reason: 'PromptForge read-only mode is active: file edits are blocked until you exit or say "выполняй".',
    }
  }
  if (name === 'run_command') {
    const cmd = String(args.CommandLine || '')
    if (!isReadOnlyCommand(cmd)) {
      return {
        decision: 'deny',
        reason: 'PromptForge read-only mode is active: mutating shell commands are blocked until you exit or say "выполняй".',
      }
    }
  }
  return { decision: 'allow' }
}

function main() {
  try {
    const raw = readFileSync(0, 'utf8')
    if (!raw.trim()) {
      process.stdout.write('{}\n')
      return
    }
    const payload = JSON.parse(raw)
    const out = decide(payload)
    process.stdout.write(JSON.stringify(out) + '\n')
  } catch {
    process.stdout.write('{}\n')
  }
}

main()
