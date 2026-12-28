import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContactMaterialDirectories, createMaterialDirectoryTools } from './material-directories'
import { skillRuntimeTier } from '../../shared/skills'

function memStore() {
  let raw: string | null = null
  return { read: () => raw, write: (v: string) => { raw = v } }
}

describe('ContactMaterialDirectories read-only sandbox & tools', () => {
  it('scans safe text files, skips secrets/binaries/node_modules, blocks traversal, isolates contacts, and revokes cleanly', () => {
    const root = mkdtempSync(join(tmpdir(), 'chouyu-mat-dir-'))
    const outside = mkdtempSync(join(tmpdir(), 'chouyu-mat-outside-'))
    try {
      mkdirSync(join(root, 'docs'))
      mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
      writeFileSync(join(root, 'README.md'), '# Project Spec\nLine 2', 'utf8')
      writeFileSync(join(root, 'docs', 'notes.txt'), 'A'.repeat(13000), 'utf8')
      writeFileSync(join(root, '.env'), 'SECRET=123456', 'utf8')
      writeFileSync(join(root, 'key.pem'), 'PRIVATE KEY', 'utf8')
      writeFileSync(join(root, 'binary.txt'), Buffer.from([0x41, 0x00, 0x42]))
      writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1', 'utf8')
      writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE', 'utf8')

      const dirs = new ContactMaterialDirectories(memStore())
      const authorized = dirs.authorize('contact-a', root)
      expect(authorized.fileCount).toBe(2)

      const files = dirs.listFiles('contact-a', authorized.id)
      expect(files.map(f => f.relativePath)).toEqual(['docs/notes.txt', 'README.md'])

      // Chunked read with nextOffset and hash
      const firstChunk = dirs.readFile('contact-a', authorized.id, 'docs/notes.txt', 0)
      expect(firstChunk.text.length).toBe(12000)
      expect(firstChunk.nextOffset).toBe(12000)
      const secondChunk = dirs.readFile('contact-a', authorized.id, 'docs/notes.txt', firstChunk.nextOffset)
      expect(secondChunk.text.length).toBe(1000)
      expect(secondChunk.nextOffset).toBeUndefined()

      // Hash updates when content changes
      const readme1 = dirs.readFile('contact-a', authorized.id, 'README.md')
      writeFileSync(join(root, 'README.md'), '# Project Spec Updated', 'utf8')
      const readme2 = dirs.readFile('contact-a', authorized.id, 'README.md')
      expect(readme2.hash).not.toBe(readme1.hash)

      // Path traversal, secrets, binary, and cross-contact isolation blocked
      expect(() => dirs.readFile('contact-a', authorized.id, '../secret.txt')).toThrow(/越界/)
      expect(() => dirs.readFile('contact-a', authorized.id, '.env')).toThrow(/仅支持/)
      expect(() => dirs.readFile('contact-a', authorized.id, 'key.pem')).toThrow(/仅支持/)
      expect(() => dirs.readFile('contact-a', authorized.id, 'binary.txt')).toThrow(/二进制/)
      expect(() => dirs.listFiles('contact-b', authorized.id)).toThrow(/不属于/)

      // Tools work for owning contact and block other contacts
      const tools = createMaterialDirectoryTools({
        owner: sid => sid === 'sess-a' ? 'contact-a' : 'contact-b',
        directories: dirs
      })
      const listRes = tools[0].execute({}, { sessionId: 'sess-a', mainWindow: {} as never }) as { content: string }
      expect(JSON.parse(listRes.content).directories).toHaveLength(1)
      const readRes = tools[1].execute({ directoryId: authorized.id, relativePath: 'README.md' }, { sessionId: 'sess-a', mainWindow: {} as never }) as { content: string }
      expect(JSON.parse(readRes.content).text).toContain('Updated')

      // Revoke immediately cuts off access
      dirs.revoke('contact-a', authorized.id)
      expect(dirs.list('contact-a')).toEqual([])
      expect(() => dirs.readFile('contact-a', authorized.id, 'README.md')).toThrow(/撤回/)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('classifies zero-dependency instruction skills vs Docker script skills accurately', () => {
    expect(skillRuntimeTier({ compatibility: undefined })).toMatchObject({ tier: 'zero-dep', badge: '零依赖 · 即装即用' })
    expect(skillRuntimeTier({
      compatibility: { scripts: [], dependencyFiles: [], externalRequirements: [], unsupportedFiles: [], assets: [] }
    })).toMatchObject({ tier: 'zero-dep', badge: '零依赖 · 即装即用' })
    expect(skillRuntimeTier({
      compatibility: { scripts: [{ path: 'run.py', runtime: 'python' }], dependencyFiles: ['requirements.txt'], externalRequirements: [], unsupportedFiles: [], assets: [] }
    })).toMatchObject({ tier: 'script', badge: '含脚本 · 需 Docker 沙箱' })
  })
})
