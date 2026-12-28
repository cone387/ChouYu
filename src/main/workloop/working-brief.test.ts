import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContactTaskStore } from '../task-center/contact-store'
import { WorkStrategyRuntime, type AgentModel } from './workflow'
import { DEFAULT_AGENT_SETTINGS } from '../../shared/agents'
import { deriveTaskWorkingBrief, formatWorkingBriefForPrompt, sanitizeTaskWorkingBrief } from '../../shared/task-working-brief'

describe('TaskWorkingBrief pure derivation', () => {
  it('accumulates verified facts, preserves rejected directions, replaces openQuestions, and filters secrets', () => {
    const baseTopic = { goal: '设计桌面端任务助手创意', judgement: '', openQuestions: '', nextStep: '' }
    const round1 = deriveTaskWorkingBrief({
      topic: baseTopic,
      progress: {
        status: 'researching',
        judgement: '已给出方向A与方向B的对比',
        openQuestions: '目标用户是个人还是小团队？; 是否需要离线优先？',
        nextStep: '细化离线优先架构方案',
        reason: '完成首轮调研'
      },
      report: {
        title: '首轮创意对比',
        body: '对比说明',
        evidence: [{ url: 'https://example.com/study', title: '离线桌面应用调研', text: 'body', capturedAt: 1, hash: 'h1' }]
      },
      delivery: {
        summary: '完成首轮',
        stages: [{ id: 's1', title: '创意探索', status: 'active' }],
        sections: [{ id: 'sec1', title: '方向对比', body: '正文', runId: 'r1' }]
      },
      feedback: '不要做云端订阅模式；sk-secret-123456789012345678901234567890',
      runId: 'r1',
      now: 1000
    })

    expect(round1).toBeDefined()
    expect(round1!.focus).toBe('细化离线优先架构方案')
    expect(round1!.verifiedFacts).toContain('已给出方向A与方向B的对比')
    expect(round1!.verifiedFacts).toContain('已交付分节「方向对比」')
    expect(round1!.verifiedFacts).toContain('已核对资料：离线桌面应用调研')
    expect(round1!.rejectedDirections).toEqual(['不要做云端订阅模式'])
    expect(round1!.openQuestions).toEqual(['目标用户是个人还是小团队？', '是否需要离线优先？'])

    // Round 2 resolves openQuestions and adds a new user revision rejection
    const round2 = deriveTaskWorkingBrief({
      previous: round1,
      topic: baseTopic,
      progress: {
        status: 'researching',
        judgement: '确认采用本地 SQLite 同步方案',
        openQuestions: '',
        nextStep: '补齐冲突合并策略',
        reason: '采纳反馈'
      },
      report: { title: '第二轮', body: '细化', evidence: [] },
      delivery: null,
      revisionFeedback: ['不要依赖外置数据库进程'],
      runId: 'r2',
      now: 2000
    })

    expect(round2!.focus).toBe('补齐冲突合并策略')
    expect(round2!.rejectedDirections).toEqual(['不要做云端订阅模式', '不要依赖外置数据库进程'])
    expect(round2!.openQuestions).toEqual([])
    expect(round2!.verifiedFacts).toContain('确认采用本地 SQLite 同步方案')
    expect(round2!.verifiedFacts.length).toBeLessThanOrEqual(6)

    expect(formatWorkingBriefForPrompt(undefined)).toBe('')
    const promptBlock = formatWorkingBriefForPrompt(round2)
    expect(promptBlock).toContain('任务活页摘要')
    expect(promptBlock).toContain('不要做云端订阅模式')
    expect(promptBlock).toContain('不要依赖外置数据库进程')
  })

  it('bounds lists cleanly across many rounds and rejects invalid sanitized inputs', () => {
    let brief = sanitizeTaskWorkingBrief(null)
    expect(brief).toBeUndefined()
    for (let i = 1; i <= 10; i++) {
      brief = deriveTaskWorkingBrief({
        previous: brief,
        topic: { goal: '长期追踪', judgement: '', openQuestions: '', nextStep: '' },
        progress: {
          status: 'researching',
          judgement: `第 ${i} 轮新确认的事实结论`,
          openQuestions: `第 ${i} 轮待确认项`,
          nextStep: `推进第 ${i + 1} 轮`,
          reason: '推进'
        },
        report: { title: `R${i}`, body: 'b', evidence: [] },
        feedback: `避开错误方向 ${i}`,
        runId: `run-${i}`,
        now: i * 1000
      })
    }
    expect(brief!.verifiedFacts).toHaveLength(6)
    expect(brief!.verifiedFacts[0]).toContain('第 5 轮')
    expect(brief!.verifiedFacts[5]).toContain('第 10 轮')
    expect(brief!.rejectedDirections).toHaveLength(6)
    expect(brief!.rejectedDirections[0]).toBe('避开错误方向 5')
    expect(brief!.openQuestions).toEqual(['第 10 轮待确认项'])
  })
})

