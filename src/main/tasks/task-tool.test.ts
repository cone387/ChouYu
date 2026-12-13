import { describe, expect, test, vi } from 'vitest'
import { createTaskTool } from './task-tool'
import { shouldConfirmTool } from '../../shared/tools'
import type { TaskRecord } from '../../shared/tasks'
import type { ToolExecutionContext } from '../tools/registry'

describe('confirmed task creation', () => {
  test('requires explicit confirmation in every permission mode', () => {
    const create = vi.fn()
    const tool = createTaskTool(create, () => ({ title: '来源' }))
    for (const mode of ['confirm', 'auto', 'full'] as const) expect(shouldConfirmTool(tool, mode)).toBe(true)
    expect(create).not.toHaveBeenCalled()
  })
  test('uses the requesting session rather than model-supplied source, returns a navigable result', async () => {
    const create = vi.fn(() => ({ id: 'task-result', title: '跟进', status: 'open' }) as TaskRecord)
    const tool = createTaskTool(create, id => id === 'actual-session' ? { title: '讨论' } : null)
    const context = { sessionId: 'actual-session' } as ToolExecutionContext
    const result = await tool.execute({ title: '跟进', source: { id: 'forged' }, dueAt: '2026-09-24T09:00:00+08:00' }, context)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: '跟进', dueAt: Date.parse('2026-09-24T09:00:00+08:00'), source: { kind: 'chat', id: 'actual-session', label: '讨论' } }))
    expect(result.taskId).toBe('task-result')
    expect(() => tool.execute({ title: '跟进' }, { sessionId: 'deleted' } as ToolExecutionContext)).toThrow('来源会话不存在')
    expect(() => tool.execute({ title: '跟进', dueAt: '2026-09-24' }, context)).toThrow('时区')
    expect(() => tool.execute({ title: '跟进', dueAt: '2026-02-31T09:00:00+08:00' }, context)).toThrow('日期不存在')
    expect(create).toHaveBeenCalledTimes(1)
  })
  test('supports projectId, reminderTimes, recurrence, and checklist items', async () => {
    const create = vi.fn(() => ({ id: 'task-rich', title: '周报', status: 'open' }) as TaskRecord)
    const tool = createTaskTool(create, () => ({ title: '工作会话' }))
    const context = { sessionId: 's1' } as ToolExecutionContext
    await tool.execute({
      title: '周报',
      projectId: 'proj-1',
      dueAt: '2026-10-10T18:00:00+08:00',
      reminderTimes: ['2026-10-10T17:00:00+08:00', '2026-10-10T17:55:00+08:00'],
      recurrence: 'weekly',
      checklist: ['整理进展', '汇总风险']
    }, context)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      title: '周报',
      projectId: 'proj-1',
      recurrence: 'weekly',
      reminderTimes: [Date.parse('2026-10-10T17:00:00+08:00'), Date.parse('2026-10-10T17:55:00+08:00')],
      checklist: [
        expect.objectContaining({ title: '整理进展', done: false }),
        expect.objectContaining({ title: '汇总风险', done: false })
      ]
    }))
  })
})
