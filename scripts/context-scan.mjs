#!/usr/bin/env node
// Read-only, stack-agnostic project snapshot for PromptForge.
// Never writes, stages, builds or commits anything.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { release } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const GUARDRAILS_PATH = resolve(SCRIPT_DIR, '..', 'references', 'env-guardrails.json')

function loadEnvGuardrails() {
  try {
    if (!existsSync(GUARDRAILS_PATH)) return {}
    const parsed = JSON.parse(readFileSync(GUARDRAILS_PATH, 'utf8'))
    return parsed && typeof parsed.profiles === 'object' ? parsed.profiles : {}
  } catch {
    return {}
  }
}

export function detectEnvironment() {
  const isAndroid =
    process.platform === 'android' ||
    existsSync('/system/build.prop') ||
    Boolean(process.env.ANDROID_ROOT || process.env.TERMUX_VERSION)

  const osName = isAndroid
    ? 'android'
    : process.platform === 'win32'
      ? 'windows'
      : process.platform === 'darwin'
        ? 'macos'
        : 'linux'

  let shell = 'sh'
  if (osName === 'windows') {
    shell = process.env.PSVersion || (process.env.POWERSHELL_DISTRIBUTION_CHANNEL || '').includes('Core')
      ? 'pwsh'
      : 'powershell-5.1'
  } else if (process.env.SHELL) {
    shell = basename(process.env.SHELL)
  }

  const isRoot = typeof process.getuid === 'function' ? process.getuid() === 0 : false
  const capabilities = {
    kvm: osName !== 'windows' && existsSync('/dev/kvm'),
    unshare: osName !== 'windows' && (existsSync('/system/bin/unshare') || existsSync('/usr/bin/unshare')),
    ksuBusybox: osName === 'android' && existsSync('/data/adb/ksu/bin/busybox'),
    zygiskNext: osName === 'android' && existsSync('/data/adb/modules/zygisksu'),
    adbRootDir: osName === 'android' && existsSync('/data/adb'),
    isRoot,
  }

  let guardrailProfile = null
  if (osName === 'android' && (capabilities.ksuBusybox || capabilities.adbRootDir || capabilities.isRoot)) {
    guardrailProfile = 'android_root'
  } else if (osName === 'windows') {
    guardrailProfile = 'windows_ps51'
  } else if (osName === 'linux' && capabilities.isRoot) {
    guardrailProfile = 'linux_privileged'
  }

  const profiles = loadEnvGuardrails()
  const guardrails = guardrailProfile && profiles[guardrailProfile] ? profiles[guardrailProfile] : null

  return {
    os: osName,
    arch: process.arch,
    kernel: release(),
    node: process.version,
    shell,
    capabilities,
    guardrailProfile,
    guardrails,
  }
}

function sanitizeRemote(url) {
  return String(url || '').replace(/^(https?:\/\/)[^/@\s]+@/, '$1')
}

