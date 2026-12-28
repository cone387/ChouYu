import { afterEach, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createZipBuffer, extractSafeZip, extractTarGzAllowlist } from './archive'
import { SKILLHUB_RUNNER, runProcess } from './skillhub'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function detectHostPython(): { file: string; args: string[] } | null {
  const candidates = process.platform === 'win32'
    ? [{ file: 'python', args: [] }, { file: 'py', args: ['-3'] }]
    : [{ file: 'python3', args: [] }, { file: 'python', args: [] }]
  for (const candidate of candidates) {
    try {
      execFileSync(candidate.file, [...candidate.args, '-I', '-c', 'import sys; assert sys.version_info >= (3, 10)'], {
        stdio: 'ignore',
        timeout: 4000,
        windowsHide: true
      })
      return candidate
    } catch { /* Probe next launcher */ }
  }
  return null
}

function buildTarGz(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = []
  for (const [name, content] of Object.entries(files)) {
    const body = Buffer.from(content, 'utf8')
    const header = Buffer.alloc(512)
    header.write(name, 0, Math.min(name.length, 100), 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header[156] = 0x30 // regular file
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let checksum = 0
    for (const byte of header) checksum += byte
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    blocks.push(header)
    if (body.length > 0) {
      const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512)
      body.copy(padded)
      blocks.push(padded)
    }
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

it('validates ZIP archive limits and Windows path hazards in pure Node without writing any member', () => {
  const root = mkdtempSync(join(tmpdir(), 'chouyu-skill-archive-node-'))
  roots.push(root)

  const cases: Array<[string, Parameters<typeof createZipBuffer>[0], string]> = [
    ['traversal', [{ name: 'SKILL.md', data: 'example' }, { name: '../escaped.txt', data: 'bad' }], 'Unsafe'],
    ['link', [{ name: 'SKILL.md', data: 'example' }, { name: 'linked', data: 'target', externalAttr: 0o120777 << 16 }], 'links'],
    ['case', [{ name: 'SKILL.md', data: 'example' }, { name: 'skill.md', data: 'duplicate' }], 'Duplicate'],
    ['large', [{ name: 'SKILL.md', data: 'example' }, { name: 'large.txt', data: 'a'.repeat(11_000_000) }], '10 MB'],
    ['device', [{ name: 'SKILL.md', data: 'example' }, { name: 'CON.txt', data: 'device' }], 'Unsafe'],
    ['too-many', Array.from({ length: 201 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })), 'too many']
  ]

  for (const [kind, entries, expected] of cases) {
    const output = join(root, kind)
    const archive = createZipBuffer(entries)
    expect(() => extractSafeZip(archive, output)).toThrow(expected)
    expect(existsSync(join(output, 'SKILL.md'))).toBe(false)
    expect(existsSync(join(root, 'escaped.txt'))).toBe(false)
  }

  const validOutput = join(root, 'valid')
  const written = extractSafeZip(createZipBuffer([
    { name: 'SKILL.md', data: '# Skill\nHello' },
    { name: 'notes/ref.txt', data: 'reference' }
  ]), validOutput)
  expect(written).toEqual(['SKILL.md', 'notes/ref.txt'])
  expect(readFileSync(join(validOutput, 'SKILL.md'), 'utf8')).toBe('# Skill\nHello')
  expect(readFileSync(join(validOutput, 'notes/ref.txt'), 'utf8')).toBe('reference')
})

it('extracts allowlisted SkillHub kit files from tar.gz in pure Node without host Python', () => {
  const root = mkdtempSync(join(tmpdir(), 'chouyu-skill-tar-'))
  roots.push(root)
  const archive = buildTarGz({
    'cli/skills_store_cli.py': 'print("ok")',
    'cli/version.json': '{"version":"1.0"}',
    'cli/ignored.txt': 'should not be written'
  })
  const out = join(root, 'kit')
  extractTarGzAllowlist(archive, 'cli/', ['skills_store_cli.py', 'version.json'], out)
  expect(readFileSync(join(out, 'skills_store_cli.py'), 'utf8')).toBe('print("ok")')
  expect(readFileSync(join(out, 'version.json'), 'utf8')).toBe('{"version":"1.0"}')
  expect(existsSync(join(out, 'ignored.txt'))).toBe(false)
  expect(() => extractTarGzAllowlist(archive, 'cli/', ['missing.py'], join(root, 'missing'))).toThrow(/Missing/)
})

const hostPython = detectHostPython()
it.skipIf(!hostPython)('enforces archive limits inside SKILLHUB_RUNNER when Python 3.10+ is available', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chouyu-skill-archive-py-'))
  roots.push(root)
  const script = join(root, 'fixture.py')
  writeFileSync(script, 'import zipfile,sys\ndef fetch_remote_search_results(*args,**kwargs): return []\ndef main():\n with zipfile.ZipFile(sys.argv[1]) as archive: archive.extractall(sys.argv[2])\n')
  for (const [kind, entries, expected] of [
    ['traversal', [{ name: 'SKILL.md', data: 'example' }, { name: '../escaped.txt', data: 'bad' }], 'Unsafe'],
    ['link', [{ name: 'SKILL.md', data: 'example' }, { name: 'linked', data: 'target', externalAttr: 0o120777 << 16 }], 'links'],
    ['case', [{ name: 'SKILL.md', data: 'example' }, { name: 'skill.md', data: 'duplicate' }], 'Duplicate'],
    ['large', [{ name: 'SKILL.md', data: 'example' }, { name: 'large.txt', data: 'a'.repeat(11_000_000) }], '10 MB'],
    ['device', [{ name: 'SKILL.md', data: 'example' }, { name: 'CON.txt', data: 'device' }], 'Unsafe']
  ] as const) {
    const archive = join(root, `${kind}.zip`), output = join(root, kind)
    writeFileSync(archive, createZipBuffer([...entries]))
    await expect(runProcess(hostPython!.file, [...hostPython!.args, '-I', '-c', SKILLHUB_RUNNER, script, archive, output])).rejects.toThrow(expected)
    expect(existsSync(join(output, 'SKILL.md'))).toBe(false)
    expect(existsSync(join(root, 'escaped.txt'))).toBe(false)
  }
}, 20000)
