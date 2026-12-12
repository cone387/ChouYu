import { existsSync, readFileSync, statSync } from 'fs'
import { basename, dirname, isAbsolute, join, resolve } from 'path'

export interface JournalActivityContext {
  url?: string
  gitRepo?: string
  gitBranch?: string
}

const MAX_URL_LENGTH = 300
const MAX_GIT_FIELD_LENGTH = 120
const GIT_CACHE_TTL_MS = 10_000

const gitCache = new Map<string, { at: number; value: { gitRepo?: string; gitBranch?: string } }>()

/**
 * Keep only origin + pathname for http(s) URLs so query tokens, OAuth codes,
 * credentials, and hash fragments are never stored or synced.
 */
export function sanitizeJournalUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (!parsed.hostname) return undefined
  const pathname = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''
  return `${parsed.origin}${pathname}`.slice(0, MAX_URL_LENGTH)
}

/** Extract a plausible local path from an editor/terminal window title (best effort, never fabricated). */
export function extractPathHintFromTitle(title: string): string | undefined {
  if (!title) return undefined
  // Match Unix absolute paths (/Users/..., /home/..., /opt/...) or Windows drive paths (C:\...)
  const winMatch = /[A-Za-z]:\\[^\r\n"'<>|*?\t]+/.exec(title)
  if (winMatch) return winMatch[0].replace(/[)\]}:,;.\s]+$/, '')
  const unixMatch = /(?:^|[\s—–\-|([:])((?:\/(?:Users|home|Volumes|workspace|workspaces|srv|opt|var|tmp|mnt|private)[^\r\n"'<>|*?\t—–|)]*))/u.exec(title)
  if (unixMatch?.[1]) return unixMatch[1].replace(/[)\]}:,;.\s]+$/, '')
  return undefined
}

function readGitHead(gitDir: string): string | undefined {
  try {
    const raw = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    if (!raw) return undefined
    if (raw.startsWith('ref:')) {
      const ref = raw.slice(4).trim()
      return ref.replace(/^refs\/heads\//, '').slice(0, MAX_GIT_FIELD_LENGTH) || undefined
    }
    if (/^[0-9a-f]{7,40}$/i.test(raw)) return `detached@${raw.slice(0, 7)}`
  } catch {
    return undefined
  }
  return undefined
}

/** Walk up from a local path to find a Git repository root & branch without spawning subprocesses. */
export function resolveGitContextFromPath(candidatePath: string | undefined, now = Date.now()): { gitRepo?: string; gitBranch?: string } {
  if (!candidatePath || !isAbsolute(candidatePath)) return {}
  let current: string
  try {
    const resolved = resolve(candidatePath)
    if (!existsSync(resolved)) return {}
    current = statSync(resolved).isDirectory() ? resolved : dirname(resolved)
  } catch {
    return {}
  }
  const cached = gitCache.get(current)
  if (cached && now - cached.at < GIT_CACHE_TTL_MS) return cached.value

  let cursor = current
  let found: { gitRepo?: string; gitBranch?: string } = {}
  for (let depth = 0; depth < 16; depth++) {
    const dotGit = join(cursor, '.git')
    try {
      if (existsSync(dotGit)) {
        const stat = statSync(dotGit)
        let gitDir = dotGit
        if (stat.isFile()) {
          const pointer = readFileSync(dotGit, 'utf8').trim()
          const match = /^gitdir:\s*(.+)$/i.exec(pointer)
          if (match) gitDir = isAbsolute(match[1]) ? match[1] : resolve(cursor, match[1])
        }
        const gitBranch = readGitHead(gitDir)
        const gitRepo = basename(cursor).slice(0, MAX_GIT_FIELD_LENGTH) || undefined
        if (gitRepo || gitBranch) found = { ...(gitRepo ? { gitRepo } : {}), ...(gitBranch ? { gitBranch } : {}) }
        break
      }
    } catch {
      break
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }

  if (gitCache.size > 128) gitCache.clear()
  gitCache.set(current, { at: now, value: found })
  return found
}

export function extractJournalActivityContext(input: { url?: unknown; cwd?: unknown; title?: string }): JournalActivityContext {
  const url = sanitizeJournalUrl(input.url)
  const pathCandidate = typeof input.cwd === 'string' && input.cwd.trim()
    ? input.cwd.trim()
    : extractPathHintFromTitle(input.title || '')
  const git = resolveGitContextFromPath(pathCandidate)
  return {
    ...(url ? { url } : {}),
    ...(git.gitRepo ? { gitRepo: git.gitRepo } : {}),
    ...(git.gitBranch ? { gitBranch: git.gitBranch } : {})
  }
}

export function clearJournalContextCache(): void {
  gitCache.clear()
}