function parseWorkflowRunCommands(yamlText) {
  const cmds = []
  const lines = yamlText.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)(?:-\s*)?run:\s*(.*)$/)
    if (!m) continue
    const indent = m[1].length
    const val = m[2].trim()
    if (val === '|' || val === '>') {
      for (let j = i + 1; j < lines.length; j++) {
        const sub = lines[j]
        if (!sub.trim()) continue
        const subIndent = (sub.match(/^(\s*)/) || ['', ''])[1].length
        if (subIndent <= indent) break
        const clean = sub.trim()
        if (clean && !clean.startsWith('#')) cmds.push(clean)
        i = j
      }
    } else if (val) {
      cmds.push(val.replace(/^['"]|['"]$/g, ''))
    }
  }
  return cmds
}

export function scanContext(rootDir) {
  const root = resolve(rootDir || process.cwd())

  function run(cmd, args, opts = {}) {
    try {
      return execFileSync(cmd, args, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: opts.env || process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15000,
      }).trim()
    } catch {
      return ''
    }
  }

  function runGit(args) {
    return run('git', ['-c', 'safe.directory=*', ...args], {
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
    })
  }

  function safeRead(rel) {
    try {
      return readFileSync(join(root, rel), 'utf8')
    } catch {
      return ''
    }
  }

  function readDirSafe(rel) {
    try {
      return readdirSync(join(root, rel), { withFileTypes: true })
    } catch {
      return []
    }
  }

  function filesIn(rel, depth = 1) {
    const out = []
    const walk = (dir, left) => {
      for (const e of readDirSafe(dir)) {
        if (e.name === '.git' || e.name === 'node_modules' || e.name === 'dist') continue
        const p = join(dir, e.name)
        if (e.isDirectory() && left > 0) walk(p, left - 1)
        else if (e.isFile()) out.push(p)
      }
    }
    walk(rel, depth)
    return out
  }

  const info = {
    root,
    name: basename(root),
    exists: existsSync(root),
    stack: [],
    git: { isRepo: existsSync(join(root, '.git')), branch: '', remote: '', tags: [], commits: [], status: [], diffStat: '' },
    plugin: null,
    package: null,
    versions: {},
    changelog: { top: '' },
    build: { scripts: {}, candidateScripts: [], artifactDirs: [], artifacts: [], makeTargets: [] },
    tests: { script: '', candidates: [], testFiles: 0, packageManager: 'npm' },
    quality: { lintCandidates: [], typecheckCandidates: [] },
    ci: { workflows: [], commands: [] },
    instructions: [],
    monorepo: { isMonorepo: false, tool: '', packages: [] },
    profile: null,
    environment: detectEnvironment(),
    importantFiles: [],
  }

  if (!info.exists) return info

  // ── stack detection ────────────────────────────────────────────────────────
  if (existsSync(join(root, 'plugin.json'))) info.stack.push('Antigravity Plugin')
  if (existsSync(join(root, 'package.json'))) info.stack.push('Node.js')
  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'requirements.txt'))) info.stack.push('Python')
  if (existsSync(join(root, 'Cargo.toml'))) info.stack.push('Rust')
  if (existsSync(join(root, 'go.mod'))) info.stack.push('Go')
  if (readDirSafe('.').some((e) => e.isFile() && /\.(sln|csproj|fsproj)$/i.test(e.name))) info.stack.push('.NET')
  if (existsSync(join(root, 'pom.xml')) || existsSync(join(root, 'build.gradle')) || existsSync(join(root, 'build.gradle.kts'))) info.stack.push('JVM')
  if (existsSync(join(root, 'CMakeLists.txt'))) info.stack.push('C/C++ (CMake)')
  if (existsSync(join(root, 'AndroidManifest.xml')) || existsSync(join(root, 'app/src/main/AndroidManifest.xml'))) info.stack.push('Android')
  if (existsSync(join(root, 'Makefile'))) info.stack.push('Make')
  if (existsSync(join(root, 'Dockerfile')) || existsSync(join(root, 'docker-compose.yml')) || existsSync(join(root, 'compose.yaml'))) info.stack.push('Docker')

  // ── git ────────────────────────────────────────────────────────────────────
  if (info.git.isRepo) {
    info.git.branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'])
    info.git.remote = sanitizeRemote(runGit(['remote', 'get-url', 'origin']))
    const tagRaw = runGit(['tag', '--sort=-v:refname'])
    info.git.tags = tagRaw ? tagRaw.split('\n').filter(Boolean).slice(0, 5) : []
    const log = runGit(['log', '-5', '--format=%h%x09%ci%x09%s'])
    info.git.commits = log ? log.split('\n').map((l) => l.split('\t')) : []
    const st = runGit(['status', '--short'])
    info.git.status = st ? st.split('\n') : []
    const diffRaw = runGit(['diff', '--stat'])
    info.git.diffStat = diffRaw ? diffRaw.split('\n').slice(-1)[0] : ''
  }

  // ── package.json & monorepo ────────────────────────────────────────────────
  const pm = existsSync(join(root, 'pnpm-lock.yaml'))
    ? 'pnpm'
    : existsSync(join(root, 'yarn.lock'))
      ? 'yarn'
      : (existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock')))
        ? 'bun'
        : 'npm'
  info.tests.packageManager = pm

  const pkgRaw = safeRead('package.json')
  let pkg = null
  if (pkgRaw) {
    try {
      pkg = JSON.parse(pkgRaw)
      info.package = {
        name: pkg.name,
        version: pkg.version,
        description: pkg.description,
        scripts: pkg.scripts || {},
        engines: pkg.engines || {},
        packageManager: pkg.packageManager || '',
      }
      info.tests.script = String(pkg.scripts?.test || '')
      for (const [k, v] of Object.entries(pkg.scripts || {})) {
        if (/build|release|dist|package|compile|bundle|ship|installer/i.test(k)) info.build.scripts[k] = String(v)
        if (/^(?:lint|eslint|biome|ruff|check|format:check)$/i.test(k)) info.quality.lintCandidates.push(`${pm} run ${k}`)
        if (/^(?:typecheck|type-check|tsc|types)$/i.test(k)) info.quality.typecheckCandidates.push(`${pm} run ${k}`)
      }
      if (Array.isArray(pkg.workspaces)) {
        info.monorepo = { isMonorepo: true, tool: 'npm/yarn workspaces', packages: pkg.workspaces }
      } else if (pkg.workspaces && Array.isArray(pkg.workspaces.packages)) {
        info.monorepo = { isMonorepo: true, tool: 'npm/yarn workspaces', packages: pkg.workspaces.packages }
      }
    } catch {
      info.package = { error: 'package.json is not valid JSON' }
    }
  }

  const pnpmWs = safeRead('pnpm-workspace.yaml')
  if (pnpmWs) {
    const pkgs = [...pnpmWs.matchAll(/^\s*-\s*['"]?([^'"\n]+)['"]?\s*$/gm)].map((m) => m[1].trim())
    info.monorepo = { isMonorepo: true, tool: 'pnpm-workspace', packages: pkgs }
  }

  // ── versions ───────────────────────────────────────────────────────────────
  const addVersion = (source, value) => {
    const v = String(value || '').trim()
    if (!v) return
    ;(info.versions[source] ||= [])
    if (!info.versions[source].includes(v)) info.versions[source].push(v)
  }
  if (pkg?.version) addVersion('package.json', pkg.version)

  const pluginRaw = safeRead('plugin.json')
  if (pluginRaw) {
    try {
      const pj = JSON.parse(pluginRaw)
      if (pj && typeof pj === 'object') {
        if (pj.version) addVersion('plugin.json', pj.version)
        const skills = readDirSafe('skills')
          .filter((e) => e.isDirectory() && existsSync(join(root, 'skills', e.name, 'SKILL.md')))
          .map((e) => e.name)
          .sort()
          .map((name) => ({ name, path: 'skills/' + name + '/SKILL.md' }))
        const rules = readDirSafe('rules')
          .filter((e) => e.isFile() && /\.md$/i.test(e.name))
          .map((e) => 'rules/' + e.name)
          .sort()
        const templates = readDirSafe('templates')
          .filter((e) => e.isFile() && /\.md$/i.test(e.name))
          .map((e) => 'templates/' + e.name)
          .sort()
        const scripts = readDirSafe('scripts')
          .filter((e) => e.isFile() && /\.(mjs|js|py|sh)$/i.test(e.name))
          .map((e) => 'scripts/' + e.name)
          .sort()
        info.plugin = {
          name: String(pj.name || ''),
          version: String(pj.version || ''),
          skills,
          rules,
          templates,
          scripts,
        }
      }
    } catch {}
  }

  const py = safeRead('pyproject.toml')
  if (py) {
    const m = py.match(/^\s*version\s*=\s*["']([^"']+)["']/m)
    if (m) addVersion('pyproject.toml', m[1])
    if (/\[tool\.ruff/i.test(py)) info.quality.lintCandidates.push('ruff check .')
    if (/\[tool\.mypy/i.test(py)) info.quality.typecheckCandidates.push('mypy .')
  }
  const cargo = safeRead('Cargo.toml')
  if (cargo) {
    const m = cargo.match(/^\s*version\s*=\s*["']([^"']+)["']/m)
    if (m) addVersion('Cargo.toml', m[1])
    if (/^\s*\[workspace\]/m.test(cargo)) {
      const mem = cargo.match(/members\s*=\s*\[([\s\S]*?)\]/)
      const packages = mem ? [...mem[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]) : []
      info.monorepo = { isMonorepo: true, tool: 'cargo workspace', packages }
    }
  }
  for (const f of readDirSafe('.').filter((e) => e.isFile() && /\.(csproj|fsproj)$/i.test(e.name))) {
    const t = safeRead(f.name)
    const m = t.match(/<(?:Version|VersionPrefix|AssemblyVersion)>\s*([^<]+)\s*</i)
    if (m) addVersion(f.name, m[1].trim())
  }
  for (const f of filesIn('installer', 2).filter((p) => /\.(cs|cpp|rs|go|py|mjs|js|ts)$/i.test(p)).slice(0, 30)) {
    const t = safeRead(f)
    const m = t.match(/(?:AppVersion|APP_VERSION|ApplicationVersion|ProductVersion|PACKAGE_VERSION|__version__)\s*[:=]\s*["']([^"']+)["']/i)
    if (m) addVersion(f.replace(/\\/g, '/'), m[1])
  }
  const readme = safeRead('README.md')
  const mr = readme.match(/badge\/release-v?([0-9]+(?:\.[0-9A-Za-z]+){1,3})/i) || readme.match(/(?:release|version)[-_ ]v?([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i)
  if (mr) addVersion('README.md', mr[1].replace(/[-_]+$/, ''))
  const ch = safeRead('CHANGELOG.md')
  const mc = ch.match(/^##\s+(.+)$/m)
  if (mc) addVersion('CHANGELOG.md heading', mc[1].trim())
  info.changelog.top = ch ? ch.split(/\r?\n/).slice(0, 26).join('\n') : ''

  // ── quality config files ───────────────────────────────────────────────────
  if (existsSync(join(root, 'tsconfig.json')) && !info.quality.typecheckCandidates.some((c) => /tsc|typecheck/i.test(c))) {
    info.quality.typecheckCandidates.push('npx tsc --noEmit')
  }
  if (readDirSafe('.').some((e) => e.isFile() && /^(?:eslint\.config\.|\.eslintrc)/.test(e.name)) && !info.quality.lintCandidates.some((c) => /eslint|lint/i.test(c))) {
    info.quality.lintCandidates.push('npx eslint .')
  }
  if (existsSync(join(root, 'biome.json')) && !info.quality.lintCandidates.some((c) => /biome/i.test(c))) {
    info.quality.lintCandidates.push('npx biome check .')
  }
  if (existsSync(join(root, 'ruff.toml')) && !info.quality.lintCandidates.includes('ruff check .')) {
    info.quality.lintCandidates.push('ruff check .')
  }
  if (existsSync(join(root, 'mypy.ini')) && !info.quality.typecheckCandidates.includes('mypy .')) {
    info.quality.typecheckCandidates.push('mypy .')
  }
  info.quality.lintCandidates = [...new Set(info.quality.lintCandidates)]
  info.quality.typecheckCandidates = [...new Set(info.quality.typecheckCandidates)]

  // ── CI workflows ───────────────────────────────────────────────────────────
  for (const e of readDirSafe('.github/workflows').filter((x) => x.isFile() && /\.(?:yml|yaml)$/i.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = `.github/workflows/${e.name}`
    info.ci.workflows.push(rel)
    const cmds = parseWorkflowRunCommands(safeRead(rel))
    for (const c of cmds) {
      if (!info.ci.commands.includes(c)) info.ci.commands.push(c)
      if (info.ci.commands.length >= 25) break
    }
  }

  // ── instruction files ──────────────────────────────────────────────────────
  for (const rel of ['AGENTS.md', 'rules/AGENTS.md', 'CLAUDE.md', '.cursorrules', '.github/copilot-instructions.md', 'CONTRIBUTING.md']) {
    if (existsSync(join(root, rel))) info.instructions.push(rel)
  }

  // ── optional .promptforge.json profile ─────────────────────────────────────
  const pfRaw = safeRead('.promptforge.json')
  if (pfRaw) {
    try {
      const parsed = JSON.parse(pfRaw)
      if (parsed && typeof parsed === 'object') info.profile = parsed
    } catch {}
  }

  // ── build scripts and targets ──────────────────────────────────────────────
  for (const f of readDirSafe('scripts').filter((e) => e.isFile() && /build|release|dist|package|compile|bundle|ship|installer/i.test(e.name)).slice(0, 30)) {
    info.build.candidateScripts.push('scripts/' + f.name)
  }
  if (existsSync(join(root, 'Makefile'))) {
    const mk = safeRead('Makefile')
    info.build.makeTargets = [...mk.matchAll(/^([A-Za-z0-9_.-]+):(?:\s|$)/gm)].map((m) => m[1]).filter((t) => /build|release|dist|package|install|test/i.test(t)).slice(0, 20)
  }

  // ── artifacts ──────────────────────────────────────────────────────────────
  const artifactDirs = ['dist', 'release', 'out', 'artifacts', 'build/libs', 'target/release', 'build/Release']
  for (const d of artifactDirs) {
    if (!existsSync(join(root, d))) continue
    info.build.artifactDirs.push(d)
    try {
      for (const f of readdirSync(join(root, d))) {
        const p = join(root, d, f)
        try {
          if (statSync(p).isFile() && (/\.(exe|msi|dmg|pkg|zip|tgz|tar\.gz|AppImage|deb|rpm|whl|jar|nupkg)$/i.test(f) || /sha256|checksum/i.test(f))) {
            info.build.artifacts.push({ path: d + '/' + f, bytes: statSync(p).size, mtime: statSync(p).mtime.toISOString() })
          }
        } catch {}
      }
    } catch {}
    if (info.build.artifacts.length >= 40) break
  }

  // ── tests ──────────────────────────────────────────────────────────────────
  const testEntries = readDirSafe('tests').filter((e) => e.isFile())
  info.tests.testFiles = testEntries.filter((e) => /test|spec/i.test(e.name)).length
  if (info.tests.script) info.tests.candidates.push(pm + ' test')
  if (existsSync(join(root, 'scripts/validate.mjs'))) info.tests.candidates.push('node scripts/validate.mjs')
  if (testEntries.some((e) => /\.(?:test|spec)\.(?:mjs|js|cjs)$/i.test(e.name))) info.tests.candidates.push('node --test')
  const hasPytestConfig = existsSync(join(root, 'pytest.ini')) || existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'requirements.txt'))
  const hasPyTests = testEntries.some((e) => /^(?:test_.*\.py|.*_test\.py)$/i.test(e.name))
  if (info.stack.includes('Python') && (hasPytestConfig || existsSync(join(root, 'tests')))) {
    info.tests.candidates.push('python -m pytest')
  } else if (hasPyTests && !hasPytestConfig) {
    info.tests.candidates.push('python -m unittest')
  }
  if (existsSync(join(root, 'Cargo.toml'))) info.tests.candidates.push('cargo test')
  if (existsSync(join(root, 'go.mod'))) info.tests.candidates.push('go test ./...')
  if (info.stack.includes('.NET')) info.tests.candidates.push('dotnet test')
  if (info.stack.includes('JVM')) info.tests.candidates.push('mvn test / ./gradlew test (по сборщику)')
  info.tests.candidates = [...new Set(info.tests.candidates)]

  // ── important files ────────────────────────────────────────────────────────
  const importantCandidates = [
    'plugin.json', 'LICENSE', 'README.md', 'CHANGELOG.md',
    'mcp_config.json', 'hooks.json', '.promptforge.json',
    'package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod',
    'pom.xml', 'build.gradle', 'CMakeLists.txt', 'Makefile', 'Dockerfile', 'compose.yaml', 'docker-compose.yml',
    'scripts/run-tests.mjs', 'scripts/build-installer.mjs', '.github/workflows',
  ]
  if (info.plugin) {
    for (const r of info.plugin.rules) importantCandidates.push(r)
    for (const s of info.plugin.skills) importantCandidates.push(s.path)
    for (const ref of readDirSafe('references').filter((e) => e.isFile() && /\.md$/i.test(e.name)).map((e) => 'references/' + e.name).sort()) {
      importantCandidates.push(ref)
    }
    for (const sc of info.plugin.scripts) {
      if (!/promptforge_gate/i.test(sc)) importantCandidates.push(sc)
    }
  } else {
    importantCandidates.push('rules/AGENTS.md', 'scripts/validate.mjs', 'scripts/lint-prompt.mjs', 'scripts/score-prompt.mjs')
  }
  for (const rel of importantCandidates) {
    if (existsSync(join(root, rel)) && !info.importantFiles.includes(rel)) info.importantFiles.push(rel)
  }

  return info
}

export function formatContextMarkdown(info) {
  const added = info.git.status.filter((l) => l.startsWith('??')).length
  const changed = info.git.status.length - added
  const L = []
  L.push('## Снимок проекта (read-only)')
  L.push('- Корень: `' + info.root + '`')
  if (info.stack.length) L.push('- Стек: ' + info.stack.join(', '))
  if (info.monorepo?.isMonorepo) {
    L.push('- Монорепа: `' + info.monorepo.tool + '` (' + info.monorepo.packages.join(', ') + ')')
  }
  if (info.git.isRepo) {
    L.push('- Git: ветка `' + (info.git.branch || '?') + '`, origin `' + (info.git.remote || 'не задан') + '`')
    if (info.git.tags?.length) L.push('- Последние теги: ' + info.git.tags.map((t) => '`' + t + '`').join(', '))
    L.push('- Рабочая копия: изменённых `' + changed + '`, неотслеживаемых `' + added + '`')
    if (info.git.status.length) {
      L.push(info.git.status.slice(0, 45).map((l) => '  - `' + l.replace(/`/g, '').trim() + '`').join('\n'))
      if (info.git.status.length > 45) L.push('  - … ещё ' + (info.git.status.length - 45) + ' записей')
    } else L.push('- Рабочая копия чистая')
    if (info.git.diffStat) L.push('- Итог git diff: `' + info.git.diffStat.trim() + '`')
    if (info.git.commits.length) {
      L.push('- Последние коммиты:')
      for (const [h, d, s] of info.git.commits) L.push('  - `' + h + '` ' + (d || '') + ' — ' + (s || ''))
    }
  }
  if (info.plugin) {
    L.push('- Плагин: `' + (info.plugin.name || '?') + '` v`' + (info.plugin.version || '?') + '` (skills: ' + info.plugin.skills.length + ', rules: ' + info.plugin.rules.length + ', templates: ' + info.plugin.templates.length + ', scripts: ' + info.plugin.scripts.length + ')')
  }
  if (info.package) L.push('- package.json: `' + (info.package.name || '?') + '` версия `' + (info.package.version || '?') + '`')
  if (Object.keys(info.build.scripts).length) L.push('- npm-скрипты сборки/релиза: ' + Object.entries(info.build.scripts).map(([k]) => '`' + info.tests.packageManager + ' run ' + k + '`').join(', '))
  if (info.build.candidateScripts.length) L.push('- Скрипты сборки: ' + info.build.candidateScripts.map((f) => '`' + f + '`').join(', '))
  if (info.build.makeTargets.length) L.push('- Makefile-цели: ' + info.build.makeTargets.map((t) => '`make ' + t + '`').join(', '))
  const versionLines = Object.entries(info.versions).map(([k, arr]) => '`' + k + '=' + arr.join('/') + '`').join(', ')
  if (versionLines) L.push('- Версии в файлах: ' + versionLines)
  if (info.build.artifactDirs.length) {
    L.push('- Каталоги артефактов: ' + info.build.artifactDirs.map((d) => '`' + d + '/`').join(', '))
    if (info.build.artifacts.length) L.push('- Артефакты: ' + info.build.artifacts.slice(0, 20).map((a) => '`' + a.path + '` (' + a.bytes + ' B)').join(', '))
  }
  if (info.tests.candidates.length) L.push('- Кандидаты команд тестов: ' + info.tests.candidates.map((c) => '`' + c + '`').join(', ') + ' (проверить по документации проекта)')
  else if (info.tests.testFiles) L.push('- Тестовые файлы в tests/: ' + info.tests.testFiles + ' (команда не определена — уточнить по README/скриптам)')
  if (info.quality?.lintCandidates?.length) L.push('- Кандидаты lint: ' + info.quality.lintCandidates.map((c) => '`' + c + '`').join(', '))
  if (info.quality?.typecheckCandidates?.length) L.push('- Кандидаты typecheck: ' + info.quality.typecheckCandidates.map((c) => '`' + c + '`').join(', '))
  if (info.ci?.workflows?.length) L.push('- CI workflows: ' + info.ci.workflows.map((w) => '`' + w + '`').join(', '))
  if (info.instructions?.length) L.push('- Инструкции проекта: ' + info.instructions.map((f) => '`' + f + '`').join(', '))
  if (info.profile) L.push('- Профиль `.promptforge.json`: найден')
  if (info.environment) {
    const env = info.environment
    L.push(`- Среда: \`${env.os}\` (\`${env.arch}\`, kernel \`${env.kernel}\`, shell \`${env.shell}\`, Node \`${env.node}\`)`)
    if (env.guardrails) {
      L.push(`- Платформенные инварианты (\`${env.guardrails.id}\`): ${env.guardrails.label}`)
    }
  }
  if (info.importantFiles.length) L.push('- Ключевые файлы: ' + info.importantFiles.map((f) => '`' + f + '`').join(', '))
  if (info.changelog.top) {
    L.push('')
    L.push('### Начало CHANGELOG.md')
    L.push('```markdown')
    L.push(info.changelog.top)
    L.push('```')
  }
  return L.join('\n')
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const rawArgs = process.argv.slice(2)
  const asJson = rawArgs.includes('--json')
  const rootArg = rawArgs.find((arg) => arg !== '--json' && !arg.startsWith('-'))
  const root = resolve(rootArg || process.cwd())
  const info = scanContext(root)
  if (!info.exists) {
    console.error('PromptForge context-scan: directory not found: ' + root)
    process.exit(2)
  }
  console.log(asJson ? JSON.stringify(info, null, 2) : formatContextMarkdown(info))
}
