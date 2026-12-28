import { ASSISTANT_CHARACTER_ID, DEFAULT_CHARACTER_ID } from '../../shared/characters'
import { RESULT_DESIGNER_CHARACTER_ID } from '../../shared/result-design'
import { containsSecret } from '../../shared/memory'
import type { AgentOverview } from '../../shared/agents'
import type { RegisteredTool } from '../tools/registry'

export interface CollaborationStepInput {
  contact: string
  description: string
  dependsOnStep?: number
}

export interface ResolvedCollaborationStep {
  stepNumber: number
  characterId: string
  characterName: string
  description: string
  dependsOnStep?: number
  permissionHints: string[]
}

export interface CollaborationStepReceipt {
  stepNumber: number
  characterId: string
  characterName: string
  ok: boolean
  topicId?: string
  error?: string
}

export interface CollaborationPlanDeps {
  owner(sessionId?: string): string | undefined
  listContacts(): Array<{ id: string; name: string }>
  inspectContact(characterId: string): Promise<Pick<AgentOverview, 'settings'>>
  assignTask(characterId: string, description: string): Promise<AgentOverview>
}

const EXCLUDED_IDS = new Set([DEFAULT_CHARACTER_ID, ASSISTANT_CHARACTER_ID, RESULT_DESIGNER_CHARACTER_ID])

function parseRawStep(raw: string, index: number): CollaborationStepInput {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error(`第 ${index + 1} 步内容为空。`)
  if (trimmed.startsWith('{')) {
    let parsed: unknown
    try { parsed = JSON.parse(trimmed) } catch { throw new Error(`第 ${index + 1} 步 JSON 格式无效。`) }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`第 ${index + 1} 步格式无效。`)
    const obj = parsed as Record<string, unknown>
    const contact = typeof obj.contact === 'string' ? obj.contact.trim() : ''
    const description = typeof obj.description === 'string' ? obj.description.trim() : ''
    const dependsOnStep = obj.dependsOnStep === undefined || obj.dependsOnStep === null || obj.dependsOnStep === ''
      ? undefined
      : Number(obj.dependsOnStep)
    return { contact, description, ...(dependsOnStep !== undefined ? { dependsOnStep } : {}) }
  }
  const parts = trimmed.split('|').map(part => part.trim())
  if (parts.length < 2) {
    throw new Error(`第 ${index + 1} 步请使用「联系人 | 任务描述」或 JSON 对象格式。`)
  }
  const dependsOnStep = parts[2] ? Number(parts[2].replace(/[^\d]/g, '')) : undefined
  return {
    contact: parts[0],
    description: parts[1],
    ...(dependsOnStep !== undefined && !Number.isNaN(dependsOnStep) ? { dependsOnStep } : {})
  }
}

export async function prepareCollaborationPlan(
  goal: string,
  rawSteps: string[],
  deps: Pick<CollaborationPlanDeps, 'listContacts' | 'inspectContact'>
): Promise<{ goal: string; steps: ResolvedCollaborationStep[]; preview: string }> {
  const cleanGoal = goal.trim()
  if (!cleanGoal || cleanGoal.length > 500 || containsSecret(cleanGoal)) {
    throw new Error('请填写 1–500 字的协同总目标，不要包含密码或密钥。')
  }
  if (!Array.isArray(rawSteps) || rawSteps.length < 2 || rawSteps.length > 5) {
    throw new Error('多联系人协同计划需要 2–5 个分工步骤。')
  }

  const contacts = deps.listContacts().filter(c => !EXCLUDED_IDS.has(c.id))
  const resolveContact = (query: string, stepNumber: number) => {
    const q = query.trim()
    if (!q) throw new Error(`第 ${stepNumber} 步缺少联系人名称或 ID。`)
    const byId = contacts.find(c => c.id === q)
    if (byId) return byId
    const byName = contacts.filter(c => c.name.trim().toLowerCase() === q.toLowerCase())
    if (byName.length === 1) return byName[0]
    if (byName.length > 1) throw new Error(`第 ${stepNumber} 步联系人名称「${q}」存在重名，请指定唯一联系人 ID。`)
    throw new Error(`第 ${stepNumber} 步找不到联系人「${q}」。`)
  }

  const settingsCache = new Map<string, Pick<AgentOverview, 'settings'> | null>()
  const readSettings = async (characterId: string) => {
    if (settingsCache.has(characterId)) return settingsCache.get(characterId)!
    try {
      const overview = await deps.inspectContact(characterId)
      settingsCache.set(characterId, overview)
      return overview
    } catch {
      settingsCache.set(characterId, null)
      return null
    }
  }

  const steps: ResolvedCollaborationStep[] = []
  for (let i = 0; i < rawSteps.length; i++) {
    const stepNumber = i + 1
    const parsed = parseRawStep(rawSteps[i], i)
    if (!parsed.description || parsed.description.length > 1500 || containsSecret(parsed.description)) {
      throw new Error(`第 ${stepNumber} 步任务描述须为 1–1500 字且不含敏感密钥。`)
    }
    const target = resolveContact(parsed.contact, stepNumber)
    let dependsOnStep: number | undefined
    const permissionHints: string[] = []
    if (parsed.dependsOnStep !== undefined) {
      if (!Number.isInteger(parsed.dependsOnStep) || parsed.dependsOnStep < 1 || parsed.dependsOnStep >= stepNumber) {
        throw new Error(`第 ${stepNumber} 步的依赖步骤号（${parsed.dependsOnStep}）必须指向前置步骤（1–${stepNumber - 1}）。`)
      }
      dependsOnStep = parsed.dependsOnStep
      const upstream = steps[dependsOnStep - 1]
      if (upstream.characterId === target.id) {
        throw new Error(`第 ${stepNumber} 步不能跨联系人依赖同一联系人（${target.name}）自身。`)
      }
      const upstreamOverview = await readSettings(upstream.characterId)
      const downstreamOverview = await readSettings(target.id)
      if (upstreamOverview && upstreamOverview.settings.shareDeliveries !== true) {
        permissionHints.push(`${upstream.characterName} 尚未开启「共享自己的任务成果」`)
      }
      if (downstreamOverview && downstreamOverview.settings.readContactDeliveries !== true) {
        permissionHints.push(`${target.name} 尚未开启「读取其他联系人共享的成果」`)
      }
    }
    steps.push({
      stepNumber,
      characterId: target.id,
      characterName: target.name,
      description: parsed.description,
      ...(dependsOnStep !== undefined ? { dependsOnStep } : {}),
      permissionHints
    })
  }

  const distinctContacts = new Set(steps.map(s => s.characterId))
  if (distinctContacts.size < 2) {
    throw new Error('多联系人协同计划至少涉及 2 位不同的联系人。')
  }

  const lines = [
    `多联系人协同计划：${cleanGoal}`,
    ...steps.map(step => {
      const dep = step.dependsOnStep ? `（依赖第 ${step.dependsOnStep} 步：${steps[step.dependsOnStep - 1].characterName}）` : ''
      const hint = step.permissionHints.length ? ` [权限提示：${step.permissionHints.join('；')}]` : ''
      return `${step.stepNumber}. 【${step.characterName}】${step.description}${dep}${hint}`
    }),
    '确认后将逐个为上述联系人下发自然语言任务（不会擅自改动任何联系人的权限或额度；若某步失败，已创建的前置任务将如实保留并在回执中列明）。'
  ]

  return { goal: cleanGoal, steps, preview: lines.join('\n') }
}

