#!/usr/bin/env node
// Zero-dependency stdio JSON-RPC 2.0 MCP server for PromptForge.
// Supports both newline-delimited JSON (NDJSON) and Content-Length framing.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanContext } from './context-scan.mjs'
import { checkPrompt } from './pf.mjs'
import { listTemplates, renderPrompt } from './render-prompt.mjs'

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf8')).version || '2.0.0')
  } catch {
    return '2.0.0'
  }
})()

const TOOLS = [
  {
    name: 'pf_scan',
    description: 'Read-only project and host environment snapshot (stack, git status/tags, versions, CI workflows, instructions, monorepo, tests/lint/typecheck, .promptforge.json, OS/kernel/shell environment and platform guardrails).',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Absolute path to project root directory' },
      },
      required: ['root'],
    },
  },
  {
    name: 'pf_check',
    description: 'Run PromptForge lint (wording, secrets, and operational safety rules), bilingual 9-block scorer with high-risk safety gates (circuit-breaker, rollback, clean-state), and fact-grounding check against a project root.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Prompt text to evaluate' },
        root: { type: 'string', description: 'Optional project root path for fact-grounding' },
        strict: { type: 'boolean', description: 'Require an explicit verifiable artifact' },
        autofix: { type: 'boolean', description: 'Apply deterministic wording fixes and redact secrets before scoring' },
        profile: { type: 'string', enum: ['compact', 'standard', 'strict'] },
      },
      required: ['text'],
    },
  },
  {
    name: 'pf_render',
    description: 'Render a PromptForge template hydrated with real facts from context-scan.',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: 'Template name (e.g. audit-fix, feature, debug, refactor-migrate)' },
        root: { type: 'string', description: 'Optional project root path for fact hydration' },
        goal: { type: 'string', description: 'Concrete task goal' },
        profile: { type: 'string', enum: ['compact', 'standard', 'strict'] },
      },
      required: ['template'],
    },
  },
  {
    name: 'pf_templates',
    description: 'List all available PromptForge templates with titles and sizes.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
]

function callTool(name, args = {}) {
  if (name === 'pf_templates') {
    return listTemplates(PLUGIN_ROOT)
  }
  if (name === 'pf_scan') {
    if (!args.root) throw new Error('pf_scan requires "root"')
    const info = scanContext(resolve(String(args.root)))
    if (!info.exists) throw new Error(`directory not found: ${info.root}`)
    return info
  }
  if (name === 'pf_render') {
    const rendered = renderPrompt({
      template: String(args.template || 'audit-fix'),
      root: args.root ? resolve(String(args.root)) : null,
      goal: args.goal ? String(args.goal) : '',
      profile: args.profile ? String(args.profile) : 'standard',
      pluginRoot: PLUGIN_ROOT,
    })
    return { template: String(args.template || 'audit-fix'), profile: String(args.profile || 'standard'), prompt: rendered }
  }
  if (name === 'pf_check') {
    if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('pf_check requires non-empty "text"')
    return checkPrompt(args.text, {
      root: args.root ? resolve(String(args.root)) : null,
      strict: args.strict === true,
      autofix: args.autofix === true,
      profile: args.profile ? String(args.profile) : 'standard',
    })
  }
  throw new Error(`unknown tool: ${name}`)
}

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  const isNotification = id === undefined || id === null

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null
  }
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'prompt-forge', version: SERVER_VERSION },
      },
    }
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
  }
  if (method === 'tools/call') {
    try {
      const data = callTool(params?.name, params?.arguments || {})
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
        },
      }
    } catch (e) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: e.message }],
        },
      }
    }
  }
  if (isNotification) return null
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  }
}

let framing = 'ndjson'
let buffer = Buffer.alloc(0)

function sendResponse(obj) {
  if (!obj) return
  const payload = Buffer.from(JSON.stringify(obj), 'utf8')
  if (framing === 'content-length') {
    process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`)
    process.stdout.write(payload)
  } else {
    process.stdout.write(payload.toString('utf8') + '\n')
  }
}

function processBuffer() {
  while (buffer.length > 0) {
    // Skip leading CR/LF whitespace between messages
    let start = 0
    while (start < buffer.length && (buffer[start] === 0x0d || buffer[start] === 0x0a)) start++
    if (start > 0) buffer = buffer.subarray(start)
    if (buffer.length === 0) break

    const headerPreview = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii')
    if (/^Content-Length:/i.test(headerPreview)) {
      framing = 'content-length'
      const sepIdx = buffer.indexOf('\r\n\r\n')
      const lfSepIdx = sepIdx === -1 ? buffer.indexOf('\n\n') : -1
      const headerEnd = sepIdx !== -1 ? sepIdx : lfSepIdx
      const sepLen = sepIdx !== -1 ? 4 : 2
      if (headerEnd === -1) break
      const headerText = buffer.subarray(0, headerEnd).toString('ascii')
      const m = headerText.match(/Content-Length:\s*(\d+)/i)
      if (!m) {
        buffer = buffer.subarray(headerEnd + sepLen)
        continue
      }
      const len = Number(m[1])
      if (buffer.length < headerEnd + sepLen + len) break
      const body = buffer.subarray(headerEnd + sepLen, headerEnd + sepLen + len).toString('utf8')
      buffer = buffer.subarray(headerEnd + sepLen + len)
      try {
        sendResponse(handleMessage(JSON.parse(body)))
      } catch (e) {
        sendResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: e.message } })
      }
    } else {
      const nlIdx = buffer.indexOf('\n')
      if (nlIdx === -1) break
      const line = buffer.subarray(0, nlIdx).toString('utf8').trim()
      buffer = buffer.subarray(nlIdx + 1)
      if (!line) continue
      framing = 'ndjson'
      try {
        sendResponse(handleMessage(JSON.parse(line)))
      } catch (e) {
        sendResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: e.message } })
      }
    }
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  processBuffer()
})

process.stdin.on('end', () => {
  if (buffer.length > 0 && framing === 'ndjson') {
    const tail = buffer.toString('utf8').trim()
    buffer = Buffer.alloc(0)
    if (tail) {
      try {
        sendResponse(handleMessage(JSON.parse(tail)))
      } catch {}
    }
  }
})
