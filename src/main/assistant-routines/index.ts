import { interactionHref } from '../../shared/contact-interactions'
import { contactSkillInstruction } from '../skills'
import { BrowserWindow, ipcMain } from 'electron'
import { createHash } from 'node:crypto'
import { getCharacter, getConfig, saveConfig, getSession, getState, listCharacters, setState, commitApplicationState } from '../database'
import { assertTaskEnding } from '../../shared/task-ending'
import { DEFAULT_CHARACTER_ID, ASSISTANT_CHARACTER_ID, resolveCharacterConfig } from '../../shared/characters'
import { inspectContactWork, inspectContactDelivery, contactAgentsCall } from '../agents'
import { parseToolArguments } from '../../shared/tools'
import { deliverMessage } from '../messaging'
import { streamSystemModel as streamNativeChat } from '../harness/model-service'
import { getRegisteredTool, registerTool } from '../tools/registry'
import { AssistantRoutineService } from './service'
import { createAssistantTools } from './tools'
import { requestContactTask, prepareHandoffWork } from './gateway'
import { ContactTaskDraftStore } from './drafts'
import { contactTaskHref } from '../../shared/contact-links'
import { CompanionBriefing, type CompanionKind } from './companion'
import { summarizeCompanionWork, routineSummaryInstruction, routineSummaryInput, savedDeliveryEvidence } from './companion-summary'
import { taskState } from '../../shared/task-state'
import type { ContactOutputPreferenceRecord } from '../../shared/contact-output'
import { taskCenter } from '../task-center/service'
import { createAssistantDomain, type AssistantTaskCommands } from '../task-center/assistant-domain'
import { routineSourceEvent, RESULT_SOURCE_OUTBOX } from '../result-designer/source-events'
import { readJournalBriefingSnapshot } from '../journal'
import { readTasksBriefingSnapshot } from '../tasks'
import { collectThreeSourceContext } from './three-source-context'

async function assistantOutputPreferences() {
  const records = await contactAgentsCall(DEFAULT_CHARACTER_ID, 'outputPreferences') as ContactOutputPreferenceRecord[]
  return records.map(record => record.preference)
}

let service: AssistantTaskCommands | undefined
let engine: AssistantRoutineService | undefined
let disposeDomain: (() => void) | undefined
let timer: ReturnType<typeof setInterval> | undefined
let closing: Promise<void> | undefined
let requestController = new AbortController()
const requests = new Set<Promise<unknown>>()
function notifyAssistantExecution() {
  for (const window of BrowserWindow.getAllWindows()) {
    try { if (!window.isDestroyed()) window.webContents.send('assistant-routines:changed') } catch { /* Closing observers cannot fail work. */ }
  }
}
export async function readContactsForAssistant(signal?: AbortSignal, beforeRead?: () => void) {
  const contacts = listCharacters().filter(c => c.id !== DEFAULT_CHARACTER_ID && c.id !== ASSISTANT_CHARACTER_ID)
  const results = []
  for (const contact of contacts) {
    beforeRead?.()
    signal?.throwIfAborted()
    if (signal && (!getConfig().aiToolsEnabled || getState('tool:inspect_contacts:enabled') === 'false')) throw new Error('联系人检查权限已关闭。')
    try {
      const data = await inspectContactWork(contact.id)
      const priority = (id: string) => { const run = data.runs.find(r => r.topicId === id); return run?.status === 'waiting' ? 3 : run?.status === 'failed' ? 2 : run && ['running', 'queued', 'interrupted'].includes(run.status) ? 1 : 0 }
      const topics = [...data.topics].sort((a, b) => priority(b.id) - priority(a.id) || b.updatedAt - a.updatedAt).slice(0, 30)
      results.push({ id: contact.id, name: contact.name, omittedTopics: Math.max(0, data.topics.length - topics.length), topics: topics.map(t => ({ id: t.id, revision: t.revision, title: t.title, status: t.status, ...(data.settings ? { workState: taskState(data, t) } : {}), judgement: t.judgement.slice(0, 600), reason: (t.reason ?? '').slice(0, 600), nextStep: t.nextStep, updatedAt: t.updatedAt })),
        runs: topics.flatMap(topic => { const r = data.runs.find(run => run.topicId === topic.id); return r ? [{ topicId: r.topicId, status: r.status, question: r.question?.slice(0, 600), error: r.error?.slice(0, 600), summary: r.summary.slice(0, 600) }] : [] }),
        queuedTopicIds: data.queuedTopicIds, latestActivity: data.latestActivity,
        pendingInteractions: (data.pendingInteractions ?? []).map(item => ({ id: item.id, version: item.version, topicId: item.kind === 'action' ? item.request.subject.kind === 'contact' ? undefined : item.request.subject.topicId : item.topicId, kind: item.kind, question: item.kind === 'action' ? item.request.title : item.question, budgets: item.budgets, failure: item.failure,
          ...(item.kind === 'action' ? { description: item.request.body, status: item.status, result: item.result, choices: item.request.actions.map(action => ({ id: action.id, label: action.label })) } : {}), cardLink: interactionHref(contact.id, item.id) })),
        reports: data.reports.slice(0, 2).map(r => ({ title: r.title, createdAt: r.createdAt, nextStep: r.nextStep })) })
    } catch { results.push({ id: contact.id, name: contact.name, unavailable: true, error: '状态暂时无法读取，不能判断进展。' }) }
  }
  return { checkedAt: new Date().toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, contacts: results }
}

