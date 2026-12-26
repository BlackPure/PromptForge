import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(__dirname)
const TEMPLATES_DIR = join(ROOT, 'templates')
const SCORE_SCRIPT = join(ROOT, 'scripts', 'score-prompt.mjs')
const LINT_SCRIPT = join(ROOT, 'scripts', 'lint-prompt.mjs')

function extractTextBlock(md, name) {
  const m = md.match(/```text\r?\n([\s\S]*?)```/)
  assert.ok(m, `${name} must contain a fenced \`\`\`text block`)
  return m[1]
}

function getTemplateFiles() {
  return readdirSync(TEMPLATES_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
}

describe('always-on rules/AGENTS.md hygiene', () => {
  it('stays <= 3800 UTF-8 bytes and preserves validate.mjs invariants', () => {
    const content = readFileSync(join(ROOT, 'rules', 'AGENTS.md'), 'utf8')
    const bytes = Buffer.byteLength(content, 'utf8')
    assert.ok(bytes <= 3800, `rules/AGENTS.md is ${bytes} UTF-8 bytes (must be <= 3800)`)

    const lower = content.toLowerCase()
    for (const phrase of [
      'только',
      'не задавай уточняющих вопросов',
      'не выполняй целевую задачу',
      'формат ответа',
    ]) {
      assert.ok(lower.includes(phrase), `rules/AGENTS.md missing case-insensitive phrase: ${phrase}`)
    }
    for (const exact of [
      'Интерактивный режим `/promptforge`',
      'skills/promptforge/SKILL.md',
    ]) {
      assert.ok(content.includes(exact), `rules/AGENTS.md missing required phrase: ${exact}`)
    }
  })
})

describe('templates inventory, 9/9 blocks, and lint cleanliness', () => {
  it('contains >= 11 templates including refactor-migrate, subagent-or-plan, ui-frontend, and perf-optimize', () => {
    const files = getTemplateFiles()
    assert.ok(files.length >= 11, `expected >= 11 templates, found ${files.length}`)
    for (const req of ['refactor-migrate.md', 'subagent-or-plan.md', 'ui-frontend.md', 'perf-optimize.md']) {
      assert.ok(files.includes(req), `missing templates/${req}`)
    }
    for (const f of files) {
      const md = readFileSync(join(TEMPLATES_DIR, f), 'utf8')
      extractTextBlock(md, `templates/${f}`)
    }
  })

  it('scores 9/9 architecture blocks and zero vague defects for every template', () => {
    for (const f of getTemplateFiles()) {
      const md = readFileSync(join(TEMPLATES_DIR, f), 'utf8')
      const body = extractTextBlock(md, `templates/${f}`)
      const res = spawnSync(process.execPath, [SCORE_SCRIPT, '--json', '-'], {
        input: body,
        encoding: 'utf8',
      })
      assert.equal(res.status, 0, `score-prompt failed on ${f}: ${res.stderr}`)
      const parsed = JSON.parse(res.stdout)
      const missing = Object.entries(parsed.blocks)
        .filter(([, ok]) => !ok)
        .map(([id]) => id)
      assert.deepEqual(missing, [], `templates/${f} missing blocks: ${missing.join(', ')}`)
      const vague = parsed.defects.filter((d) => d.type === 'vague')
      assert.deepEqual(vague, [], `templates/${f} contains vague phrases: ${JSON.stringify(vague)}`)
    }
  })

  it('passes lint-prompt.mjs with 0 findings for every template', () => {
    for (const f of getTemplateFiles()) {
      const md = readFileSync(join(TEMPLATES_DIR, f), 'utf8')
      const body = extractTextBlock(md, `templates/${f}`)
      const res = spawnSync(process.execPath, [LINT_SCRIPT, '-'], {
        input: body,
        encoding: 'utf8',
      })
      assert.equal(res.status, 0, `lint-prompt failed on templates/${f}: ${res.stdout}${res.stderr}`)
      assert.match(res.stdout, /PromptForge lint: OK \(0 findings\)/)
    }
  })
})

describe('docs actionability and relative reference integrity', () => {
  it('documents cross-platform paths and score-prompt.mjs --json - in SKILL.md and reference', () => {
    const skill = readFileSync(join(ROOT, 'skills', 'promptforge', 'SKILL.md'), 'utf8')
    const ref = readFileSync(join(ROOT, 'references', 'prompt-forge.md'), 'utf8')

    for (const [name, text] of [
      ['skills/promptforge/SKILL.md', skill],
      ['references/prompt-forge.md', ref],
    ]) {
      assert.ok(
        text.includes('~/.gemini/config/plugins/prompt-forge'),
        `${name} missing POSIX plugin path ~/.gemini/config/plugins/prompt-forge`,
      )
      assert.ok(
        text.includes('%USERPROFILE%\\.gemini\\config\\plugins\\prompt-forge'),
        `${name} missing Windows plugin path %USERPROFILE%\\.gemini\\config\\plugins\\prompt-forge`,
      )
      assert.ok(
        text.includes('scripts/score-prompt.mjs --json -'),
        `${name} missing scorer command scripts/score-prompt.mjs --json -`,
      )
    }

    assert.match(ref, /матрица выбора шаблона/i, 'references/prompt-forge.md missing матрица выбора шаблона')
    assert.match(ref, /антипаттерны/i, 'references/prompt-forge.md missing антипаттерны')
  })

  it('documents ask_question, MCP tools, density profiles, and ships valid mcp_config.json + hooks.json', () => {
    const skill = readFileSync(join(ROOT, 'skills', 'promptforge', 'SKILL.md'), 'utf8')
    assert.ok(skill.includes('ask_question'), 'SKILL.md must document ask_question')
    for (const tool of ['pf_scan', 'pf_check', 'pf_render', 'pf_templates']) {
      assert.ok(skill.includes(tool), `SKILL.md must document MCP tool ${tool}`)
    }
    for (const prof of ['compact', 'standard', 'strict']) {
      assert.ok(skill.includes(prof), `SKILL.md must document density profile ${prof}`)
    }
    assert.match(skill, /рефакторинг или миграция/i, 'SKILL.md Step 1 menu must include refactor/migration')

    const mcpPath = join(ROOT, 'mcp_config.json')
    const hooksPath = join(ROOT, 'hooks.json')
    assert.ok(existsSync(mcpPath), 'mcp_config.json must exist')
    assert.ok(existsSync(hooksPath), 'hooks.json must exist')
    const mcp = JSON.parse(readFileSync(mcpPath, 'utf8'))
    assert.ok(mcp.mcpServers?.['prompt-forge'], 'mcp_config.json must register prompt-forge server')
    const hooks = JSON.parse(readFileSync(hooksPath, 'utf8'))
    assert.ok(hooks['prompt-forge-readonly-guard']?.PreToolUse, 'hooks.json must define PreToolUse guard')
  })

  it('has >= 3 relative doc/script/template references and all exist on disk', () => {
    const files = [
      join(ROOT, 'rules', 'AGENTS.md'),
      join(ROOT, 'skills', 'promptforge', 'SKILL.md'),
      join(ROOT, 'references', 'prompt-forge.md'),
    ]
    const refRe = /(?:scripts|templates|references)\/[A-Za-z0-9._-]+\.(?:mjs|md)/g
    const found = new Set()
    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      for (const m of content.matchAll(refRe)) {
        found.add(m[0])
      }
    }
    assert.ok(found.size >= 3, `expected >= 3 relative refs, got ${found.size}`)
    const missing = [...found].filter((rel) => !existsSync(join(ROOT, rel)))
    assert.deepEqual(missing, [], `missing referenced files: ${missing.join(', ')}`)
  })
})
