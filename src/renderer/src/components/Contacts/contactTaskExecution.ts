import type { AgentOverview, AgentTopic } from '../../../../shared/agents'
import type { TaskState } from '../../../../shared/task-state'
import { taskState } from '../../../../shared/task-state'
import { endingState } from '../../../../shared/task-ending'
import type { AssistantTaskEntry } from './useAssistantTasks'

export type ToolbarTaskChoice =
  | ({ kind: 'topic'; id: string; title: string } & ReturnType<typeof contactTaskExecution>)
  | { kind: 'assistant'; id: string; title: string; state: TaskState; entry: AssistantTaskEntry; action?: 'pause' | 'continue' }

const PHASE_LABELS = { checking: '正在检查', generating: '正在整理', delivering: '正在投递', cancelling: '正在停止' } as const

/** The same single-task execution semantics serve detail and chat controls. */
export function contactTaskExecution(data: AgentOverview, topic: AgentTopic) {
  const cutoff = endingState(topic.ending).stopped
  const ended = ['completed', 'abandoned'].includes(topic.status) || Boolean(data.taskSchedule?.[topic.id]?.finishedAt)
  const available = !ended && topic.status !== 'paused'
  const run = available ? data.runs.find(run => run.topicId === topic.id && ['queued', 'running', 'waiting', 'interrupted'].includes(run.status)) : undefined
  const queued = data.queuedTopicIds?.includes(topic.id)
  const canPause = Boolean(available && (run || queued || data.settings.enabled && (data.focusTopicId === topic.id || data.taskSchedule?.[topic.id])))
  const state = taskState(data, topic)
  const latestRun = data.runs.find(run => run.topicId === topic.id)
  const action = cutoff ? undefined : ended ? undefined : run?.status === 'waiting' ? 'reply' : canPause ? 'pause' : 'continue'
  return { topic, state, run, latestRun, canPause, action }
}

export function assistantTaskChoices(entries: AssistantTaskEntry[]): Extract<ToolbarTaskChoice, { kind: 'assistant' }>[] {
  const result: Extract<ToolbarTaskChoice, { kind: 'assistant' }>[] = []
  for (const entry of entries) {
    if (!entry.routine && !entry.duty) continue
    if (entry.routine && (endingState(entry.routine.ending).stopped || entry.routine.finishedAt)) continue
    // Built-in duties surface in the compact chat toolbar only when actually executing.
    if (entry.duty && !entry.execution) continue
    const state: TaskState = entry.execution
      ? { code: 'running', label: PHASE_LABELS[entry.execution.phase], description: entry.description }
      : entry.routine && !entry.routine.enabled
        ? { code: 'paused', label: '已暂停', description: '定时安排已暂停，启用后按日程触发。' }
        : entry.routine?.lastError && entry.routine.retryAt
          ? { code: 'failed', label: '等待重试', description: entry.routine.lastError }
          : { code: 'scheduled', label: '等待定时', description: entry.description }
    const action = entry.routine && !entry.execution ? (entry.routine.enabled ? 'pause' : 'continue') : undefined
    result.push({ kind: 'assistant', id: entry.id, title: entry.title, state, entry, action })
  }
  return result
}

export function currentTaskChoices(data: AgentOverview, assistantEntries: AssistantTaskEntry[] = []): ToolbarTaskChoice[] {
  const priority = (code: string) => ['running', 'waiting', 'queued', 'interrupted'].indexOf(code)
  const topics: ToolbarTaskChoice[] = data.topics.filter(topic => !['completed', 'abandoned'].includes(topic.status)
    && (topic.status !== 'planned' || topic.calendar || topic.id === data.focusTopicId || data.queuedTopicIds?.includes(topic.id) || data.runs.some(run => run.topicId === topic.id)))
    .map(topic => ({ kind: 'topic' as const, id: topic.id, title: topic.title, ...contactTaskExecution(data, topic) }))
  const assistant = assistantTaskChoices(assistantEntries)
  return [...topics, ...assistant].sort((a, b) => (priority(a.state.code) < 0 ? 4 : priority(a.state.code)) - (priority(b.state.code) < 0 ? 4 : priority(b.state.code))
    || Number(b.kind === 'topic' && b.topic.id === data.focusTopicId) - Number(a.kind === 'topic' && a.topic.id === data.focusTopicId))
}

export function selectCurrentTask(choices: ToolbarTaskChoice[], selected: string) {
  return selected ? choices.find(item => item.id === selected) : choices[0]
}
