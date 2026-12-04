import { useState, type ReactNode } from 'react'
import { repeatRuleFor } from '../../../../shared/taskScheduling'
import { isOverdue, type TaskRecord } from '../../../../shared/tasks'
import TaskUtilityDialog from './TaskUtilityDialog'

export function overdueSeries(tasks: TaskRecord[], now: number, focusedId?: string) {
  const groups = new Map<string, TaskRecord[]>()
  for (const task of tasks) {
    if (!task.recurrenceSeriesId || !isOverdue(task, now) || repeatRuleFor(task.recurrence, task.repeatRule)?.basis !== 'scheduled') continue
    const group = groups.get(task.recurrenceSeriesId)
    if (group) group.push(task)
    else groups.set(task.recurrenceSeriesId, [task])
  }
  // A navigation request for a specific occurrence must still reach its card.
  for (const [id, members] of groups) {
    if (members.length < 2 || members.some(task => task.id === focusedId)) groups.delete(id)
  }
  return groups
}

interface Props {
  tasks: TaskRecord[]
  focusedId?: string
  renderTask(task: TaskRecord): ReactNode
  onComplete(id: string): void
  onEdit(task: TaskRecord): void
  busy: boolean
  error: string
}

export default function OverdueTaskCards({ tasks, focusedId, renderTask, onComplete, onEdit, busy, error }: Props) {
  const groups = overdueSeries(tasks, Date.now(), focusedId)
  const groupedTasks = new Set<TaskRecord>()
  for (const group of groups.values()) for (const task of group) groupedTasks.add(task)
  const [selected, setSelected] = useState<string | null>(null)
  const members = selected ? groups.get(selected) : undefined
  if (selected && !members) setSelected(null)
  return <>{tasks.map(task => {
    const group = task.recurrenceSeriesId && groups.get(task.recurrenceSeriesId)
    if (!group || !groupedTasks.has(task)) return renderTask(task)
    if (group[0] !== task) return null
    return <li key={`series:${task.recurrenceSeriesId}`} className="tasks-series-card">
      <button type="button" aria-haspopup="dialog" onClick={() => setSelected(task.recurrenceSeriesId!)}><strong>{task.title}</strong><span>逾期 ×{group.length}</span></button>
      {members === group && <TaskUtilityDialog title={`${members[0].title} · 逾期明细`} onClose={() => setSelected(null)}>
        {error && <p className="tasks-error" role="alert">{error}</p>}
        <ul className="tasks-series-details">{[...members].sort((a, b) => b.dueAt! - a.dueAt!).map(task =>
          <li key={task.id}>
            <button type="button" className="tasks-complete" disabled={busy} aria-label={`完成 ${task.title} ${new Date(task.dueAt!).toLocaleDateString()}`} onClick={() => onComplete(task.id)} />
            <button type="button" className="tasks-title-button" onClick={() => { setSelected(null); onEdit(task) }}>{new Date(task.dueAt!).toLocaleString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {task.title}</button>
          </li>
        )}</ul>
      </TaskUtilityDialog>}
    </li>
  })}</>
}
