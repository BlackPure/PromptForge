#!/usr/bin/env node
// Unified PromptForge CLI: scan | templates | render | check | guard
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatContextMarkdown, scanContext } from './context-scan.mjs'
import { autofixPrompt, lintPrompt } from './lint-prompt.mjs'
import { listTemplates, renderPrompt } from './render-prompt.mjs'
import { scorePrompt } from './score-prompt.mjs'

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_LOCK_FILE = join(tmpdir(), 'promptforge-readonly.lock')

export function resolveLockFile(sessionId = '') {
  if (process.env.PROMPTFORGE_LOCK_FILE) return process.env.PROMPTFORGE_LOCK_FILE
  const clean = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
  return clean ? join(tmpdir(), `promptforge-readonly-${clean}.lock`) : DEFAULT_LOCK_FILE
}

function checkGrounding(text, info) {
  const verifiedCommands = []
  const unknownScripts = []
  const existingPaths = []
  const missingPaths = []
  if (!info || !info.exists) {
    return { checked: false, verifiedCommands, unknownScripts, existingPaths, missingPaths }
  }

  const pkgScripts = info.package?.scripts && typeof info.package.scripts === 'object' ? info.package.scripts : null
  const scriptRe = /\b(?:npm|pnpm|yarn|bun)\s+run\s+([A-Za-z0-9:._-]+)/g
  const seenCmds = new Set()
  for (const m of text.matchAll(scriptRe)) {
    const full = m[0].trim()
    const scriptName = m[1]
    if (seenCmds.has(full)) continue
    seenCmds.add(full)
    if (pkgScripts) {
      if (Object.prototype.hasOwnProperty.call(pkgScripts, scriptName)) verifiedCommands.push(full)
      else unknownScripts.push(full)
    } else {
      unknownScripts.push(full)
    }
  }

  const pathRe = /(?:^|[\s`"'(\[,])((?:scripts|src|tests|templates|references|rules|skills|docs)\/[A-Za-z0-9._\/-]+\.(?:mjs|js|ts|tsx|jsx|py|md|json|yml|yaml|rs|go|toml|txt|sh))/g
  const seenPaths = new Set()
  for (const m of text.matchAll(pathRe)) {
    const rel = m[1]
    if (seenPaths.has(rel)) continue
    seenPaths.add(rel)
    if (existsSync(join(info.root, rel))) existingPaths.push(rel)
    else missingPaths.push(rel)
  }

  return { checked: true, verifiedCommands, unknownScripts, existingPaths, missingPaths }
}

export function checkPrompt(text, opts = {}) {
  const strict = opts.strict === true
  const profile = opts.profile || 'standard'
  const workingText = opts.autofix ? autofixPrompt(text) : text
  const lint = lintPrompt(workingText, { strict })
  const score = scorePrompt(workingText, { profile })
  const info = opts.root ? scanContext(opts.root) : null
  const grounding = checkGrounding(workingText, info)
  const ok = lint.ok && score.score >= 75 && grounding.unknownScripts.length === 0
  return {
    ok,
    riskTier: score.riskTier,
    safetyGates: score.safetyGates,
    ...(opts.autofix ? { autofixedText: workingText } : {}),
    lint,
    score,
    grounding,
  }
}

function getOpt(args, flag) {
  const idx = args.indexOf(flag)
  return idx >= 0 && args[idx + 1] !== undefined ? args[idx + 1] : null
}

function readInput(fileArg) {
  const file = !fileArg || fileArg === '-' ? null : fileArg
  return file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8')
}

function printUsage() {
  console.log([
    'Usage:',
    '  node scripts/pf.mjs scan [root] [--json]',
    '  node scripts/pf.mjs templates [--json]',
    '  node scripts/pf.mjs render --template <name> [--root <dir>] [--goal <text>] [--profile compact|standard|strict]',
    '  node scripts/pf.mjs check [--root <dir>] [--profile compact|standard|strict] [--strict] [--autofix] [--json] <file|->',
    '  node scripts/pf.mjs guard <on|off|status> [--session <id>]',
  ].join('\n'))
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2)
  const asJson = rest.includes('--json')

  if (!cmd || cmd === '--help' || cmd === '-h') {
    printUsage()
    process.exit(cmd ? 0 : 2)
  }

  try {
    if (cmd === 'scan') {
      const rootArg = rest.find((a) => !a.startsWith('-'))
      const info = scanContext(resolve(rootArg || process.cwd()))
      if (!info.exists) {
        console.error('pf scan: directory not found: ' + info.root)
        process.exit(2)
      }
      console.log(asJson ? JSON.stringify(info, null, 2) : formatContextMarkdown(info))
      process.exit(0)
    }

    if (cmd === 'templates') {
      const list = listTemplates(PLUGIN_ROOT)
      if (asJson) {
        console.log(JSON.stringify(list, null, 2))
      } else {
        for (const t of list) console.log(`- ${t.name} (${t.file}) — ${t.title}`)
      }
      process.exit(0)
    }

    if (cmd === 'render') {
      const template = getOpt(rest, '--template') || 'audit-fix'
      const rootDir = getOpt(rest, '--root')
      const goal = getOpt(rest, '--goal') || ''
      const profile = getOpt(rest, '--profile') || 'standard'
      const rendered = renderPrompt({
        template,
        root: rootDir ? resolve(rootDir) : null,
        goal,
        profile,
        pluginRoot: PLUGIN_ROOT,
      })
      process.stdout.write(rendered.endsWith('\n') ? rendered : rendered + '\n')
      process.exit(0)
    }

    if (cmd === 'check') {
      const rootDir = getOpt(rest, '--root')
      const profile = getOpt(rest, '--profile') || 'standard'
      const strict = rest.includes('--strict')
      const autofix = rest.includes('--autofix')
      const skip = new Set()
      for (const f of ['--root', '--profile']) {
        const i = rest.indexOf(f)
        if (i >= 0) { skip.add(i); skip.add(i + 1) }
      }
      const fileArg = rest.find((a, i) => !skip.has(i) && (!a.startsWith('--') || a === '-'))
      const text = readInput(fileArg)
      if (!text.trim()) {
        console.error('pf check: empty input')
        process.exit(2)
      }
      const res = checkPrompt(text, {
        root: rootDir ? resolve(rootDir) : null,
        strict,
        autofix,
        profile,
      })
      if (asJson) {
        console.log(JSON.stringify(res, null, 2))
      } else {
        console.log(`pf check: ${res.ok ? 'OK' : 'FAIL'} | score=${res.score.score}/100 (${res.score.grade}) | risk=${res.riskTier} | lint=${res.lint.findingsCount} findings (op-safety=${res.lint.opSafetyCount ?? 0}) | unknownScripts=${res.grounding.unknownScripts.length} | missingPaths=${res.grounding.missingPaths.length}`)
      }
      process.exit(res.ok ? 0 : 1)
    }

    if (cmd === 'guard') {
      const action = rest[0] || 'status'
      const session = getOpt(rest, '--session') || ''
      const lockPath = resolveLockFile(session)
      if (action === 'on') {
        writeFileSync(lockPath, JSON.stringify({ active: true, ts: Date.now(), session }), 'utf8')
        console.log(`PromptForge guard: ON (${lockPath})`)
        process.exit(0)
      }
      if (action === 'off') {
        if (existsSync(lockPath)) unlinkSync(lockPath)
        console.log(`PromptForge guard: OFF (${lockPath})`)
        process.exit(0)
      }
      const active = existsSync(lockPath)
      console.log(`PromptForge guard: ${active ? 'ON' : 'OFF'} (${lockPath})`)
      process.exit(0)
    }

    console.error(`pf: unknown command "${cmd}"`)
    printUsage()
    process.exit(2)
  } catch (e) {
    console.error('pf: ' + e.message)
    process.exit(2)
  }
}
