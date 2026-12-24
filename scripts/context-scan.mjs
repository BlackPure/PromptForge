#!/usr/bin/env node
// Read-only, stack-agnostic project snapshot for PromptForge.
// Never writes, stages, builds or commits anything.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = resolve(process.argv[2] || process.cwd())
const asJson = process.argv.includes('--json')

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      cwd: root, encoding: 'utf8', windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
    }).trim()
  } catch { return '' }
}

function safeRead(rel) {
  try { return readFileSync(join(root, rel), 'utf8') } catch { return '' }
}

function sanitizeRemote(url) {
  return String(url || '').replace(/^(https?:\/\/)[^/@\s]+@/, '$1')
}

function readDirSafe(rel) {
  try { return readdirSync(join(root, rel), { withFileTypes: true }) } catch { return [] }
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
  git: { isRepo: existsSync(join(root, '.git')), branch: '', remote: '', commits: [], status: [], diffStat: '' },
  package: null,
  versions: {},
  changelog: { top: '' },
  build: { scripts: {}, candidateScripts: [], artifactDirs: [], artifacts: [], makeTargets: [] },
  tests: { script: '', candidates: [], testFiles: 0 },
  importantFiles: [],
}

if (!info.exists) {
  console.error('PromptForge context-scan: directory not found: ' + root)
  process.exit(2)
}

// ── stack detection ────────────────────────────────────────────────────────
if (existsSync(join(root, 'plugin.json'))) info.stack.push('Antigravity Plugin')
if (existsSync(join(root, 'package.json'))) info.stack.push('Node.js')
if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'requirements.txt'))) info.stack.push('Python')
if (existsSync(join(root, 'Cargo.toml'))) info.stack.push('Rust')
if (existsSync(join(root, 'go.mod'))) info.stack.push('Go')
if (readDirSafe('.').some((e) => e.isFile() && /\.(sln|csproj|fsproj)$/i.test(e.name))) info.stack.push('.NET')
if (existsSync(join(root, 'pom.xml')) || existsSync(join(root, 'build.gradle')) || existsSync(join(root, 'build.gradle.kts'))) info.stack.push('JVM')
if (existsSync(join(root, 'Makefile'))) info.stack.push('Make')
if (existsSync(join(root, 'Dockerfile')) || existsSync(join(root, 'docker-compose.yml')) || existsSync(join(root, 'compose.yaml'))) info.stack.push('Docker')

// ── git ────────────────────────────────────────────────────────────────────
if (info.git.isRepo) {
  info.git.branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
  info.git.remote = sanitizeRemote(run('git', ['remote', 'get-url', 'origin']))
  const log = run('git', ['log', '-5', '--format=%h%x09%ci%x09%s'])
  info.git.commits = log ? log.split('\n').map((l) => l.split('\t')) : []
  const st = run('git', ['status', '--short'])
  info.git.status = st ? st.split('\n') : []
  info.git.diffStat = run('git', ['diff', '--stat']) ? run('git', ['diff', '--stat']).split('\n').slice(-1)[0] : ''
}

// ── package.json (if any) ──────────────────────────────────────────────────
const pkgRaw = safeRead('package.json')
let pkg = null
if (pkgRaw) {
  try {
    pkg = JSON.parse(pkgRaw)
    info.package = {
      name: pkg.name, version: pkg.version, description: pkg.description,
      scripts: pkg.scripts || {}, engines: pkg.engines || {}, packageManager: pkg.packageManager || '',
    }
    info.tests.script = String(pkg.scripts?.test || '')
    for (const [k, v] of Object.entries(pkg.scripts || {})) {
      if (/build|release|dist|package|compile|bundle|ship|installer/i.test(k)) info.build.scripts[k] = String(v)
    }
  } catch { info.package = { error: 'package.json is not valid JSON' } }
}

const pm = existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock')) ? 'bun' : 'npm'
info.tests.packageManager = pm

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
    if (pj?.version) addVersion('plugin.json', pj.version)
  } catch {}
}

const py = safeRead('pyproject.toml')
if (py) {
  const m = py.match(/^\s*version\s*=\s*["']([^"']+)["']/m)
  if (m) addVersion('pyproject.toml', m[1])
}
const cargo = safeRead('Cargo.toml')
if (cargo) {
  const m = cargo.match(/^\s*version\s*=\s*["']([^"']+)["']/m)
  if (m) addVersion('Cargo.toml', m[1])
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
        if (statSync(p).isFile() && /\.(exe|msi|dmg|pkg|zip|tgz|tar\.gz|AppImage|deb|rpm|whl|jar|nupkg)$/i.test(f) || /sha256|checksum/i.test(f)) {
          info.build.artifacts.push({ path: d + '/' + f, bytes: statSync(p).size, mtime: statSync(p).mtime.toISOString() })
        }
      } catch {}
    }
  } catch {}
  if (info.build.artifacts.length >= 40) break
}

// ── tests ──────────────────────────────────────────────────────────────────
info.tests.testFiles = readDirSafe('tests').filter((e) => e.isFile() && /test|spec/i.test(e.name)).length
if (info.tests.script) info.tests.candidates.push(pm + ' test')
if (existsSync(join(root, 'pytest.ini')) || existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'requirements.txt')) || existsSync(join(root, 'tests'))) {
  if (info.stack.includes('Python')) info.tests.candidates.push('python -m pytest')
}
if (existsSync(join(root, 'Cargo.toml'))) info.tests.candidates.push('cargo test')
if (existsSync(join(root, 'go.mod'))) info.tests.candidates.push('go test ./...')
if (info.stack.includes('.NET')) info.tests.candidates.push('dotnet test')
if (info.stack.includes('JVM')) info.tests.candidates.push('mvn test / ./gradlew test (по сборщику)')
info.tests.candidates = [...new Set(info.tests.candidates)]

// ── important files ────────────────────────────────────────────────────────
for (const rel of ['plugin.json', 'LICENSE', 'README.md', 'CHANGELOG.md', 'package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'Makefile', 'Dockerfile', 'compose.yaml', 'docker-compose.yml', 'scripts/run-tests.mjs', 'scripts/build-installer.mjs', '.github/workflows']) {
  if (existsSync(join(root, rel))) info.importantFiles.push(rel)
}

if (asJson) {
  console.log(JSON.stringify(info, null, 2))
  process.exit(0)
}

const added = info.git.status.filter((l) => l.startsWith('??')).length
const changed = info.git.status.length - added
const L = []
L.push('## Снимок проекта (read-only)')
L.push('- Корень: `' + info.root + '`')
if (info.stack.length) L.push('- Стек: ' + info.stack.join(', '))
if (info.git.isRepo) {
  L.push('- Git: ветка `' + (info.git.branch || '?') + '`, origin `' + (info.git.remote || 'не задан') + '`')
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
if (info.package) L.push('- package.json: `' + (info.package.name || '?') + '` версия `' + (info.package.version || '?') + '`')
if (Object.keys(info.build.scripts).length) L.push('- npm-скрипты сборки/релиза: ' + Object.entries(info.build.scripts).map(([k]) => '`' + pm + ' run ' + k + '`').join(', '))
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
if (info.importantFiles.length) L.push('- Ключевые файлы: ' + info.importantFiles.map((f) => '`' + f + '`').join(', '))
if (info.changelog.top) {
  L.push('')
  L.push('### Начало CHANGELOG.md')
  L.push('```markdown')
  L.push(info.changelog.top)
  L.push('```')
}
console.log(L.join('\n'))
