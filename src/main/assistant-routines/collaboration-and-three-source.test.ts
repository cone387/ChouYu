import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CHARACTER_ID } from '../../shared/characters'
import { DEFAULT_AGENT_SETTINGS, type AgentOverview } from '../../shared/agents'
import { collectThreeSourceContext } from './three-source-context'
import { createCollaborationPlanTool, prepareCollaborationPlan } from './collaboration-plan'

function makeOverview(id: string, topicId: string, opts: { share?: boolean; read?: boolean } = {}): AgentOverview {
  return {
    settings: { ...DEFAULT_AGENT_SETTINGS, goal: 'test', shareDeliveries: opts.share, readContactDeliveries: opts.read },
    revision: 1,
    nextAt: 0,
    callsToday: 0,
    runs: [],
    memories: [],
    reports: [],
    topics: [{
      id: topicId,
      characterId: id,
      title: '任务',
      goal: '目标',
      constraints: '',
      revision: 1,
      status: 'planned',
      judgement: '',
      openQuestions: '',
      nextStep: '',
      reason: '',
      createdAt: 1,
      updatedAt: 1
    }],
    focusTopicId: topicId
  }
}

describe('Three-source read-only briefing context', () => {
  it('combines todos and journal read-only snapshots and degrades gracefully when a source fails', async () => {
    const ok = await collectThreeSourceContext({
      readTodos: () => ({ available: true, openTotal: 4, todayDueCount: 2, overdueCount: 1, highlights: [{ title: '发版核对', priority: 'high', overdue: true, dueAt: 100 }] }),
      readJournal: async () => ({ available: true, windowHours: 24, activityCount: 12, activeMinutes: 185, topApps: [{ app: 'Code.exe', minutes: 120 }], recentSummaryPoints: ['推进联系人模块迭代'] })
    })
    expect(ok.todos.available).toBe(true)
    expect(ok.todos.overdueCount).toBe(1)
    expect(ok.journal.available).toBe(true)
    expect(ok.journal.activeMinutes).toBe(185)
    expect(ok.boundaryNote).toContain('禁止提议把日志内容一键转为待办或联系人任务')

    const degraded = await collectThreeSourceContext({
      readTodos: () => { throw new Error('db locked') },
      readJournal: async () => { throw new Error('worker offline') }
    })
    expect(degraded.todos).toEqual({ available: false, reason: 'db locked' })
    expect(degraded.journal).toEqual({ available: false, reason: 'worker offline' })
  })
})

describe('ChouYu multi-contact collaboration plan tool', () => {
  it('validates contacts, dependency ordering, and permission hints in preview', async () => {
    const contacts = [
      { id: 'writer', name: '作家' },
      { id: 'reviewer', name: '审稿人' }
    ]
    const plan = await prepareCollaborationPlan(
      '完成产品白皮书初稿并独立评审',
      [
        JSON.stringify({ contact: '作家', description: '先产出白皮书第一章初稿' }),
        '审稿人 | 等第一章产出后评审逻辑漏洞 | 1'
      ],
      {
        listContacts: () => contacts,
        inspectContact: async (id) => id === 'writer'
          ? makeOverview('writer', 't1', { share: false })
          : makeOverview('reviewer', 't2', { read: false })
      }
    )

    expect(plan.steps).toHaveLength(2)
    expect(plan.steps[1].dependsOnStep).toBe(1)
    expect(plan.steps[1].permissionHints).toHaveLength(2)
    expect(plan.preview).toContain('多联系人协同计划：完成产品白皮书初稿并独立评审')
    expect(plan.preview).toContain('作家 尚未开启「共享自己的任务成果」')
    expect(plan.preview).toContain('审稿人 尚未开启「读取其他联系人共享的成果」')

    // Rejects forward/self dependencies and duplicate single-contact plans
    await expect(prepareCollaborationPlan('bad', ['作家 | A | 2', '审稿人 | B'], {
      listContacts: () => contacts,
      inspectContact: async () => makeOverview('writer', 't1')
    })).rejects.toThrow(/依赖步骤号/)

    await expect(prepareCollaborationPlan('single', ['作家 | A', '作家 | B'], {
      listContacts: () => contacts,
      inspectContact: async () => makeOverview('writer', 't1')
    })).rejects.toThrow(/至少涉及 2 位不同的联系人/)
  })

  it('requires ChouYu confirmation and reports per-step durable receipts honestly on partial failure', async () => {
    const assignTask = vi.fn(async (characterId: string, description: string) => {
      if (characterId === 'writer') return makeOverview('writer', 'topic-writer-1')
      throw new Error(`额度不足：${description.slice(0, 10)}`)
    })
    const tool = createCollaborationPlanTool({
      owner: (sid) => sid === 'chouyu-session' ? DEFAULT_CHARACTER_ID : 'other',
      listContacts: () => [{ id: 'writer', name: '作家' }, { id: 'reviewer', name: '审稿人' }],
      inspectContact: async (id) => makeOverview(id, 't', { share: true, read: true }),
      assignTask
    })

    expect(tool.alwaysConfirm).toBe(true)
    expect(tool.requiresConfirmation).toBe(true)

    // Non-ChouYu session rejected
    await expect(tool.prepareAsync!({ goal: '合作', steps: ['作家 | 写稿', '审稿人 | 审稿 | 1'] }, { sessionId: 'other', mainWindow: {} as never }))
      .rejects.toThrow(/ChouYu/)

    const prepared = await tool.prepareAsync!({
      goal: '合作写作',
      steps: ['作家 | 写第一章', '审稿人 | 审第一章 | 1']
    }, { sessionId: 'chouyu-session', mainWindow: {} as never })

    expect(prepared.confirmationRequired).toBe(true)
    expect(assignTask).not.toHaveBeenCalled()

    const result = await prepared.execute()
    const payload = JSON.parse(result.content)
    expect(payload.atomic).toBe(false)
    expect(payload.succeeded).toBe(1)
    expect(payload.failed).toBe(1)
    expect(payload.receipts[0]).toMatchObject({ characterId: 'writer', ok: true, topicId: 'topic-writer-1' })
    expect(payload.receipts[1]).toMatchObject({ characterId: 'reviewer', ok: false })
    expect(assignTask.mock.calls[1][1]).toContain('topic-writer-1')
  })
})
