import { describe, expect, it } from 'vitest'
import { DEFAULT_AGENT_SETTINGS, type AgentOverview } from '../../../../shared/agents'
import { assistantTaskChoices, currentTaskChoices } from './contactTaskExecution'
import type { AssistantTaskEntry } from './useAssistantTasks'

const emptyOverview: AgentOverview = {
  settings: { ...DEFAULT_AGENT_SETTINGS, enabled: false },
  revision: 1,
  nextAt: 0,
  callsToday: 0,
  runs: [],
  memories: [],
  reports: [],
  topics: [],
  focusTopicId: null
}

describe('assistant routine live status in chat toolbar', () => {
  it('surfaces live running state for ChouYu routines and duties without faking running for idle items', () => {
    const entries: AssistantTaskEntry[] = [
      { id: 'duty:proactiveGreeting', title: '每日问好', status: '已启用', description: '首次活跃时检查', duty: 'proactiveGreeting' },
      {
        id: 'duty:proactiveReturn', title: '回来提示', status: '已启用', description: '离开后回来检查', duty: 'proactiveReturn',
        execution: { taskId: 'duty:proactiveReturn', executionId: 'e1', startedAt: 1, phase: 'checking' }
      },
      {
        id: 'routine:r1', title: '晨间总结', status: '已启用', description: '每天 8:30 汇报',
        routine: { id: 'r1', revision: 2, title: '晨间总结', instruction: '汇报', kind: 'contact-summary', enabled: true, cadence: 'daily', times: ['08:30'], nextAt: Date.now() + 60_000 }
      },
      {
        id: 'routine:r2', title: '已结束一次性', status: '本次安排已执行', description: '一次性',
        routine: { id: 'r2', revision: 1, title: '已结束一次性', instruction: '提醒', kind: 'reminder', enabled: true, cadence: 'once', date: '2026-12-01', times: ['09:00'], nextAt: 0, finishedAt: 100 }
      },
      { id: 'morning-summary', title: '联系人晨间总结', status: '未配置', description: '模板' }
    ]
    const choices = assistantTaskChoices(entries)
    expect(choices.map(c => ({ id: c.id, code: c.state.code, label: c.state.label, action: c.action }))).toEqual([
      { id: 'duty:proactiveReturn', code: 'running', label: '正在检查', action: undefined },
      { id: 'routine:r1', code: 'scheduled', label: '等待定时', action: 'pause' }
    ])
    const sorted = currentTaskChoices(emptyOverview, entries)
    expect(sorted[0].id).toBe('duty:proactiveReturn')
    expect(sorted[0].state.code).toBe('running')
  })
})