function createCompanion() { return new CompanionBriefing({
  changed: notifyAssistantExecution,
  read: () => getState('companion-work-check-v1'),
  write: value => setState('companion-work-check-v1', value),
  enabled: kind => kind === 'greeting' ? getConfig().proactiveGreeting : getConfig().proactiveReturn,
  allowed: () => getConfig().aiToolsEnabled && getState('tool:inspect_contacts:enabled') !== 'false',
  inspect: readContactsForAssistant,
  async summarize(facts, signal) {
    const config = getConfig(), character = getCharacter(DEFAULT_CHARACTER_ID)
    if (!character) throw new Error('ChouYu 联系人不存在。')
    const resolved = resolveCharacterConfig(character, config)
    if (!resolved.ok) throw new Error('ChouYu 模型尚未配置。')
    const verified = []
    for (const fact of facts) {
      signal.throwIfAborted()
      if (!getConfig().aiToolsEnabled || getState('tool:inspect_contacts:enabled') === 'false') throw new Error('检查权限已关闭。')
      try {
        const delivery = await inspectContactDelivery(fact.characterId, fact.topicId)
        verified.push({ ...fact, savedDelivery: savedDeliveryEvidence(delivery),
          evidenceBoundary: '仅核实保存记录，未读正文，未核对篇幅、质量或完成条件。' })
      } catch { verified.push({ ...fact, evidenceBoundary: '未核实正式成果，不能声称成果已交付。' }) }
    }
    signal.throwIfAborted()
    return summarizeCompanionWork(verified, { ...config, ...resolved.config }, character.soulMd, signal, contactSkillInstruction(DEFAULT_CHARACTER_ID), await assistantOutputPreferences())
  },
  delivered: receipt => Boolean(getState(`reminder-receipt:${receipt}`)),
  deliver: item => {
    deliverMessage({ kind: 'assistant', content: item.content, messageKind: item.kind, receiptIds: [item.receipt] })
  }
}) }
let companion = createCompanion()
export function appendCompanionBriefing(kind: CompanionKind, deliveryId: string) {
  return companion.send(kind, `companion:${deliveryId}`)
}
/** Links come from inspected IDs, never from model-generated identifiers. */
export function summaryTaskLinks(evidence: Awaited<ReturnType<typeof readContactsForAssistant>>, since?: number) {
  const escape = (text: string) => text.replace(/[\\[\]()*_`<>#]/g, '\\$&').replace(/[\r\n]+/g, ' ')
  const waiting: string[] = [], changed: string[] = []
  for (const contact of evidence.contacts) {
    if (!contact.topics) continue
    for (const item of contact.pendingInteractions ?? []) {
      if (!item.topicId || !contact.topics.some(topic => topic.id === item.topicId)) waiting.push(`[${escape(contact.name)} · ${escape(item.question || '待处理')}](${item.cardLink})`)
    }
    for (const topic of contact.topics) {
      const pending = contact.pendingInteractions?.filter(item => item.topicId === topic.id) ?? []
      if (pending.length) {
        for (const item of pending) waiting.push(`[${escape(contact.name)} · 待处理](${item.cardLink})`)
        continue
      }
      const run = contact.runs?.find(r => r.topicId === topic.id)
      const link = `[${escape(contact.name.slice(0, 60))} · ${escape(topic.title.slice(0, 80))}](${contactTaskHref(contact.id, topic.id)})`
      const closed = ['paused', 'completed', 'abandoned'].includes(topic.status)
      if (!closed && (topic.workState?.code === 'waiting' || !topic.workState && run?.status === 'waiting')) waiting.push(`- ${link}：${escape((run?.question || '需要你的回复').slice(0, 160))}`)
      else if (!closed && (topic.workState?.code === 'failed' || !topic.workState && run?.status === 'failed')) waiting.push(`- ${link}：推进受阻，可打开任务查看原因`)
      else if (!since || topic.updatedAt > since) changed.push(`- ${link}${topic.workState ? `：${escape(topic.workState.label)}` : ''}`)
    }
  }
  let result = '', omitted = 0
  for (const [heading, lines] of [['需要你处理', waiting], ['查看有更新的任务', changed]] as const) {
    if (!lines.length) continue
    result += `\n\n**${heading}**\n`
    for (const line of lines) { if (result.length + line.length < 4500) result += `${line}\n`; else omitted++ }
  }
  if (omitted) result += `\n另有 ${omitted} 项，请在联系人任务中查看。`
  return result
}
export function initializeAssistantRoutines() {
  if (service) return
  closing = undefined
  companion = createCompanion()
  requestController = new AbortController()
  const requestSignal = requestController.signal
  const trackRequest = <T>(run: () => Promise<T>): Promise<T> => {
    const request = Promise.resolve().then(() => { requestSignal.throwIfAborted(); return run() })
    requests.add(request)
    void request.then(() => requests.delete(request), () => requests.delete(request))
    return request
  }
  engine = new AssistantRoutineService({
    changed: notifyAssistantExecution,
    delivered: receipt => Boolean(getState(`reminder-receipt:${receipt}`)),
    commit: (value, history) => {
      const event = routineSourceEvent(value,history.id,history.value)
      const outbox = JSON.parse(getState(RESULT_SOURCE_OUTBOX) || '{}')
      if (event) outbox[history.id] = event
      commitApplicationState({ 'assistant-routines-v1': value, [`assistant-routine-history:${history.id}`]: history.value,
        [RESULT_SOURCE_OUTBOX]:JSON.stringify(outbox) })
      notifyAssistantExecution()
    },
    readHistory: id => getState(`assistant-routine-history:${id}`),
    writeHistory: (id, value) => setState(`assistant-routine-history:${id}`, value),
    read: () => getState('assistant-routines-v1'), write: value => {
      setState('assistant-routines-v1', value)
      for (const window of BrowserWindow.getAllWindows()) {
        try { if (!window.isDestroyed()) window.webContents.send('assistant-routines:changed') } catch { /* A closing window must not fail a saved routine. */ }
      }
    },
    async generate(item, signal) {
      const config = getConfig()
      if (!config.aiToolsEnabled) throw new Error('AI 工具已关闭；开启后可继续联系人总结。')
      if (getState('tool:inspect_contacts:enabled') === 'false') throw new Error('检查联系人状态工具已被关闭。')
      assertTaskEnding(item.ending)
      const evidence = await readContactsForAssistant(signal, () => assertTaskEnding(item.ending))
      if (signal.aborted) throw new Error('已取消。')
      const extraContext = await collectThreeSourceContext({
        readTodos: readTasksBriefingSnapshot,
        readJournal: readJournalBriefingSnapshot
      })
      const combinedEvidence = { ...evidence, ...extraContext }
      let output = ''
      let calls = 0
      await streamNativeChat([{ role: 'user', content: JSON.stringify(routineSummaryInput(item.instruction, item.nextAt, item.lastAt, combinedEvidence)) }],
        routineSummaryInstruction(config.soulMd, contactSkillInstruction(DEFAULT_CHARACTER_ID), await assistantOutputPreferences()),
        config, chunk => { output += chunk; if (output.length > 12000) throw new Error('总结过长。') }, signal, {
          definitions: [{ name: 'read_contact_delivery', displayName: '核实联系人正式成果', source: 'builtin', risk: 'read', requiresConfirmation: false,
            description: '核实某个联系人的正式保存版本、目录与累计字符数。不会读取正文，也不执行篇幅、质量或完成条件验收。使用工作证据中的真实 ID。仅查看，不修改。最多调用八次。',
            inputSchema: { type: 'object', properties: { characterId: { type: 'string' }, topicId: { type: 'string' } }, required: ['characterId', 'topicId'], additionalProperties: false } }],
          async execute(call) {
            assertTaskEnding(item.ending)
            if (signal.aborted) throw new Error('已取消。')
            if (getState('tool:inspect_contacts:enabled') === 'false') throw new Error('检查联系人状态工具已被关闭。')
            if (call.name !== 'read_contact_delivery' || ++calls > 8) return '工具不可用或已达到本次读取上限。请依据已有证据总结。'
            const args = parseToolArguments(call.arguments)
            const contact = evidence.contacts.find(c => c.id === args.characterId)
            if (!contact || !('topics' in contact) || !contact.topics?.some(t => t.id === args.topicId)) return '联系人或任务不在本次检查范围内。'
            try {
              const delivery = await inspectContactDelivery(contact.id, String(args.topicId))
              // A morning status check needs saved versions and completion criteria,
              // not presentation code or an arbitrary cut through a JSON document.
              return JSON.stringify(savedDeliveryEvidence(delivery))
            }
            catch { return '正式成果暂时无法读取，不能声称已核实交付。' }
          }
        }, { timeoutMs: 120000, maxOutputTokens: 2500, beforeRound: () => { assertTaskEnding(item.ending); return undefined } })
      if (!output.trim()) throw new Error('这次没有生成总结正文，未发送空白汇报。')
      if (signal.aborted || !getConfig().aiToolsEnabled || getState('tool:inspect_contacts:enabled') === 'false') throw new Error('工作检查已取消或权限已关闭，未发送。')
      return `${output}${summaryTaskLinks(evidence, item.lastAt)}`
    },
    deliver(receipt, content) {
      const messageId = `routine-${createHash('sha256').update(receipt).digest('hex')}`
      const { workspace } = deliverMessage({ kind: 'assistant', content, messageKind: 'notification', receiptIds: [receipt], messageId })
      const session = workspace.sessions.find(s => getSession(s.id)?.messages.some(m => m.id === messageId))
      return session ? { sessionId: session.id, messageId } : undefined
    }
  })
  const registration = taskCenter.register(createAssistantDomain(engine))
  service = registration.bind(DEFAULT_CHARACTER_ID)
  disposeDomain = registration.dispose
  ipcMain.handle('assistant-routines:list', () => service!.list())
  ipcMain.handle('assistant-routines:execution-snapshot', () => ({ observedAt: Date.now(), executions: [...(engine?.executionSnapshot().executions ?? []), ...companion.executionSnapshot().executions] }))
  ipcMain.handle('assistant-routines:history', (_event, id, before) => service!.history(id, before))
  ipcMain.handle('assistant-routines:save', (_event, input, id, revision) => service!.save(input, id, revision))
  ipcMain.handle('assistant-routines:remove', (_event, id, revision) => service!.remove(id, revision))
  const drafts = new ContactTaskDraftStore({
    read: () => getState('contact-task-drafts-v1'),
    write: value => setState('contact-task-drafts-v1', value),
    quarantine: value => setState(`contact-task-drafts-v1.quarantined:${Date.now()}`, value)
  })
  const modelForRequest = async (instruction: string, content: string) => {
    requestSignal.throwIfAborted()
    const character = getCharacter(DEFAULT_CHARACTER_ID)
    if (!character) throw new Error('ChouYu 联系人不存在。')
    const config = getConfig()
    const resolved = resolveCharacterConfig(character, config)
    if (!resolved.ok) throw new Error('请先配置 ChouYu 使用的模型。')
    let output = ''
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(120000)])
    await streamNativeChat([{ role: 'user', content }], instruction, { ...config, ...resolved.config }, chunk => {
      signal.throwIfAborted()
      output += chunk
      if (output.length > 16000) throw new Error('任务解析结果过长。')
    }, signal, undefined, { timeoutMs: 120000, maxOutputTokens: 1800 })
    signal.throwIfAborted()
    return output
  }
  ipcMain.handle('contact-task:request', (_event, target, message) => trackRequest(() => requestContactTask(target, message, {
    routineService: service!, drafts, agents: contactAgentsCall, config: getConfig, saveConfig: patch => { saveConfig(patch) }, defaultCharacterId: DEFAULT_CHARACTER_ID
  }, modelForRequest)))
  ipcMain.handle('agents:prepareHandoff', (_event, owner: string, request: import('../../shared/contact-handoffs').HandoffRequest) => trackRequest(async () => {
    const existing = await contactAgentsCall(owner, 'checkHandoff', [request])
    if (existing) return { kind: 'committed', handoff: existing }
    const key = `contact-handoff-draft:${owner}:${request.requestId}`
    const draft = new ContactTaskDraftStore({ read: () => getState(key), write: value => setState(key, value), quarantine: value => setState(`${key}:quarantined`, value) })
    const result = await prepareHandoffWork(request.recipientId, request.description, { routineService: service!, drafts: draft, agents: contactAgentsCall, config: getConfig, saveConfig: patch => { saveConfig(patch) }, defaultCharacterId: DEFAULT_CHARACTER_ID }, modelForRequest)
    if (result.kind === 'question') return result
    return contactAgentsCall(owner, 'stageHandoff', [request, result.work])
  }))
  ipcMain.handle('contact-task:drafts', () => drafts.list())
  for (const tool of createAssistantTools(
    service,
    id => id ? getSession(id)?.characterId : undefined,
    readContactsForAssistant,
    {
      listContacts: () => listCharacters().map(c => ({ id: c.id, name: c.name })),
      inspectContact: id => inspectContactWork(id),
      assignTask: (characterId, description) => contactAgentsCall(characterId, 'assignTopic', [description]) as Promise<import('../../shared/agents').AgentOverview>
    }
  )) if (!getRegisteredTool(tool.name)) registerTool(tool)
  const tick = () => {
    void service?.tick().catch(() => { /* Unreadable state is never replaced. */ })
    void companion.retryPending().catch(() => { /* Durable outbox retries after disk/worker recovery. */ })
  }
  timer = setInterval(tick, 15000); tick()
}
export function closeAssistantRoutines(): Promise<void> {
  if (closing) return closing
  clearInterval(timer)
  requestController.abort(new Error('联系人任务服务已关闭。'))
  const pending = [engine?.close(), companion.close(), ...requests]
  disposeDomain?.()
  service = undefined; engine = undefined; disposeDomain = undefined
  return closing = Promise.allSettled(pending).then(() => {})
}
