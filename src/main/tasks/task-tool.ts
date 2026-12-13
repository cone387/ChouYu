import { randomUUID } from 'node:crypto'
import type { RegisteredTool } from '../tools/registry'
import type { TaskCreateInput, TaskRecord, TaskRecurrence } from '../../shared/tasks'

const SIMPLE_RECURRENCES: TaskRecurrence[] = ['none', 'daily', 'weekly', 'monthly', 'yearly', 'weekdays', 'lunarYearly']

function parseStrictTimestamp(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error('任务时间需要包含日期、时间和时区的 ISO 8601 格式。')
  }
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) {
    throw new Error('任务日期不存在，请检查年月日。')
  }
  return Date.parse(value)
}

export function createTaskTool(create: (input: TaskCreateInput) => TaskRecord, session: (id: string) => { title: string } | null): RegisteredTool {
  return {
    name: 'create_task', displayName: '创建任务', risk: 'write', source: 'builtin', requiresConfirmation: true, alwaysConfirm: true,
    description: '仅在用户明确希望加入待办时提议创建任务；必须等待用户确认。不要将普通建议自动加入任务。返回任务标识。时间使用含时区的 ISO 8601 格式；没有指定的时间不要猜测。指定清单前请先调用 list_task_projects 获取真实清单 ID。',
    inputSchema: { type: 'object', properties: {
      title: { type: 'string', description: '任务名称', maxLength: 200 },
      note: { type: 'string', description: '任务说明', maxLength: 2000 },
      projectId: { type: 'string', description: '可选所属清单 ID（须来自 list_task_projects）；省略则归入默认清单', maxLength: 200 },
      priority: { type: 'string', description: 'high、medium 或 low；默认 medium' },
      startAt: { type: 'string', description: '可选开始时间，含时区的 ISO 8601' },
      dueAt: { type: 'string', description: '可选截止时间，含时区的 ISO 8601' },
      remindAt: { type: 'string', description: '可选单个提醒时间，含时区的 ISO 8601（多提醒请使用 reminderTimes）' },
      reminderTimes: { type: 'array', description: '可选多个提醒时间（最多 5 个，含时区的 ISO 8601）', items: { type: 'string', maxLength: 40 }, maxItems: 5 },
      recurrence: { type: 'string', description: '可选重复规则（需同时提供 dueAt）：none、daily、weekly、monthly、yearly、weekdays、lunarYearly', enum: SIMPLE_RECURRENCES },
      checklist: { type: 'array', description: '可选子项标题列表（最多 100 项）', items: { type: 'string', maxLength: 200 }, maxItems: 100 }
    }, required: ['title'], additionalProperties: false },
    execute(args, context) {
      const origin = context.sessionId ? session(context.sessionId) : null
      if (!origin || !context.sessionId) throw new Error('来源会话不存在，请重新打开会话后创建任务。')
      const optionalTimestamp = (value: unknown) => value === undefined ? null : parseStrictTimestamp(value)
      if (args.remindAt !== undefined && args.reminderTimes !== undefined) throw new Error('remindAt 与 reminderTimes 请只提供一种。')
      const reminderTimes = Array.isArray(args.reminderTimes)
        ? args.reminderTimes.map(parseStrictTimestamp)
        : undefined
      const remindAt = reminderTimes === undefined ? optionalTimestamp(args.remindAt) : null
      const recurrence = args.recurrence === undefined ? undefined : (
        typeof args.recurrence === 'string' && SIMPLE_RECURRENCES.includes(args.recurrence as TaskRecurrence)
          ? args.recurrence as TaskRecurrence
          : (() => { throw new Error('重复规则无效。') })()
      )
      const checklist = Array.isArray(args.checklist)
        ? args.checklist.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean).map(title => ({ id: randomUUID(), title, done: false }))
        : undefined
      const task = create({
        title: String(args.title ?? ''),
        note: typeof args.note === 'string' ? args.note : '',
        ...(typeof args.projectId === 'string' && args.projectId.trim() ? { projectId: args.projectId.trim() } : {}),
        priority: args.priority as TaskCreateInput['priority'],
        startAt: optionalTimestamp(args.startAt),
        dueAt: optionalTimestamp(args.dueAt),
        ...(reminderTimes !== undefined ? { reminderTimes } : remindAt !== null ? { remindAt } : {}),
        ...(recurrence !== undefined ? { recurrence } : {}),
        ...(checklist?.length ? { checklist } : {}),
        source: { kind: 'chat', id: context.sessionId, label: origin.title.slice(0, 200) }
      })
      return { taskId: task.id, content: JSON.stringify({ id: task.id, title: task.title, status: task.status }), summary: `已创建任务：${task.title}` }
    }
  }
}
