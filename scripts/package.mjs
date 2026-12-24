#!/usr/bin/env node
// Deterministic, zero-dependency, cross-platform ZIP packager for PromptForge.
// Always writes POSIX forward-slash (/) entry names and dist/SHA256SUMS.txt.
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const outFlagIdx = args.indexOf('--out')
if (outFlagIdx !== -1 && !args[outFlagIdx + 1]) {
  console.error('package.mjs: missing directory argument after --out')
  process.exit(2)
}
const outDir = outFlagIdx !== -1 ? resolve(args[outFlagIdx + 1]) : join(root, 'dist')

const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'))
const pluginName = manifest.name
const version = manifest.version
if (!pluginName || !version) {
  console.error('package.mjs: plugin.json must define name and version')
  process.exit(1)
}

// IEEE 802.3 CRC-32 (uses built-in zlib.crc32 on Node >= 22.2, pure-JS fallback on Node 20)
let crcTable = null
function computeCrc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0
  }
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
      }
      crcTable[i] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function collectAllowlistFiles() {
  const templatesDir = join(root, 'templates')
  const templateFiles = readdirSync(templatesDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => `templates/${f}`)

  const files = [
    'plugin.json',
    'README.md',
    'LICENSE',
    'CHANGELOG.md',
    'rules/AGENTS.md',
    'skills/promptforge/SKILL.md',
    'references/prompt-forge.md',
    ...templateFiles,
    'scripts/validate.mjs',
    'scripts/context-scan.mjs',
    'scripts/lint-prompt.mjs',
  ].sort()

  for (const rel of files) {
    const abs = join(root, rel)
    if (!existsSync(abs)) {
      throw new Error(`Missing release asset: ${rel}`)
    }
  }
  return files
}

function buildDeterministicZip(entries) {
  // Fixed DOS timestamp: 2026-01-01 00:00:00
  const dosTime = 0x0000
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1
  const externalAttrs = (0o100644 << 16) >>> 0

  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const posixName = entry.name.replace(/\\/g, '/')
    const nameBuf = Buffer.from(posixName, 'utf8')
    const raw = entry.data
    const crc = computeCrc32(raw)
    const deflated = zlib.deflateRawSync(raw, { level: 9 })
    const useDeflate = deflated.length < raw.length
    const method = useDeflate ? 8 : 0
    const body = useDeflate ? deflated : raw

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4) // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 flag
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(body.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // extra field length

    localParts.push(localHeader, nameBuf, body)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(0x0314, 4) // version made by: Unix, 2.0
    centralHeader.writeUInt16LE(20, 6) // version needed to extract
    centralHeader.writeUInt16LE(0x0800, 8) // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(body.length, 20)
    centralHeader.writeUInt32LE(raw.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30) // extra length
    centralHeader.writeUInt16LE(0, 32) // comment length
    centralHeader.writeUInt16LE(0, 34) // disk number start
    centralHeader.writeUInt16LE(0, 36) // internal file attrs
    centralHeader.writeUInt32LE(externalAttrs, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + body.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

mkdirSync(outDir, { recursive: true })
for (const f of readdirSync(outDir)) {
  if (f.startsWith(`${pluginName}-`) && f.endsWith('.zip')) {
    rmSync(join(outDir, f), { force: true })
  }
}

const files = collectAllowlistFiles()
const entries = files.map((rel) => ({
  name: rel,
  data: readFileSync(join(root, rel)),
}))
const zipBuf = buildDeterministicZip(entries)
const zipName = `${pluginName}-${version}.zip`
const zipPath = join(outDir, zipName)
const sumsPath = join(outDir, 'SHA256SUMS.txt')

writeFileSync(zipPath, zipBuf)
const sha256 = createHash('sha256').update(zipBuf).digest('hex')
writeFileSync(sumsPath, `${sha256}  ${zipName}\n`, 'utf8')

console.log(`Packaged ${zipName} (${zipBuf.length} B, ${entries.length} files)`)
console.log(`SHA-256: ${sha256}`)
console.log(`Checksums: ${sumsPath}`)
