import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { clearJournalContextCache, extractJournalActivityContext, extractPathHintFromTitle, resolveGitContextFromPath, sanitizeJournalUrl } from './context'

const dirs: string[] = []
afterEach(() => {
  clearJournalContextCache()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('journal activity context', () => {
  it('sanitizes http(s) URLs by stripping query params, hash fragments and credentials', () => {
    expect(sanitizeJournalUrl('https://user:secret@github.com/cone387/ChouYu/pull/42/?token=abc#diff-1')).toBe('https://github.com/cone387/ChouYu/pull/42')
    expect(sanitizeJournalUrl('http://localhost:5387/')).toBe('http://localhost:5387')
    expect(sanitizeJournalUrl('chrome://settings')).toBeUndefined()
    expect(sanitizeJournalUrl('file:///Users/cone/secret.txt')).toBeUndefined()
    expect(sanitizeJournalUrl('not a url')).toBeUndefined()
  })

  it('extracts plausible local paths from editor and terminal titles', () => {
    expect(extractPathHintFromTitle('Journal.tsx — /Users/cone/Code/ChouYu')).toBe('/Users/cone/Code/ChouYu')
    expect(extractPathHintFromTitle('PowerShell - C:\\Users\\cone\\ChouYu\\src')).toBe('C:\\Users\\cone\\ChouYu\\src')
    expect(extractPathHintFromTitle('Google Chrome - Daily News')).toBeUndefined()
  })

  it('resolves repo name and branch from .git directory and worktree gitdir file', () => {
    const root = mkdtempSync(join(tmpdir(), 'chouyu-git-ctx-'))
    dirs.push(root)
    const repo = join(root, 'demo-repo')
    const nested = join(repo, 'src', 'main')
    mkdirSync(join(repo, '.git'), { recursive: true })
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/journal-context\n')
    expect(resolveGitContextFromPath(nested)).toEqual({ gitRepo: 'demo-repo', gitBranch: 'feat/journal-context' })

    // Detached HEAD
    clearJournalContextCache()
    writeFileSync(join(repo, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n')
    expect(resolveGitContextFromPath(nested)).toEqual({ gitRepo: 'demo-repo', gitBranch: 'detached@0123456' })

    // Worktree .git file
    const wt = join(root, 'demo-worktree')
    const gitMeta = join(root, 'worktree-meta')
    mkdirSync(wt, { recursive: true })
    mkdirSync(gitMeta, { recursive: true })
    writeFileSync(join(gitMeta, 'HEAD'), 'ref: refs/heads/release/v1.4.11\n')
    writeFileSync(join(wt, '.git'), `gitdir: ${gitMeta}\n`)
    expect(extractJournalActivityContext({ url: 'https://docs.example.com/a/b?key=1', cwd: wt })).toEqual({
      url: 'https://docs.example.com/a/b',
      gitRepo: 'demo-worktree',
      gitBranch: 'release/v1.4.11'
    })
  })
})
