import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { crc32, deflateRawSync, gunzipSync, inflateRawSync } from 'node:zlib'

const MAX_ZIP_ENTRIES = 200
const MAX_ZIP_BYTES = 10 * 1024 * 1024
const MAX_PATH_DEPTH = 16
const MAX_TAR_FILE_BYTES = 2 * 1024 * 1024
const MAX_TAR_TOTAL_BYTES = 20 * 1024 * 1024
const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i

const SIG_LOCAL_FILE = 0x04034b50
const SIG_CENTRAL_DIR = 0x02014b50
const SIG_EOCD = 0x06054b50

export interface SafeZipEntry {
  name: string
  data: Buffer
  directory: boolean
}

export interface ZipBuildEntry {
  name: string
  data: Buffer | string
  externalAttr?: number
}

function assertSafeEntryPath(rawName: string): string {
  if (!rawName || rawName.includes('\0')) throw new Error('Unsafe skill package path')
  const normalized = rawName.replaceAll('\\', '/')
  if (normalized.startsWith('/') || normalized.includes(':')) throw new Error('Unsafe skill package path')
  const trimmed = normalized.replace(/\/+$/, '')
  if (!trimmed) throw new Error('Unsafe skill package path')
  const parts = trimmed.split('/')
  if (parts.length > MAX_PATH_DEPTH) throw new Error('Unsafe skill package path')
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw new Error('Unsafe skill package path')
    if (part.replace(/[ .]+$/, '') !== part) throw new Error('Unsafe skill package path')
    const stem = part.split('.')[0]
    if (WINDOWS_RESERVED.test(stem)) throw new Error('Unsafe skill package path')
  }
  return normalized
}

function findEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 65557)
  for (let offset = buffer.length - 22; offset >= minOffset; offset--) {
    if (buffer.readUInt32LE(offset) === SIG_EOCD) {
      const commentLength = buffer.readUInt16LE(offset + 20)
      if (offset + 22 + commentLength === buffer.length) return offset
    }
  }
  throw new Error('Invalid ZIP archive: missing end of central directory')
}

/**
 * Validates and extracts a ZIP archive entirely in memory before writing any file.
 * Enforces member count, decompressed byte limit (including zip-bomb checks),
 * symlink rejection, path traversal checks, case-insensitive duplicates, and Windows device hazards.
 */
