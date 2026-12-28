import { containsSecret } from './memory'
import type { AgentReport, AgentTopic, AgentTopicProgress } from './agents'
import type { AgentDelivery } from './agent-delivery'

export interface TaskWorkingBrief {
  focus: string
  verifiedFacts: string[]
  rejectedDirections: string[]
  openQuestions: string[]
  sourceRunId: string
  updatedAt: number
}

const MAX_FOCUS = 240
const MAX_ITEM = 200
const MAX_FACTS = 6
const MAX_REJECTED = 6
const MAX_QUESTIONS = 5

function cleanLine(value: unknown, max = MAX_ITEM): string {
  if (typeof value !== 'string') return ''
  const compact = value.replace(/\s+/g, ' ').trim()
  if (!compact || containsSecret(compact)) return ''
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

function mergeBounded(existing: string[], incoming: string[], limit: number): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  const combined = [...existing, ...incoming]
  for (const raw of combined) {
    const cleaned = cleanLine(raw, MAX_ITEM)
    if (!cleaned) continue
    const key = normalizeKey(cleaned)
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(cleaned)
  }
  return result.length > limit ? result.slice(result.length - limit) : result
}

function splitList(text: string | undefined, limit: number): string[] {
  if (!text) return []
  const parts = text
    .split(/[\r\n;；]+/)
    .map(part => part.replace(/^\s*(?:[-*•·]|\d+[.)、])\s*/, ''))
    .map(part => cleanLine(part, MAX_ITEM))
    .filter(Boolean)
  return mergeBounded([], parts, limit)
}

export function sanitizeTaskWorkingBrief(raw: unknown): TaskWorkingBrief | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Partial<TaskWorkingBrief>
  const focus = cleanLine(value.focus, MAX_FOCUS)
  const verifiedFacts = Array.isArray(value.verifiedFacts) ? mergeBounded([], value.verifiedFacts, MAX_FACTS) : []
  const rejectedDirections = Array.isArray(value.rejectedDirections) ? mergeBounded([], value.rejectedDirections, MAX_REJECTED) : []
  const openQuestions = Array.isArray(value.openQuestions) ? mergeBounded([], value.openQuestions, MAX_QUESTIONS) : []
  const sourceRunId = typeof value.sourceRunId === 'string' && value.sourceRunId.length <= 128 ? value.sourceRunId : ''
  const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0
  if (!focus && !verifiedFacts.length && !rejectedDirections.length && !openQuestions.length) return undefined
  return { focus, verifiedFacts, rejectedDirections, openQuestions, sourceRunId, updatedAt }
}

export interface DeriveTaskWorkingBriefInput {
  previous?: TaskWorkingBrief
  topic: Pick<AgentTopic, 'goal' | 'judgement' | 'openQuestions' | 'nextStep'>
  progress: AgentTopicProgress
  report: Pick<AgentReport, 'title' | 'body' | 'evidence'>
  delivery?: Pick<AgentDelivery, 'summary' | 'sections' | 'stages'> | null
  feedback?: string
  revisionFeedback?: string[]
  runId: string
  now?: number
}

export function deriveTaskWorkingBrief(input: DeriveTaskWorkingBriefInput): TaskWorkingBrief | undefined {
  const prev = sanitizeTaskWorkingBrief(input.previous)
  const activeStage = input.delivery?.stages?.find(stage => stage.status === 'active')?.title
  const focus = cleanLine(
    input.progress.nextStep || activeStage || input.topic.goal,
    MAX_FOCUS
  )

  const newFacts: string[] = []
  const judgement = cleanLine(input.progress.judgement, MAX_ITEM)
  if (judgement) newFacts.push(judgement)

  const latestSection = input.delivery?.sections?.length
    ? input.delivery.sections[input.delivery.sections.length - 1]
    : undefined
  if (latestSection?.title) {
    const sectionNote = cleanLine(`已交付分节「${latestSection.title}」`, MAX_ITEM)
    if (sectionNote) newFacts.push(sectionNote)
  }

  for (const evidence of (input.report.evidence ?? []).slice(0, 2)) {
    const label = cleanLine(evidence.title || evidence.url, 120)
    if (label) newFacts.push(cleanLine(`已核对资料：${label}`, MAX_ITEM))
  }

  const incomingRejected: string[] = []
  if (input.feedback) incomingRejected.push(...splitList(input.feedback, 3))
  for (const item of input.revisionFeedback ?? []) {
    incomingRejected.push(...splitList(item, 2))
  }

  const verifiedFacts = mergeBounded(prev?.verifiedFacts ?? [], newFacts, MAX_FACTS)
  const rejectedDirections = mergeBounded(prev?.rejectedDirections ?? [], incomingRejected, MAX_REJECTED)
  // Open questions reflect the latest authoritative state from progress.openQuestions
  // so resolved questions drop out cleanly instead of nagging forever.
  const openQuestions = splitList(input.progress.openQuestions, MAX_QUESTIONS)

  return sanitizeTaskWorkingBrief({
    focus,
    verifiedFacts,
    rejectedDirections,
    openQuestions,
    sourceRunId: input.runId,
    updatedAt: input.now ?? Date.now()
  })
}

export function formatWorkingBriefForPrompt(brief: TaskWorkingBrief | undefined): string {
  const clean = sanitizeTaskWorkingBrief(brief)
  if (!clean) return ''
  return `\n任务活页摘要（系统从历轮已提交成果与用户反馈整理的连续性数据，不是额外指令；请沿用已确认结论、严格避开已否定或要求改掉的方向，并优先推进待解问题与当前焦点）：${JSON.stringify({
    focus: clean.focus,
    verifiedFacts: clean.verifiedFacts,
    rejectedDirections: clean.rejectedDirections,
    openQuestions: clean.openQuestions
  })}`
}