describe('Multi-round contact autonomy with TaskWorkingBrief', () => {
  it('persists and injects workingBrief across 5 rounds of idea generation, serial writing, and revision feedback without repeating rejected directions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chouyu-working-brief-'))
    const store = new ContactTaskStore(join(dir, 'agent.db'))
    const runtime = new WorkStrategyRuntime(store, join(dir, 'checkpoints.db'))
    try {
      store.save('idea-agent', {
        ...DEFAULT_AGENT_SETTINGS,
        enabled: true,
        goal: '连续产出产品创意并吸收用户否定意见',
        dailyCalls: 50,
        intervalMinutes: 15,
        searchEnabled: false,
        paceWriting: false
      })
      const topicId = store.overview('idea-agent').focusTopicId!
      const seenPlanPrompts: string[] = []
      const seenWritePrompts: string[] = []

      const executeRound = async (round: number, opts?: { revision?: string; openQuestions?: string }) => {
        if (opts?.revision) {
          const topic = store.topics.get('idea-agent', topicId)
          const delivery = store.deliveries.get(topicId)!
          store.feedbackLedger.submit('idea-agent', {
            topicId,
            revision: topic.revision,
            version: delivery.version,
            action: 'revise',
            reason: opts.revision,
            requestId: `rev-${round}`
          })
        }
        const runId = store.overview('idea-agent').runs.find(r => r.status === 'queued')?.id ?? store.createRun('idea-agent', '', Date.now() + round * 1000, topicId)
        const model: AgentModel = async (prompt) => {
          if (prompt.startsWith('为联系人的同一个事项')) {
            seenPlanPrompts.push(prompt)
            const sectionId = opts?.revision ? `idea_${round - 1}` : undefined
            return JSON.stringify({
              action: 'write',
              reason: `第 ${round} 轮推进创意`,
              query: '',
              urls: [],
              checkAfterMinutes: 15,
              ...(sectionId ? { sectionId } : {}),
              ...(round === 1 ? { resourceBudget: { modelCalls: 40, reason: '5轮多阶段探索' } } : {})
            })
          }
          seenWritePrompts.push(prompt)
          const secId = opts?.revision ? `idea_${round - 1}` : `idea_${round}`
          return JSON.stringify({
            title: `第 ${round} 轮创意交付`,
            body: `完成第 ${round} 轮更新`,
            nextStep: `进入第 ${round + 1} 轮验证`,
            memories: [`创意要点 ${round}`],
            question: '',
            progress: {
              judgement: `第 ${round} 轮形成独立方向 ${round}`,
              openQuestions: opts?.openQuestions ?? '',
              nextStep: `进入第 ${round + 1} 轮验证`,
              reason: `第 ${round} 轮推进`,
              status: 'researching'
            },
            delivery: {
              completionCriteria: '输出多轮不重复的产品创意',
              summary: `已完成到第 ${round} 轮`,
              stages: [{ id: 'explore', title: '创意探索', status: 'active' }],
              section: {
                id: secId,
                title: `方向 ${round}`,
                body: `这是第 ${round} 轮具体方案正文，结合前序结论推进且避免已否定方向。`
              }
            }
          })
        }
        await runtime.execute(runId, '独立产品策展人', model, new AbortController().signal)
        expect(store.getRun(runId)?.status).toBe('completed')
      }

      // Round 1: no workingBrief yet
      await executeRound(1, { openQuestions: '需要核实本地存储占用' })
      expect(seenPlanPrompts[0]).not.toContain('任务活页摘要')
      let topic = store.topics.get('idea-agent', topicId)
      expect(topic.workingBrief?.focus).toBe('进入第 2 轮验证')
      expect(topic.workingBrief?.openQuestions).toEqual(['需要核实本地存储占用'])

      // Round 2: user rejects "纯网页插件形态" via revision feedback
      await executeRound(2, { revision: '不要纯网页插件形态，专注本地桌面端', openQuestions: '' })
      expect(seenPlanPrompts[1]).toContain('任务活页摘要')
      expect(seenPlanPrompts[1]).toContain('需要核实本地存储占用')
      topic = store.topics.get('idea-agent', topicId)
      expect(topic.workingBrief?.rejectedDirections).toContain('不要纯网页插件形态，专注本地桌面端')
      expect(topic.workingBrief?.openQuestions).toEqual([])

      // Rounds 3-5: rejected direction stays visible in BOTH planning and writing prompts
      await executeRound(3)
      await executeRound(4)
      await executeRound(5)

      for (const idx of [2, 3, 4]) {
        expect(seenPlanPrompts[idx]).toContain('不要纯网页插件形态，专注本地桌面端')
        expect(seenWritePrompts[idx]).toContain('不要纯网页插件形态，专注本地桌面端')
      }

      const finalTopic = store.topics.get('idea-agent', topicId)
      expect(finalTopic.workingBrief?.verifiedFacts.length).toBeGreaterThanOrEqual(4)
      expect(finalTopic.workingBrief?.verifiedFacts.length).toBeLessThanOrEqual(6)
      expect(finalTopic.workingBrief?.rejectedDirections).toContain('不要纯网页插件形态，专注本地桌面端')
    } finally {
      runtime.close()
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30000)
})