export function parseSafeZip(archive: Buffer, targetDir: string): SafeZipEntry[] {
  if (archive.length < 22) throw new Error('Invalid ZIP archive')
  const root = resolve(targetDir)
  const eocdOffset = findEocdOffset(archive)
  const entryCount = archive.readUInt16LE(eocdOffset + 10)
  const centralDirSize = archive.readUInt32LE(eocdOffset + 12)
  const centralDirOffset = archive.readUInt32LE(eocdOffset + 16)

  if (entryCount > MAX_ZIP_ENTRIES) throw new Error('Skill package has too many files')
  if (centralDirOffset + centralDirSize > eocdOffset) throw new Error('Invalid ZIP central directory bounds')

  const seenPaths = new Set<string>()
  const extracted: SafeZipEntry[] = []
  let totalBytes = 0
  let cursor = centralDirOffset

  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > centralDirOffset + centralDirSize || archive.readUInt32LE(cursor) !== SIG_CENTRAL_DIR) {
      throw new Error('Invalid ZIP central directory entry')
    }
    const flags = archive.readUInt16LE(cursor + 8)
    const method = archive.readUInt16LE(cursor + 10)
    const expectedCrc = archive.readUInt32LE(cursor + 16)
    const compressedSize = archive.readUInt32LE(cursor + 20)
    const uncompressedSize = archive.readUInt32LE(cursor + 24)
    const nameLen = archive.readUInt16LE(cursor + 28)
    const extraLen = archive.readUInt16LE(cursor + 30)
    const commentLen = archive.readUInt16LE(cursor + 32)
    const externalAttr = archive.readUInt32LE(cursor + 38)
    const localHeaderOffset = archive.readUInt32LE(cursor + 42)

    const rawName = archive.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor += 46 + nameLen + extraLen + commentLen

    if (flags & 0x0001) throw new Error('Encrypted skill packages are not supported')
    if (((externalAttr >>> 16) & 0o170000) === 0o120000) throw new Error('Skill links are not supported')

    const safeName = assertSafeEntryPath(rawName)
    const isDirectory = safeName.endsWith('/')
    const resolvedTarget = resolve(root, safeName)
    const rel = relative(root, resolvedTarget)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Skill path is outside target')

    const dedupeKey = resolvedTarget.toLowerCase()
    if (seenPaths.has(dedupeKey)) throw new Error('Duplicate skill package path')
    seenPaths.add(dedupeKey)

    if (totalBytes + uncompressedSize > MAX_ZIP_BYTES) throw new Error('Skill package exceeds 10 MB')

    if (isDirectory) {
      extracted.push({ name: safeName, data: Buffer.alloc(0), directory: true })
      continue
    }

    if (localHeaderOffset + 30 > archive.length || archive.readUInt32LE(localHeaderOffset) !== SIG_LOCAL_FILE) {
      throw new Error('Invalid ZIP local file header')
    }
    const localNameLen = archive.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = archive.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > archive.length) throw new Error('Truncated ZIP entry payload')

    const compressed = archive.subarray(dataStart, dataEnd)
    let data: Buffer
    if (method === 0) {
      data = Buffer.from(compressed)
    } else if (method === 8) {
      data = inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_BYTES - totalBytes })
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`)
    }

    if (data.length !== uncompressedSize || totalBytes + data.length > MAX_ZIP_BYTES) {
      throw new Error('Skill package exceeds 10 MB')
    }
    if (crc32(data) !== expectedCrc) throw new Error(`Corrupted ZIP entry: ${safeName}`)

    totalBytes += data.length
    extracted.push({ name: safeName, data, directory: false })
  }

  return extracted
}

export function extractSafeZip(archive: Buffer, targetDir: string): string[] {
  const entries = parseSafeZip(archive, targetDir)
  const root = resolve(targetDir)
  mkdirSync(root, { recursive: true })
  const written: string[] = []
  for (const entry of entries) {
    const dest = resolve(root, entry.name)
    if (entry.directory) {
      mkdirSync(dest, { recursive: true })
    } else {
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, entry.data)
      written.push(entry.name)
    }
  }
  return written
}

/** Creates a valid ZIP archive buffer in pure Node.js (used for tests and packaging helpers). */
export function createZipBuffer(entries: ZipBuildEntry[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const rawData = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data
    const compressed = deflateRawSync(rawData)
    const checksum = crc32(rawData)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(SIG_LOCAL_FILE, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    local.writeUInt16LE(8, 8) // Deflate
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(rawData.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    localParts.push(local, nameBytes, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(SIG_CENTRAL_DIR, 0)
    central.writeUInt16LE((3 << 8) | 20, 4) // Unix version made by
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(rawData.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE((entry.externalAttr ?? 0) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBytes)

    offset += local.length + nameBytes.length + compressed.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(SIG_EOCD, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralDir, eocd])
}

function readTarString(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length)
  const zero = slice.indexOf(0)
  return (zero >= 0 ? slice.subarray(0, zero) : slice).toString('utf8')
}

function readTarOctal(block: Buffer, start: number, length: number): number {
  const text = readTarString(block, start, length).trim()
  if (!text) return 0
  const parsed = Number.parseInt(text, 8)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('Invalid tar size header')
  return parsed
}

/**
 * Extracts an explicit allowlist of regular files from a gzipped tar archive in pure Node.js.
 * Does not require host `tar` or `python`.
 */
export function extractTarGzAllowlist(archive: Buffer, prefix: string, allowlist: string[], targetDir: string): void {
  const tar = gunzipSync(archive, { maxOutputLength: MAX_TAR_TOTAL_BYTES })
  const wanted = new Map(allowlist.map(name => [`${prefix}${name}`, name]))
  const found = new Map<string, Buffer>()
  let offset = 0

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const nameField = readTarString(header, 0, 100)
    const prefixField = readTarString(header, 345, 155)
    const fullName = (prefixField ? `${prefixField}/${nameField}` : nameField).replace(/^\.\//, '')
    const size = readTarOctal(header, 124, 12)
    const typeFlag = header[156]
    offset += 512

    if (offset + size > tar.length) throw new Error('Truncated tar archive entry')
    const targetName = wanted.get(fullName)
    if (targetName) {
      const isRegularFile = typeFlag === 0 || typeFlag === 0x30 /* '0' */
      if (!isRegularFile || size >= MAX_TAR_FILE_BYTES) {
        throw new Error(`Invalid SkillHub archive member: ${fullName}`)
      }
      found.set(targetName, Buffer.from(tar.subarray(offset, offset + size)))
    }
    offset += Math.ceil(size / 512) * 512
  }

  for (const name of allowlist) {
    if (!found.has(name)) throw new Error(`Missing SkillHub archive member: ${prefix}${name}`)
  }
  const root = resolve(targetDir)
  mkdirSync(root, { recursive: true })
  for (const [name, content] of found) {
    writeFileSync(join(root, name), content)
  }
}