export function createCollaborationPlanTool(deps: CollaborationPlanDeps): RegisteredTool {
  return {
    name: 'plan_contact_collaboration',
    displayName: '多联系人协同规划',
    description: 'ChouYu 将需要多位已有联系人分工接力的工作拆解成协同计划，生成确认卡供用户确认后再逐个下发任务。不会越权修改联系人权限、额度或代答问题。steps 为 2–5 条步骤，每条可使用 JSON 字符串 {"contact":"联系人名或ID","description":"任务描述","dependsOnStep":1} 或 "联系人 | 任务描述 | 依赖步骤号"。',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: '协同总目标（最多 500 字）', maxLength: 500 },
        steps: {
          type: 'array',
          description: '2–5 个分工步骤；JSON 字符串或「联系人 | 描述 | 依赖步骤号(可选)」',
          items: { type: 'string', maxLength: 1800 },
          maxItems: 5
        }
      },
      required: ['goal', 'steps'],
      additionalProperties: false
    },
    risk: 'write',
    requiresConfirmation: true,
    alwaysConfirm: true,
    source: 'builtin',
    async prepareAsync(arguments_, context) {
      if (deps.owner(context.sessionId) !== DEFAULT_CHARACTER_ID) {
        throw new Error('请在 ChouYu 的聊天中规划多联系人协同任务。')
      }
      const goal = String(arguments_.goal ?? '')
      const rawSteps = Array.isArray(arguments_.steps) ? arguments_.steps.map(String) : []
      const plan = await prepareCollaborationPlan(goal, rawSteps, deps)

      return {
        confirmationRequired: true,
        preview: plan.preview,
        execute: async () => {
          const receipts: CollaborationStepReceipt[] = []
          const createdTopicByStep = new Map<number, { topicId?: string; characterName: string }>()

          for (const step of plan.steps) {
            let finalDescription = step.description
            if (step.dependsOnStep) {
              const upstreamReceipt = createdTopicByStep.get(step.dependsOnStep)
              const upstreamName = upstreamReceipt?.characterName ?? plan.steps[step.dependsOnStep - 1].characterName
              const refNote = upstreamReceipt?.topicId
                ? `（协同衔接：请关注联系人「${upstreamName}」的任务 ${upstreamReceipt.topicId} 共享发布的正式成果，读取正文后再继续。）`
                : `（协同衔接：本步骤衔接联系人「${upstreamName}」的前序交付成果。）`
              finalDescription = `${step.description}\n${refNote}`.slice(0, 1950)
            }

            try {
              const overview = await deps.assignTask(step.characterId, finalDescription)
              const topicId = overview.focusTopicId ?? overview.topics[0]?.id
              createdTopicByStep.set(step.stepNumber, { topicId, characterName: step.characterName })
              receipts.push({
                stepNumber: step.stepNumber,
                characterId: step.characterId,
                characterName: step.characterName,
                ok: true,
                ...(topicId ? { topicId } : {})
              })
            } catch (error) {
              receipts.push({
                stepNumber: step.stepNumber,
                characterId: step.characterId,
                characterName: step.characterName,
                ok: false,
                error: error instanceof Error ? error.message : String(error)
              })
            }
          }

          const succeeded = receipts.filter(r => r.ok).length
          const failed = receipts.length - succeeded
          return {
            content: JSON.stringify({
              goal: plan.goal,
              atomic: false,
              succeeded,
              failed,
              receipts
            }),
            summary: failed === 0
              ? `已按确认计划为 ${succeeded} 位联系人分别下发协同任务`
              : `协同任务已下发 ${succeeded} 项，${failed} 项失败（请查看各步回执）`
          }
        }
      }
    },
    execute() {
      throw new Error('多联系人协同规划必须先经用户确认后执行。')
    }
  }
}
