#!/usr/bin/env node
// Deterministic, zero-dependency cross-platform ZIP packager for PromptForge.
// Writes POSIX-delimited entries strictly from the product whitelist + SHA256SUMS.txt.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const TOP_LEVEL_FILES = [
  'plugin.json',
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'mcp_config.json',
  'hooks.json',
]

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function collectDir(root, relDir, filterFn, out) {
  const abs = join(root, relDir)
  if (!existsSync(abs)) return
  const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`
    if (entry.isDirectory()) {
      collectDir(root, rel, filterFn, out)
    } else if (entry.isFile() && filterFn(rel, entry.name)) {
      out.push(rel.replace(/\\/g, '/'))
    }
  }
}

export function getProductFiles(root) {
  const files = []
  for (const rel of TOP_LEVEL_FILES) {
    const abs = join(root, rel)
    if (existsSync(abs) && statSync(abs).isFile()) files.push(rel)
  }
  collectDir(root, 'rules', (_rel, name) => /\.md$/i.test(name), files)
  collectDir(root, 'skills/promptforge', () => true, files)
  collectDir(root, 'references', (_rel, name) => /\.(?:md|json)$/i.test(name), files)
  collectDir(root, 'templates', (_rel, name) => /\.md$/i.test(name), files)
  collectDir(
    root,
    'scripts',
    (_rel, name) => /\.mjs$/i.test(name) && !/^promptforge_gate.*\.mjs$/i.test(name),
    files,
  )
  return [...new Set(files)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function createDeterministicZip(entries) {
  // Fixed DOS timestamp: 1980-01-01 00:00:00 for byte-for-byte reproducibility.
  const dosTime = 0x0000
  const dosDate = 0x0021
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const { path: posixPath, data } of entries) {
    const nameBuf = Buffer.from(posixPath.replace(/\\/g, '/'), 'utf8')
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    const crc = crc32(rawBuf)
    const compBuf = deflateRawSync(rawBuf, { level: 9 })

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)   // local file header signature
    local.writeUInt16LE(20, 4)           // version needed to extract (2.0)
    local.writeUInt16LE(0x0800, 6)       // UTF-8 filename flag
    local.writeUInt16LE(8, 8)            // deflate
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compBuf.length, 18)
    local.writeUInt32LE(rawBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)           // extra length
    nameBuf.copy(local, 30)

    localParts.push(local, compBuf)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0) // central file header signature
    central.writeUInt16LE(0x0314, 4)     // version made by: Unix (3), 2.0
    central.writeUInt16LE(20, 6)         // version needed
    central.writeUInt16LE(0x0800, 8)     // UTF-8 filename flag
    central.writeUInt16LE(8, 10)         // deflate
    central.writeUInt16LE(dosTime, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compBuf.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)         // extra length
    central.writeUInt16LE(0, 32)         // comment length
    central.writeUInt16LE(0, 34)         // disk number
    central.writeUInt16LE(0, 36)         // internal file attributes
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38) // external attrs: -rw-r--r--
    central.writeUInt32LE(offset, 42)    // relative offset of local header
    nameBuf.copy(central, 46)

    centralParts.push(central)
    offset += local.length + compBuf.length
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

export function buildPackage(rootDir, outDir) {
  const root = resolve(rootDir)
  const dest = resolve(outDir || join(root, 'dist'))
  const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'))
  const version = String(manifest.version || '').trim()
  if (!version) throw new Error('plugin.json is missing version')

  const relFiles = getProductFiles(root)
  const entries = relFiles.map((rel) => ({
    path: rel,
    data: readFileSync(join(root, rel)),
  }))

  const zipName = `prompt-forge-${version}.zip`
  const zipBuf = createDeterministicZip(entries)
  const sha256 = createHash('sha256').update(zipBuf).digest('hex')

  mkdirSync(dest, { recursive: true })
  const zipPath = join(dest, zipName)
  const sumsPath = join(dest, 'SHA256SUMS.txt')
  writeFileSync(zipPath, zipBuf)
  writeFileSync(sumsPath, `${sha256}  ${zipName}\n`, 'utf8')

  return { zipName, zipPath, sumsPath, sha256, bytes: zipBuf.length, fileCount: relFiles.length, files: relFiles }
}

function parseArgs(argv) {
  let rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  let outDir = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--root' && argv[i + 1]) {
      rootDir = resolve(argv[++i])
    } else if (a === '--out' && argv[i + 1]) {
      outDir = resolve(argv[++i])
    }
  }
  return { rootDir, outDir }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const { rootDir, outDir } = parseArgs(process.argv.slice(2))
  const res = buildPackage(rootDir, outDir)
  console.log(`PromptForge package: ${res.zipName} (${res.fileCount} files, ${res.bytes} bytes)`)
  console.log(`SHA-256: ${res.sha256}`)
  console.log(`Written: ${res.zipPath}`)
  console.log(`Written: ${res.sumsPath}`)
}
