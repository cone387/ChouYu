import { runContactInteractionsSmoke } from './contact-interactions-smoke'
import { runContactChatChangeSmoke } from './contact-chat-change-smoke'
import { runContactConversationSmoke } from './contact-conversation-smoke'
import { runContactTaskToolbarSmoke } from './contact-task-toolbar-smoke'
import { runContactPermissionsSmoke } from './contact-permissions-smoke'
import { runStationaryPointerSmoke } from './stationary-pointer-smoke'
import { app, dialog, type BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getConfig, saveConfig, listCharacters, getActiveSession, getSession, getSessions, getStorageStatus, selectChatSession, flushDatabase, createChatSession } from '../database'
import { DEFAULT_CHARACTER_ID, ASSISTANT_CHARACTER_ID } from '../../shared/characters'
import { restartAgentsForSmoke, agentContext } from '../agents'
import { waitForRenderer as rendererWait } from './storage-smoke'
import type { AgentOverview } from '../../shared/agents'
import { AGENT_OUTPUT_TOKENS } from '../agents/model-output'
function waitForRenderer(window: BrowserWindow, condition: string, timeout = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Agent UI wait stalled: ${condition}`)), timeout + 1000)
    rendererWait(window, condition, timeout).then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/** Real utility process, SQLite checkpoints, IPC and contact UI; no paid or external requests. */
export async function runAgentsSmoke(window: BrowserWindow) {
  console.log('CHOUYU_SMOKE_AGENTS_STAGE begin')
  const original = getConfig(), session = getActiveSession().id
  const run = (code: string): Promise<any> => new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Agent smoke renderer request stalled: ${code.slice(0, 180)}`)), 15000)
    window.webContents.executeJavaScript(code).then(resolve, error => reject(new Error(`${String(error)}; renderer: ${code.slice(0, 400)}`))).finally(() => clearTimeout(deadline))
  })
  let calls = 0, modelRequest: any
  let releaseFirstRun: (() => void) | undefined
  let revisionCalls = 0
  let researching = false, researchCalls = 0
  let revisingDelivery = false, revisedSectionId = ''
  let fixtureSession = ''
  let toolStep = 0, scenario = '', toolResponses: string[] = []
  let discussionReceived = ''
  const server = createServer((request, response) => {
    if (request.url === '/v1/models') { response.end(JSON.stringify({ data: [{ id: 'agent-smoke' }] })); return }
    let body = ''; request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const payload = JSON.parse(body)
      if (payload.messages.some((message: { content?: unknown }) => typeof message.content === 'string' && message.content.startsWith('任务结束核对'))) {
        const result = { mode: 'finite', satisfied: true, endsAt: null, reason: '验收资料已经否定本次待验证方向', nextStep: '', completionCriteria: '核对开发者需求与付费假设' }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(`data: ${JSON.stringify({ model: 'agent-smoke', usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (payload.messages.some((message: { content?: unknown }) => typeof message.content === 'string' && message.content.includes('判断用户最新一句是否在调整'))) {
        const context = JSON.parse(payload.messages.at(-1).content)
        const result = context.latest?.startsWith('验收搜索安全输入') ? { kind: 'credential' }
          : context.latest?.startsWith('验收组合设置') ? { kind: 'configuration', changes: [{ kind: 'profile', patch: { avatar: '🐟' } }, { kind: 'settings', patch: { readContactDeliveries: true } }] }
          : context.latest?.startsWith('验收卡片同意') ? { kind: 'interaction', interactionId: context.pendingInteractions[0].id, actionId: 'apply', evidence: '同意' }
          : context.latest?.startsWith('验收阅读偏好') ? { kind: 'output', scope: 'contact', patch: { kind: 'review', density: 'compact' } }
          : context.latest?.startsWith('验收这次阅读') ? { kind: 'output', scope: 'delivery', topicId: context.topics[0].id, patch: { kind: 'writing', density: 'comfortable' } }
          : context.latest?.startsWith('验收对话资料') ? { kind: 'profile', patch: { name: '对话新名字', model: 'agent-smoke-next', soulMd: '独立评审者' } }
          : context.latest?.startsWith('验收对话权限') ? { kind: 'settings', patch: { permissionLevel: 'sources', sources: ['https://example.com/'], searchEnabled: false, notifyProgress: false, shareDeliveries: true } }
          : context.latest?.startsWith('验收对话技能') ? { kind: 'skill', skillId: 'conversation-review', action: 'enable' }
          : context.latest?.startsWith('验收对话内置') ? { kind: 'profile', patch: { model: 'agent-smoke-built-in' } }
          : context.latest?.startsWith('验收联系人权限') ? { kind: 'action', topicId: context.topics[0].id, action: 'pause' }
          : context.latest?.startsWith('验收工作时间') ? { kind: 'settings', patch: { workStart: '20:00', workEnd: '23:00' } }
          : context.latest?.startsWith('验收解除上限') ? { kind: 'action', topicId: context.topics[0].id, action: 'edit', patch: { clearTokenLimit: true } }
          : context.latest?.startsWith('验收结束任务') ? { kind: 'action', topicId: context.topics[0].id, action: 'end' }
          : context.latest?.startsWith('验收删除任务') ? { kind: 'action', topicId: context.topics[0].id, action: 'delete' }
          : context.latest?.startsWith('验收聊天修改') ? { kind: 'action', topicId: context.topics[0].id, action: 'edit', patch: { constraints: '每条只汇报一个idea', separateEvaluations: true } } : { kind: 'none' }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (payload.messages.some((message: { content?: unknown }) => typeof message.content === 'string' && message.content.includes('统一解析用户对联系人任务的自然语言请求'))) {
        const context = JSON.parse(payload.messages.at(-1).content)
        const result = context.target?.kind === 'edit-work' ? { kind: 'work-edit', input: { goal: context.description, constraints: '' } } : { kind: 'work', description: context.description }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (payload.messages.some((message: { content?: unknown }) => typeof message.content === 'string' && message.content.startsWith('根据用户对待确认问题'))) {
        revisionCalls++
        const result = { title: '开发者机会研究 · 根据回复修订', body: '按回复聚焦开发者工具。需求存在，个人付费意愿未知。', nextStep: '核对反对证据', question: '', memories: ['需求存在的证据不等于付费意愿，下一轮应继续验证。'],
          progress: { judgement: '需求存在，个人付费意愿未知。', openQuestions: '谁愿意付费？', nextStep: '核对反对证据', reason: '采用用户回复，聚焦开发者工具。', status: 'needs_evidence' },
          delivery: { completionCriteria: '核对开发者需求和付费假设，给出证据与局限', summary: '已根据用户回复聚焦开发者工具。', stages: [{ id: 'research', title: '验证需求', status: 'active' }, { id: 'conclusion', title: '形成判断', status: 'pending' }], section: { id: 'findings', title: '开发者需求', body: '按用户回复只研究开发者工具。资料 [1] 尚不足以验证收益。' } } }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(`data: ${JSON.stringify({ model: 'agent-smoke', usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (payload.messages.some((message: { content?: unknown }) => typeof message.content === 'string' && message.content.startsWith('你是联系人，刚收到'))) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ title: '研究另一个独立方向', nextStep: '先核对团队检索场景', question: '团队通常检索什么内容？', plan: { completionCriteria: '核对团队需求并交付分析', stages: [{ id: 'research', title: '验证需求', status: 'pending' }] } }) } }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (payload.tools?.some((tool: { function?: { name?: string } }) => tool.function?.name === 'get_contact_topics')) {
        const continuingExisting = payload.messages.some((message: { role: string; content?: unknown }) => message.role === 'user' && typeof message.content === 'string' && message.content === '验收已有工作：继续')
        discussionReceived = payload.messages.findLast((message: { role: string; content?: string }) => message.role === 'user' && typeof message.content === 'string' && message.content.includes('【引用联系人工作记录】'))?.content || discussionReceived
        toolResponses = payload.messages.filter((m: { role: string }) => m.role === 'tool').map((m: { content: string }) => m.content)
        const data = toolResponses.flatMap(value => { try { const parsed = JSON.parse(value); return parsed.topics ? [parsed] : [] } catch { return [] } }).at(-1)
        let name = '', args: Record<string, unknown> = {}
        const requestStep = continuingExisting ? toolResponses.length : toolStep
        if (requestStep === 0) name = 'get_contact_topics'
        if (requestStep === 1) {
          const topic = data.topics.find((t: { id: string }) => t.id === data.focusTopicId)
          name = continuingExisting ? 'update_contact_topic' : scenario === 'assign' ? 'assign_contact_task' : scenario === 'answer' ? 'answer_contact_question' : 'update_contact_topic'
          args = scenario === 'assign' ? { description: '核对团队知识库的检索需求，只读验证，预算 500 元' } : { topicId: topic.id, revision: topic.revision, ...(scenario === 'answer' ? { runId: data.pending[0].id, answer: '开发者工具' } : { action: 'constraints', constraints: '仅验证开发者工具，预算 200 元', reason: '缩小研究范围' }) }
          if (continuingExisting) args = { topicId: topic.id, revision: topic.revision, action: 'continue', reason: '继续' }
        }
        const step = toolStep++
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const delta = name ? { tool_calls: [{ index: 0, id: `contact_${scenario}_${step}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } : { content: '已读取操作结果。' }
        response.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (researching) {
        researchCalls++
        const planning = payload.messages.some((message: { content: string }) => message.content.startsWith('为联系人'))
        if (body.includes('search-smoke-secret')) throw new Error('Search credential leaked into model input')
        const result = planning ? { action: 'search', query: '团队 免费 替代品', urls: [], reason: '核对团队免费替代品与定价', checkAfterMinutes: 180, ...(revisingDelivery ? { sectionId: revisedSectionId } : {}) } : {
          title: '自主搜索发现的证据', body: '原网页 [1] 有团队收费说明，尚待验证真实付费需求。', nextStep: '跟踪该定价页面变化', question: '', memories: [],
          progress: { judgement: '新来源区分免费个人版和收费团队版', reason: '新读取的网页 [1] 支持进一步核对团队场景', openQuestions: '谁实际愿意付费', nextStep: '跟踪该定价页面变化', status: 'needs_evidence' },
          delivery: { completionCriteria: '核对团队需求和证据局限', summary: revisingDelivery ? '按用户意见明确证据局限' : '已保存本轮分析正文', stages: [{ id: 'verify', title: '验证需求', status: 'active' }],
            section: { id: revisingDelivery ? revisedSectionId : 'team-findings', title: '团队需求与局限', body: revisingDelivery ? '已按修改意见补充局限：资料 [1] 的价格不能证明团队愿意付费。' : '原网页 [1] 有团队收费说明，尚待验证真实付费需求。' } }
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(`data: ${JSON.stringify({ model: 'agent-smoke', usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`); return
      }
      calls++; modelRequest = JSON.parse(body)
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const judgements = ['需求存在，个人付费意愿未知。', '个人用户不愿付费，转向核对团队需求。', '团队已有免费方案，暂时放弃该方向。']
      const nextStep = calls === 3 ? '' : calls === 2 ? '核对团队已有替代方案与替换意愿。' : '按你熟悉的行业继续核对需求证据。'
      const result = { title: `开发者机会研究 · 第 ${calls} 轮`, body: `资料 [1] 的本轮判断：${judgements[calls - 1]}\n以上为研究判断，不能视为已验证收益。`, nextStep, question: calls === 1 ? '你更熟悉哪个行业？' : '', memories: calls === 1 ? ['需求存在的证据不等于付费意愿，下一轮应继续验证。'] : [], progress: { judgement: judgements[calls - 1], openQuestions: calls === 3 ? '是否存在其他细分人群仍未知。' : '谁愿意付费、现有方案是否足够？', nextStep, reason: calls === 1 ? '资料 [1] 提供需求线索，尚未证明付费意愿。' : calls === 2 ? '新资料 [1] 否定了个人用户付费假设，缩小到团队。' : '资料 [1] 显示团队已有免费替代方案，因此停止投入。', status: calls === 3 ? 'abandoned' : 'needs_evidence' } }
      const finishResponse = () => response.end(`data: ${JSON.stringify({ model: 'agent-smoke', usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`)
      if (calls === 1) releaseFirstRun = finishResponse
      else finishResponse()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Agent smoke model unavailable')
  const id = JSON.stringify(DEFAULT_CHARACTER_ID)
  const get = () => run(`window.electronAPI.agents.get(${id})`) as Promise<AgentOverview>
  const startFeedback = async (name: string) => {
    scenario = name; toolStep = 0; toolResponses = []
    await run(`window.__contactFeedback = null; window.electronAPI.ai.startStream(${JSON.stringify({ requestId: `contact_${name}`, sessionId: fixtureSession, characterId: DEFAULT_CHARACTER_ID, systemPrompt: '测试联系人事项的确认操作', messages: [{ role: 'user', content: name === 'answer' ? '我熟悉开发者工具，回复这个问题继续。' : '把事项约束改为仅验证开发者工具，预算 200 元。' }] })}).then(result => { window.__contactFeedback = result }); void 0`)
    await waitForRenderer(window, 'window.__contactFeedback !== null', 15000)
    await run(`(async()=>{window.__contactFeedbackCard=(await window.electronAPI.agents.pendingInteractions(${id})).filter(c=>c.kind==='action'&&c.characterId===${id}).sort((a,b)=>b.createdAt-a.createdAt)[0]})()`)
    await waitForRenderer(window, "Boolean(document.querySelector('[data-contact-interaction=\"'+window.__contactFeedbackCard.id+'\"] .primary'))", 15000)
  }
  const finishFeedback = async () => {
    await waitForRenderer(window, 'window.__contactFeedback !== null', 15000)
    if (!(await run('window.__contactFeedback')).ok) throw new Error('Contact chat tools failed')
  }
  const waitStatus = async (status: string) => {
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) { const result = await get(); if (result.runs[0]?.status === status) return result; if (result.runs[0]?.status === 'failed') throw new Error(result.runs[0].error); await new Promise(r => setTimeout(r, 80)) }
    throw new Error(`Agent status did not become ${status}: ${JSON.stringify((await get()).runs)}`)
  }
  try {
    window.webContents.debugger.attach('1.3')
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    saveConfig({ provider: 'openai', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'agent-smoke-secret', model: 'agent-smoke', memoryEnabled: false, aiToolsEnabled: true, toolPermissionMode: 'full' })
    window.webContents.send('config:changed', getConfig())
    if (process.env.CHOUYU_SMOKE_CONTACT_CONVERSATION_ONLY === '1') {
      await runContactConversationSmoke(window)
      console.log('CHOUYU_SMOKE_AGENTS_PASSED conversationOnly=true')
      return
    }
    if (process.env.CHOUYU_SMOKE_PERMISSIONS_ONLY === '1') {
      await runContactPermissionsSmoke(window)
      console.log('CHOUYU_SMOKE_AGENTS_PASSED permissionsOnly=true')
      return
    }
    if (process.env.CHOUYU_SMOKE_TASK_TOOLBAR_ONLY === '1') {
      await runContactTaskToolbarSmoke(window)
      console.log('CHOUYU_SMOKE_AGENTS_PASSED taskToolbarOnly=true')
      return
    }
    if (process.env.CHOUYU_SMOKE_CHAT_CHANGE_ONLY === '1') {
      await runContactChatChangeSmoke(window)
      console.log('CHOUYU_SMOKE_AGENTS_PASSED chatChangeOnly=true')
      return
    }
    await run("document.querySelector('[aria-label=\"关闭面板\"]')?.click()")
    await waitForRenderer(window, "!document.querySelector('.chat-panel') || getComputedStyle(document.querySelector('.chat-panel')).display === 'none'")
    console.log('CHOUYU_SMOKE_AGENTS_STAGE closed-panel')
    await runStationaryPointerSmoke(window)
    await run('window.electronAPI.db.getSessionWorkspace()')
    fixtureSession = createChatSession('联系人 Agent 验收').activeSession.id
    window.webContents.send('sessions:changed', false)
    await run("window.electronAPI.db.setState('workspace-active-page', 'chat')")
    window.webContents.send('open-chat-panel')
    await waitForRenderer(window, "Boolean(document.querySelector('.chat-panel[data-ready=true]'))")
    await waitForRenderer(window, "document.querySelector('.conversation-item-main[aria-selected=true] .conversation-item-character')?.textContent === '联系人 Agent 验收'")
    console.log('CHOUYU_SMOKE_AGENTS_STAGE opened-panel')
    await run("document.querySelector('[aria-label=\"窗口模式\"]')?.click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-workspace-mode-option=\"workspace\"]'))")
    await run("document.querySelector('[data-workspace-mode-option=\"workspace\"]')?.click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-workspace-nav=\"contacts\"]'))")
    console.log('CHOUYU_SMOKE_AGENTS_STAGE workspace-ready')
    await run("document.querySelector('[data-workspace-nav=\"contacts\"]').click()")
    await waitForRenderer(window, `Boolean(document.querySelector('[data-contacts-card-detail="${DEFAULT_CHARACTER_ID}"]'))`)
    await run(`document.querySelector('[data-contacts-card-detail="${DEFAULT_CHARACTER_ID}"]').click()`)
    await waitForRenderer(window, "Boolean(document.querySelector('[data-agent-sources]'))", 20000)
    console.log('CHOUYU_SMOKE_AGENTS_STAGE editor-ready')
    const fill = async (selector: string, value: string) => {
      await waitForRenderer(window, `Boolean(document.querySelector(${JSON.stringify(selector)}))`)
      return run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', {bubbles:true})); })()`)
    }
    const settingsIdle = () => waitForRenderer(window, "document.querySelector('.work-settings-flat')?.getAttribute('aria-busy') === 'false'")
    const applyField = async (selector: string) => {
      await run(`document.querySelector(${JSON.stringify(selector)}).closest('form').requestSubmit()`)
      await settingsIdle()
    }
    if (!await run("document.querySelector('[data-work-permission=public]').getAttribute('aria-pressed') === 'true' && !document.querySelector('[data-agent-goal]')")) throw new Error('Task settings still require task input')
    await run("document.querySelector('[data-agent-tab=settings]').click()")
    await run("document.querySelector('[data-work-mode=auto]').click()")
    await waitForRenderer(window, "document.querySelector('[data-work-mode=auto]').checked === true")
    await run("document.querySelector('[data-work-cadence=interval]').click()")
    await waitForRenderer(window, "!document.querySelector('[data-agent-interval]').disabled")
    await fill('[data-agent-interval]', '60'); await applyField('[data-agent-interval]')
    await run("document.querySelector('[data-work-mode=manual]').click()"); await settingsIdle()
    if ((await get()).topics.length) throw new Error('Saving preferences created a task')
    await fill('[data-agent-sources]', 'https://chouyu-agent-smoke.invalid/research'); await applyField('[data-agent-sources]')
    const fixtureSettings = (await get()).settings
    await waitForRenderer(window, "document.querySelector('[data-work-mode=manual]').checked && !document.querySelector('[data-work-mode=auto]').disabled")
    await run("document.querySelector('[data-work-mode=auto]').click()")
    await settingsIdle()
    await waitForRenderer(window, "document.querySelector('[data-work-mode=auto]').checked")
    if (!(await get()).settings.enabled || await run("Boolean(document.querySelector('[aria-label=\"自动推进截止日期\"]'))")) throw new Error('Obsolete deadline still affects mode settings')
    await run("document.querySelector('[data-work-mode=manual]').click()"); await settingsIdle()
    await run("document.querySelector('[data-agent-sources]').focus()")
    if (!await run("(() => { const s=getComputedStyle(document.querySelector('[data-agent-sources]')); return s.outlineStyle==='none' && s.boxShadow==='none' })()")) throw new Error('Working settings inputs have a colored focus decoration')
    await run(`window.electronAPI.agents.save(${id}, ${JSON.stringify({ ...fixtureSettings, goal: 'Legacy research fixture' })})`)
    await run("document.querySelector('[data-agent-tab=work]').click()")
    // Shared lists include ChouYu duties; selecting the current card may select a duty.
    const legacyTopicId = (await get()).focusTopicId!
    await waitForRenderer(window, `Boolean(document.querySelector('[data-topic-id="${legacyTopicId}"]'))`)
    await run(`document.querySelector('[data-topic-id="${legacyTopicId}"]').click()`)
    await waitForRenderer(window, "document.querySelector('[data-topic-run]')?.disabled === false")
    const other = listCharacters().find(c => c.id !== DEFAULT_CHARACTER_ID && c.id !== ASSISTANT_CHARACTER_ID)!
    await run(`window.electronAPI.agents.remember(${JSON.stringify(other.id)}, 'BOB_PRIVATE_SMOKE')`)
    // Establish the legacy round without adding the task toolbar's explicit start transition.
    await run(`window.electronAPI.agents.run(${id})`)
    await run("document.querySelector('[data-agent-tab=work]').click(); document.querySelector('[data-topic-id][aria-current=true]')?.click()")
    await waitForRenderer(window, "document.querySelector('[data-topic-pause]')?.textContent.includes('运行中 · 本轮')")
    const runningLabel = await run("document.querySelector('[data-topic-pause]').textContent")
    await waitForRenderer(window, `document.querySelector('[data-topic-pause]')?.textContent !== ${JSON.stringify(runningLabel)}`)
    if (!releaseFirstRun) throw new Error('Running timer was shown before the model started')
    releaseFirstRun()
    const waiting = await waitStatus('waiting')
    await waitForRenderer(window, "document.querySelector('[data-topic-pause]')?.textContent.includes('待回复')")
    await waitForRenderer(window, "document.querySelector('[data-topic-id][aria-current=true]')?.disabled === false")
    await run("document.querySelector('[data-topic-id][aria-current=true]').click()")
    await run("document.querySelector('.topic-content-tabs [id$=overview]').click()")
    if (!await run("document.querySelector('[data-agent-work-log]')?.closest('[role=tabpanel]')?.id.endsWith('overview-panel') && !document.querySelector('.topic-fixed-header .topic-status')")) throw new Error('Overview log placement or duplicate title status regressed')
    const logDirectory = process.env.CHOUYU_SMOKE_ARTIFACTS
    await waitForRenderer(window, "Boolean(document.querySelector('[data-topic-overview] [data-contact-daily] .daily-segment'))")
    await run("document.querySelector('[data-agent-tab=overview]').click()")
    await waitForRenderer(window, "document.querySelector('[data-agent-tab=overview]')?.getAttribute('aria-pressed') === 'true'")
    await run("document.querySelector('[data-agent-expand]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet[open][data-view=overview] [data-contact-home] > details > summary'))")
    await run("document.querySelector('.contact-work-sheet[open] [data-contact-home] > details > summary').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet[open][data-view=overview] .daily-segment'))")
    if (!await run("Array.from(document.querySelectorAll('.contact-work-sheet .daily-lane')).every(row => { const bars=row.querySelectorAll('.daily-segment'); const line=bars[0]?.querySelector('span').getBoundingClientRect(); return bars.length >= 1 && line.height > 0 && getComputedStyle(bars[0]).minWidth === '0px' && row.querySelector('.daily-line-tip') })")) throw new Error('Work timeline must show horizontal intervals with labels beside the lines')
    if (!await run("Array.from(document.querySelectorAll('.contact-work-sheet .daily-segment[data-state=running] span')).every(line => line.getBoundingClientRect().width >= 12)")) throw new Error('Short work intervals must remain readable horizontal lines')
    await run("document.querySelector('.contact-work-sheet .daily-segment[data-state=running]')?.focus()")
    await waitForRenderer(window, "(() => { const bar=document.querySelector('.contact-work-sheet .daily-segment[data-state=running]'); return bar?.closest('.daily-lane').querySelector('.daily-line-tip').textContent === bar?.title.split('\\n')[0] })()")
    await run("document.querySelector('.contact-work-sheet .daily-segment[data-state=running]')?.blur()")
    if (!await run("(() => { const spans=Array.from(document.querySelectorAll('.contact-work-sheet .daily-segment')).map(el => [Number(el.dataset.start),Number(el.dataset.end)]).sort((a,b) => a[0]-b[0]); return spans.every((span,index) => !index || span[0] >= spans[index-1][1]) })()")) throw new Error('24h work and rest intervals overlap')
    if (!await run("(() => { const bars=Array.from(document.querySelectorAll('.contact-work-sheet .daily-segment')).sort((a,b)=>Number(a.dataset.start)-Number(b.dataset.start)).map(el=>el.getBoundingClientRect()); return bars.every((bar,index)=>!index || bar.left >= bars[index-1].right-.1) })()")) throw new Error('Expanded work and rest bars visually overlap')
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet [data-timeline-row=heartbeat] .daily-segment'))")
    if (!await run("document.querySelector('.contact-work-dialog-tabs button').dataset.contactDialogTab === 'overview' && document.querySelector('.contact-work-sheet .daily-segment').title.includes('实际休息') && document.querySelector('.contact-work-sheet .daily-logs li')")) throw new Error('Daily overview navigation, heartbeat timeline or task logs are missing')
    if (logDirectory) {
      mkdirSync(logDirectory, { recursive: true })
      writeFileSync(join(logDirectory, 'contact-daily-overview.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
      for (const width of [375, 1024]) {
        window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
        await run("window.dispatchEvent(new Event('resize')); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        const bounds = await run("(() => { const el=document.querySelector('.contact-work-sheet'); return { scroll:el.scrollWidth,client:el.clientWidth,right:el.getBoundingClientRect().right,viewport:innerWidth,children:[...el.querySelectorAll('*')].filter(e=>e.scrollWidth>e.clientWidth+1).slice(0,8).map(e=>({class:e.className,scroll:e.scrollWidth,client:e.clientWidth}))} })()")
        if (bounds.scroll > bounds.client+1 || bounds.right > bounds.viewport+1) throw new Error('Daily overview overflows the task window: ' + JSON.stringify(bounds))
        writeFileSync(join(logDirectory, `contact-daily-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
      }
      window.webContents.disableDeviceEmulation()
      await run("window.dispatchEvent(new Event('resize'))")
    }
    await run("document.querySelector('.contact-work-sheet-heading > button').click(); document.querySelector('[data-agent-tab=work]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-agent-work-log] li[data-kind=waiting]'))")
    await run("document.querySelector('[data-agent-work-log]')?.closest('details')?.setAttribute('open', '')")
    await waitForRenderer(window, "(() => { const el=document.querySelector('.agent-work-log-scroll'); return el.clientHeight === 216 && el.scrollHeight-el.clientHeight-el.scrollTop < 17 })()")
    await waitForRenderer(window, "document.querySelectorAll('[data-agent-work-log] li[data-kind=heartbeat]').length === 1")
    if (!await run("document.querySelector('.agent-log-live strong').textContent === 'WAITING'")) throw new Error('Waiting work must keep a live heartbeat without claiming to be running')
    // The activity feed now lives in the global dashboard.
    await run("document.querySelector('[data-contacts-close]').click()")
    await run("document.querySelector('[data-workspace-nav=dashboard]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-contacts-activity] li[data-kind=waiting]'))")
    await waitForRenderer(window, "document.querySelectorAll('[data-contacts-activity] li[data-kind=heartbeat]').length === 1")
    await run("window.__heartbeatRow = document.querySelector('[data-contacts-activity] li[data-kind=heartbeat]')")
    if (await run("Boolean(document.querySelector('[data-contacts-activity] header button, [data-contacts-metric-filters]'))")) throw new Error('Manual log controls or metric filters are still present')
    const previousLog = await run("document.querySelector('.contacts-activity-viewport').textContent")
    await run("document.querySelector('.contacts-activity-viewport').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}))")
    await waitForRenderer(window, `document.querySelector('.contacts-activity-viewport').textContent !== ${JSON.stringify(previousLog)}`)
    if (!await run("document.querySelectorAll('[data-contacts-activity] li[data-kind=heartbeat]').length === 1 && document.querySelector('[data-contacts-activity] li[data-kind=heartbeat]') === window.__heartbeatRow")) throw new Error('Heartbeat updates appended duplicate rows')
    if (!await run("getComputedStyle(document.querySelector('.contacts-body')).overflowY === 'auto' && getComputedStyle(document.querySelector('.contacts-scroll')).overflowY === 'visible'")) throw new Error('Contact scrollbar is not on the outer right edge')
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    const atLatest = "(() => { const el=document.querySelector('.contacts-activity-viewport'); return el.scrollHeight-el.clientHeight-el.scrollTop < 2 })()"
    if (!await run(atLatest)) throw new Error('Activity log did not open at the newest records')
    await new Promise(resolve => setTimeout(resolve, 1500))
    if (!await run(atLatest)) throw new Error('Activity log looped back into old records')
    // A burst of content must smoothly catch up without replaying the history.
    await run("window.__logBurst=document.createElement('li'); window.__logBurst.style.height='400px'; document.querySelector('.contacts-activity-viewport ol').append(window.__logBurst)")
    await waitForRenderer(window, "(() => { const el=document.querySelector('.contacts-activity-viewport'); const gap=el.scrollHeight-el.clientHeight-el.scrollTop; return gap > 2 && gap < 390 })()")
    await waitForRenderer(window, atLatest)
    await run("window.__logBurst.remove()")
    await waitForRenderer(window, atLatest)
    await run("document.querySelector('[data-workspace-nav=contacts]').click()")
    const cardCount = await run("document.querySelectorAll('[data-contacts-item]').length")
    for (const metric of ['tokens', 'tasks']) {
      await run(`document.querySelector('[data-contacts-sort-key=${metric}]').click()`)
      await waitForRenderer(window, "document.querySelector('[data-contacts-sort-direction]')?.dataset.contactsSortDirection === 'desc'")
      await run("document.querySelector('[data-contacts-sort-direction]').click()")
      await waitForRenderer(window, "document.querySelector('[data-contacts-sort-direction]')?.dataset.contactsSortDirection === 'asc'")
      if (await run("document.querySelectorAll('[data-contacts-item]').length") !== cardCount) throw new Error('Metric sorting filtered out contacts')
    }
    await run("document.querySelector('[data-contacts-sort-key=pinyin]').click()")
    if (logDirectory) {
      mkdirSync(logDirectory, { recursive: true })
      await run("document.querySelector('.contacts-body').scrollTop=0")
      writeFileSync(join(logDirectory, 'contacts-live-dashboard.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
      const panelStyle = await run("document.querySelector('.chat-panel').getAttribute('style')")
      await run("document.querySelector('.chat-panel').style.cssText += ';position:absolute!important;inset:0!important;transform:none!important;width:100%!important;height:100%!important;min-width:0!important;max-width:100%!important'")
      for (const width of [1024, 375]) {
        window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
        await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        if (!await run("(() => { const el=document.querySelector('.contacts-body'); return el.scrollWidth <= el.clientWidth+1 })()")) throw new Error('Contacts sidebar layout overflows')
        writeFileSync(join(logDirectory, `contacts-sidebar-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
      }
      window.webContents.disableDeviceEmulation()
      await run(`document.querySelector('.chat-panel').setAttribute('style', ${JSON.stringify(panelStyle ?? '')})`)
    }
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await run("document.querySelector('[data-workspace-nav=dashboard]').click()")
    await run("document.querySelector('[data-contacts-activity] li[data-kind=waiting] button').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-agent-tab=work]'))")
    await run("document.querySelector('[data-agent-tab=work]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-topic-id][aria-current=true]'))")
    if (logDirectory) {
      await run("document.querySelector('.contacts-detail').scrollTop=0")
      writeFileSync(join(logDirectory, 'contact-detail-header.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
    }
    await run("document.querySelector('[data-topic-id][aria-current=true]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-agent-work-log] li[data-kind=waiting]'))")
    if (!await run("Array.from(document.querySelectorAll('.contacts-task-focused .topic-list, .contacts-task-focused .topic-content-scroll, .contacts-task-focused .topic-stage-nav')).every(el => getComputedStyle(el).overflowY === 'auto')")) throw new Error('Contact task panes did not enable bounded scrolling')
    await run("document.querySelector('[data-agent-work-log]')?.closest('details')?.setAttribute('open', '')")
    await run("Array.from(document.querySelectorAll('[data-agent-work-log] button')).find(b => b.textContent === '去回复').click()")
    if (!await run("document.activeElement === document.querySelector('.agent-question textarea')")) throw new Error('Work log reply did not focus the answer')
    if (logDirectory) {
      mkdirSync(logDirectory, { recursive: true })
      await run("document.querySelector('.contacts-detail').scrollTop=0")
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      writeFileSync(join(logDirectory, 'task-waiting-first-screen.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
      await run("document.querySelector('[data-agent-work-log]').scrollIntoView({block:'center'})")
      writeFileSync(join(logDirectory, 'work-log-waiting.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
    }
    if (process.env.CHOUYU_SMOKE_WORK_LOG_ONLY === '1') {
      await run("document.querySelector('.agent-work-log-scroll details').open=true")
      await run("const log=document.querySelector('.agent-work-log-scroll'); log.scrollTop=0; log.dispatchEvent(new Event('scroll'))")
      await run(`window.electronAPI.agents.answer(${id}, ${JSON.stringify(waiting.runs[0].id)}, '开发者工具')`)
      await waitStatus('completed')
      await waitForRenderer(window, "Boolean(document.querySelector('.agent-log-new'))")
      if (!await run("document.querySelector('.agent-work-log-scroll').scrollTop === 0")) throw new Error('New work events moved the reader away from older logs')
      await run("document.querySelector('.agent-log-new').click()")
      await waitForRenderer(window, "!document.querySelector('.agent-log-new')")
      await waitForRenderer(window, "(() => { const el=document.querySelector('.agent-work-log-scroll'); return el.scrollHeight-el.clientHeight-el.scrollTop < 17 })()")
      if (!await run("document.querySelector('.agent-log-follow').getAttribute('aria-pressed') === 'true'")) throw new Error('Work log did not resume automatic following')
      if (!await run("(() => { const el=document.querySelector('.agent-work-log-scroll'); return el.scrollHeight-el.clientHeight-el.scrollTop < 17 })()")) throw new Error('New records button did not restore following')
      if (logDirectory) for (const theme of ['light', 'dark']) for (const width of [1024, 375]) {
        await run(`document.documentElement.dataset.theme='${theme}'`)
        window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 768 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 768 }, scale: 1 })
        await run("document.querySelector('[data-agent-work-log]').scrollIntoView({block:'center'}); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        if (!await run("(() => {const log=document.querySelector('[data-agent-work-log]'); return log.scrollWidth <= log.clientWidth+1})()")) throw new Error('Work log overflows')
        writeFileSync(join(logDirectory, `work-log-${theme}-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
      }
      await run("Array.from(document.querySelectorAll('[data-agent-work-log] button')).find(b => b.textContent === '查看成果').click()")
      await waitForRenderer(window, "Boolean(document.querySelector('.agent-report'))")
      console.log('CHOUYU_SMOKE_WORK_LOG_PASSED follow=true unread=true reply=true report=true')
      return
    }
    const noticeDeadline = Date.now() + 10000
    while (!getSession(fixtureSession)!.messages.some(m => m.agentNotice?.kind === 'question')) {
      if (Date.now() > noticeDeadline) throw new Error('Proactive question was not delivered ' + JSON.stringify({ fixtureSession, active: getActiveSession().id, storage: getStorageStatus(), sessions: getSessions().map(s => ({ ...s, notices: getSession(s.id)?.messages.filter(m => m.agentNotice).map(m => ({ id: m.id, notice: m.agentNotice })) })) }))
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const noticesBefore = getSession(fixtureSession)!.messages.filter(m => m.agentNotice).length
    console.log('CHOUYU_SMOKE_AGENTS_STAGE waiting')
    if (calls !== 1 || modelRequest.max_tokens !== AGENT_OUTPUT_TOKENS || JSON.stringify(modelRequest).includes('BOB_PRIVATE_SMOKE')) throw new Error('Agent model budget or isolation failed')
    // Kill the utility process at a durable interrupt; replying must not call the model again.
    await restartAgentsForSmoke()
    console.log('CHOUYU_SMOKE_AGENTS_STAGE restarted')
    await waitStatus('waiting')
    if (getSession(fixtureSession)!.messages.filter(m => m.agentNotice).length !== noticesBefore) throw new Error('Restart duplicated the proactive question')
    await startFeedback('answer')
    const answerPreview = await run("document.querySelector('[data-contact-interaction=\"'+window.__contactFeedbackCard.id+'\"]').textContent")
    if (!answerPreview.includes('你更熟悉哪个行业') || !answerPreview.includes('开发者工具')) throw new Error('Contact answer preview is not concrete')
    await run("document.querySelector('[data-contact-interaction=\"'+window.__contactFeedbackCard.id+'\"] .primary').click()")
    await finishFeedback()
    const completed = await waitStatus('completed')
    console.log('CHOUYU_SMOKE_AGENTS_STAGE completed')
    const interactionPage = await run(`window.electronAPI.agents.interactions(${id}, ${JSON.stringify(waiting.focusTopicId)})`)
    if (!interactionPage.items.some((item: { kind: string; text: string }) => item.kind === 'answer' && item.text === '开发者工具') || !interactionPage.items.some((item: { kind: string }) => item.kind === 'waiting')) throw new Error('Confirmation question and reply were not retained')
    const researchMemories = await run(`window.electronAPI.agents.memoryList(${id})`)
    if (calls !== 1 || revisionCalls !== 1 || completed.callsToday !== 2 || completed.reports.length !== 1 || !completed.reports[0].body.includes('开发者工具') || completed.memories.length !== 0 || !researchMemories.some((memory: { status: string; source: { kind: string } }) => memory.status === 'candidate' && memory.source.kind === 'research')) throw new Error('Agent resume duplicated work or lost results')
    const artifact = await run(`window.electronAPI.agents.delivery(${id}, ${JSON.stringify(completed.focusTopicId)})`)
    if (artifact.version !== 1 || !artifact.sections[0].body.includes('只研究开发者工具')) throw new Error('Feedback did not revise the actual deliverable')
    const exportPath = join(app.getPath('userData'), 'delivery-smoke.md'), originalSaveDialog = dialog.showSaveDialog
    try {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: exportPath })) as typeof dialog.showSaveDialog
      if (!await run(`window.electronAPI.agents.exportDelivery(${id}, ${JSON.stringify(completed.focusTopicId)}, 1)`)) throw new Error('Deliverable export cancelled')
      if (!readFileSync(exportPath, 'utf8').includes('按用户回复只研究开发者工具')) throw new Error('Export omitted revised text')
    } finally { dialog.showSaveDialog = originalSaveDialog }
    const ownContext = await agentContext(DEFAULT_CHARACTER_ID, { characterId: DEFAULT_CHARACTER_ID, query: '' }), otherContext = await agentContext(other.id, { characterId: other.id, query: '' })
    if (!ownContext.text.includes('开发者机会研究') || ownContext.text.includes('BOB_PRIVATE_SMOKE') || otherContext.text.includes('开发者机会研究')) throw new Error('Private chat recall crossed contacts')
    const mismatched = await run(`window.electronAPI.ai.startStream(${JSON.stringify({ requestId: 'agent-owner-boundary', sessionId: fixtureSession, characterId: other.id, systemPrompt: 'test', messages: [{ role: 'user', content: 'test' }] })})`)
    if (mismatched.ok || calls !== 1) throw new Error('A mismatched session was allowed to select another agent identity')
    const record = await run(`window.electronAPI.agents.detail(${id}, ${JSON.stringify(waiting.runs[0].id)})`)
    if (!record.report.evidence[0].hash || !record.events.some((e: { kind: string }) => e.kind === 'answer')) throw new Error('Agent evidence or reply event missing')
    const topicId = completed.topics[0].id
    for (const [index, source] of ['counter-evidence', 'team-evidence'].entries()) {
      if (index === 1) await restartAgentsForSmoke()
      await run(`window.electronAPI.agents.save(${id}, ${JSON.stringify({ ...completed.settings, sources: [`https://chouyu-agent-smoke.invalid/${source}`] })})`)
      await run(`window.electronAPI.agents.run(${id}, ${JSON.stringify(topicId)})`)
      const next = await waitStatus('completed')
      if (next.runs[0].topicId !== topicId || next.reports.length !== index + 2 || calls !== index + 2) throw new Error('Topic continuity lost across rounds: ' + JSON.stringify({expectedTopic:topicId,actualTopic:next.runs[0].topicId,reports:next.reports.length,calls,expected:index+2}))
      if (!JSON.stringify(modelRequest).includes(index === 0 ? '需求存在，个人付费意愿未知' : '个人用户不愿付费，转向核对团队需求')) throw new Error('Next round omitted the prior topic judgement')
    }
    const topicDetail = await run(`window.electronAPI.agents.topicDetail(${id}, ${JSON.stringify(topicId)})`)
    if (topicDetail.topic.status !== 'abandoned' || topicDetail.changes.filter((change: { kind: string }) => change.kind === 'research').length !== 3) throw new Error('Topic decisions were not retained')
    const hashes = new Set((await get()).reports.map(report => report.evidence[0].hash))
    if (hashes.size !== 3) throw new Error('Topic rounds lost their changing evidence')
    console.log('CHOUYU_SMOKE_AGENTS_STAGE topic-three-rounds')
    const taskMetrics = (await get()).topicMetrics![topicId]
    if (taskMetrics.calls !== 5 || taskMetrics.totalTokens !== 600 || taskMetrics.totalReported !== 5 || taskMetrics.runs !== 3 || taskMetrics.models[0] !== 'agent-smoke') throw new Error('Task metrics did not persist real model usage across rounds and restart')
    const contactSummary = await run(`window.electronAPI.agents.summary(${id})`)
    if (contactSummary.tokens !== 600 || contactSummary.activeTasks !== 0 || contactSummary.tasks !== 1 || contactSummary.memories !== (await get()).memories.length) { console.error('CONTACT_SUMMARY_DIAGNOSTIC', contactSummary, (await get()).memories); throw new Error('Contact summary does not match current task state and retained usage') }
    const analytics = await run(`(() => { const d=new Date(); const date=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'); return window.electronAPI.agents.analytics(${id}, {date,days:1,topicId:${JSON.stringify(topicId)}}) })()`)
    if (analytics.totals.tokens !== 600 || analytics.totals.calls !== 5 || analytics.totals.reported !== 5 || analytics.totals.executionMs <= 0 || analytics.totals.reports !== 3) throw new Error('Daily analytics disagrees with persisted task usage')
    // This detail was opened from the dashboard activity log above. Chat
    // confirmations can change pages; its retained hidden view does not fetch.
    await run("document.querySelector('[data-workspace-nav=dashboard]').click()")
    await waitForRenderer(window, "!!document.querySelector('[data-agent-tab=analytics]')?.getClientRects().length")
    await run("document.querySelector('[data-agent-tab=analytics]').click()")
    await waitForRenderer(window, "document.querySelector('.usage-summary')?.textContent.includes('600') === true")
    if (process.env.CHOUYU_SMOKE_ARTIFACTS) {
      mkdirSync(process.env.CHOUYU_SMOKE_ARTIFACTS, { recursive: true })
      await run("document.querySelector('.contact-analytics').scrollIntoView({block:'start'})")
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      writeFileSync(join(process.env.CHOUYU_SMOKE_ARTIFACTS, 'contact-analytics.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
      const previousStyle = await run("document.querySelector('.chat-panel').getAttribute('style')")
      for (const theme of ['light', 'dark']) {
        await run(`document.documentElement.dataset.theme='${theme}'`)
        for (const width of [1024, 375]) {
          window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
          await run(`Object.assign(document.querySelector('.chat-panel').style,{left:'8px',top:'8px',width:'${width - 16}px',height:'880px'}); window.dispatchEvent(new Event('resize'))`)
          await run("document.querySelector('.usage-chart').scrollIntoView({block:'start'})")
          await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          const fits = await run("(() => { const el=document.querySelector('.contact-analytics'); return el.scrollWidth <= el.clientWidth + 1 })()")
          if (!fits) throw new Error('Analytics overflows at narrow width')
          writeFileSync(join(process.env.CHOUYU_SMOKE_ARTIFACTS, `contact-analytics-${theme}-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
        }
      }
      window.webContents.disableDeviceEmulation()
      await run(`document.documentElement.dataset.theme='light'; document.querySelector('.chat-panel').setAttribute('style',${JSON.stringify(previousStyle || '')})`)
    }
    await run("document.querySelector('.contact-analytics .daily-segment[data-state=running]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.agent-record'))")
    await run("[...document.querySelectorAll('button')].find(b => b.textContent === '← 返回活动与消耗').click()")
    await waitForRenderer(window, "document.querySelector('.contact-analytics')?.parentElement.hidden === false")
    await run("[...document.querySelectorAll('.usage-range button')].find(b => b.textContent.includes('7')).click()")
    await waitForRenderer(window, "document.querySelectorAll('.usage-chart:first-of-type svg [role=button]').length === 7 || (document.querySelectorAll('.usage-chart svg [role=button]').length === 14 && !document.querySelector('.contact-analytics .daily-timeline'))")
    await run("document.querySelectorAll('.usage-mode button')[1].click()")
    await waitForRenderer(window, "document.querySelectorAll('.usage-chart polyline').length === 2")
    await run("[...document.querySelector('.usage-chart').querySelectorAll('svg [role=button]')].at(-1).dispatchEvent(new MouseEvent('click',{bubbles:true}))")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-analytics .daily-timeline'))")
    console.log('CHOUYU_SMOKE_AGENTS_STAGE daily-analytics')
    await run("[...document.querySelectorAll('.agent-tabs button')].find(b => b.textContent.includes('工作记录')).click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.agent-history button'))")
    await run("document.querySelector('.agent-history button').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.agent-report'))")
    const directory = process.env.CHOUYU_SMOKE_ARTIFACTS
    if (directory) {
      mkdirSync(directory, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await run(`document.documentElement.dataset.theme='${theme}'`)
        for (const width of [1024, 375]) {
          window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
          await run(`Object.assign(document.querySelector('.chat-panel').style,{left:'8px',top:'8px',width:'${width - 16}px',height:'880px'}); window.dispatchEvent(new Event('resize'))`)
          await waitForRenderer(window, `innerWidth === ${width} && document.querySelector('.contacts-detail').getBoundingClientRect().right <= ${width + 1}`)
          await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          const geometry = await run("(() => { const el=document.querySelector('.contacts-detail'); el.scrollTop=0; const r=el.getBoundingClientRect(); return {x:r.x,right:r.right,scroll:el.scrollWidth,client:el.clientWidth} })()")
          if (geometry.scroll > geometry.client + 1 || geometry.x < 0 || geometry.right > width + 1) throw new Error(`Agent panel overflows: ${JSON.stringify(geometry)}`)
          await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          writeFileSync(join(directory, `contact-agent-${theme}-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
          await run("document.querySelector('[data-agent-tab=work]').click()")
          await run("document.querySelector('[data-topic-id][aria-current=true]')?.click()")
          await run("document.querySelector('.topic-content-tabs [id$=delivery]').click()")
          await waitForRenderer(window, "document.querySelector('.contact-delivery')?.getBoundingClientRect().width > 0")
          await run("document.querySelector('.contact-delivery')?.scrollIntoView({block:'start'})")
          await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          const deliveryFits = await run("(() => { const el=document.querySelector('.contact-delivery'); return Boolean(el && el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1) })()")
          if (!deliveryFits) throw new Error('Deliverable content overflows')
          writeFileSync(join(directory, `delivery-${theme}-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
          await run("document.querySelector('[data-agent-tab=history]').click()")
        }
      }
      window.webContents.disableDeviceEmulation()
    }
    await run("document.querySelector('[data-contacts-close]').click(); document.querySelector('[data-workspace-nav=\"chat\"]').click()")
    await waitForRenderer(window, `Boolean(document.querySelector('[data-contact-work-tools="${DEFAULT_CHARACTER_ID}"]'))`)
    await waitForRenderer(window, "Boolean(document.querySelector('.agent-message-links button'))")
    if (directory) {
      await run("document.querySelector('[aria-label=\"最大化窗口\"]')?.click()")
      for (const width of [1024, 375]) {
        window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
        await waitForRenderer(window, `innerWidth === ${width}`)
        await run("window.dispatchEvent(new Event('resize')); document.querySelector('[aria-label=\"收起会话列表\"]')?.click()")
        await waitForRenderer(window, `document.querySelector('.chat-panel').getBoundingClientRect().width <= ${width + 1}`)
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        const fits = await run(`(() => { const el=document.querySelector('.agent-message-links'), r=el.getBoundingClientRect(); return r.x >= 0 && r.right <= ${width} && el.scrollWidth <= el.clientWidth + 1 })()`)
        if (!fits) throw new Error('Progress links overflow the chat')
        await window.webContents.capturePage({ x: 0, y: 0, width, height: 900 }, { stayHidden: true, stayAwake: true })
        await run('new Promise(resolve => setTimeout(resolve, 160))')
        writeFileSync(join(directory, `contact-message-${width}.png`), (await window.webContents.capturePage({ x: 0, y: 0, width, height: 900 }, { stayHidden: true, stayAwake: true })).toPNG())
      }
      window.webContents.disableDeviceEmulation()
      await run("window.dispatchEvent(new Event('resize')); document.querySelector('[aria-label=\"还原窗口\"]')?.click()")
    }
    await run("document.querySelector('.agent-message-links button').click()")
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet[open] [data-topic-id][aria-current=true]')?.dataset.topicId === ${JSON.stringify(topicId)}`)
    await run("document.querySelector('[aria-label=\"关闭联系人工作弹窗\"]').click(); [...document.querySelector('.agent-message-links').querySelectorAll('button')].find(button=>button.textContent==='查看本轮记录').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .agent-report')?.textContent.includes('个人付费意愿未知')")
    await fill('.input-textarea', '讨论发现时保留的草稿')
    await run("document.querySelector('.contact-work-sheet .agent-record > button.primary').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-work-sheet[open]') && Boolean(document.querySelector('.agent-composer-reference'))")
    if (!await run("document.querySelector('.input-textarea').value === '讨论发现时保留的草稿' && document.querySelector('.agent-composer-reference').textContent.includes('个人付费意愿未知')")) throw new Error('Discussing a finding lost the draft or source')
    if (directory) {
      await run("document.querySelector('[aria-label=\"最大化窗口\"]')?.click()")
      for (const width of [1024, 375]) {
        window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
        await run("window.dispatchEvent(new Event('resize'))")
        await waitForRenderer(window, `innerWidth === ${width}`)
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        const fits = await run("(() => { const el=document.querySelector('.agent-composer-reference'), r=el.getBoundingClientRect(); return el.scrollWidth <= el.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight })()")
        if (!fits) throw new Error('Work reference overflows the composer')
        await window.webContents.capturePage({ x: 0, y: 0, width, height: 900 }, { stayHidden: true, stayAwake: true })
        await run('new Promise(resolve => setTimeout(resolve, 160))')
        writeFileSync(join(directory, `work-discussion-${width}.png`), (await window.webContents.capturePage({ x: 0, y: 0, width, height: 900 }, { stayHidden: true, stayAwake: true })).toPNG())
      }
      window.webContents.disableDeviceEmulation()
      await run("window.dispatchEvent(new Event('resize')); document.querySelector('[aria-label=\"还原窗口\"]')?.click()")
    }
    await run("document.querySelector('[aria-label=\"移除工作记录引用\"]').click()")
    if (!await run("document.querySelector('.input-textarea').value === '讨论发现时保留的草稿'")) throw new Error('Removing a reference changed the draft')
    if (discussionReceived) throw new Error('Selecting a work reference sent a message automatically')
    await run("document.querySelector('[data-contact-work-tab=\"history\"]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet[open] .agent-record > button.primary'))")
    await run("document.querySelector('.contact-work-sheet .agent-record > button.primary').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.agent-composer-reference'))")
    await run("document.querySelector('[aria-label=\"发送消息\"]').click()")
    await waitForRenderer(window, "!document.querySelector('.agent-composer-reference') && document.querySelector('.input-textarea').value === '' && !document.querySelector('[aria-label=\"停止生成\"]')", 15000)
    if (!discussionReceived.includes(topicId) || !discussionReceived.includes(waiting.runs[0].id) || !discussionReceived.includes('讨论发现时保留的草稿')) throw new Error('Chat did not receive the selected work reference and draft')
    await fill('.input-textarea', '保留在聊天输入框中的草稿')
    const chatHeight = await run("document.querySelector('.message-area').getBoundingClientRect().height")
    await run("document.querySelector('[data-contact-work-tab=\"work\"]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet[open] [data-agent-sources]'))")
    if (Math.abs(await run("document.querySelector('.message-area').getBoundingClientRect().height") - chatHeight) > 1) throw new Error('Contact dialog changed the chat layout')
    if (!await run("!document.querySelector('.contact-work-sheet').matches(':modal') && document.querySelector('.contact-work-sheet').open")) throw new Error('Contact popup must be non-modal')
    if (!await run("(() => { const main=document.querySelector('.chat-panel').getBoundingClientRect(), sheet=document.querySelector('.contact-work-sheet').getBoundingClientRect(); return Math.abs(sheet.width-Math.min(main.width,innerWidth-16))<2 && Math.abs(sheet.height-Math.min(main.height,innerHeight-16))<2 })()")) throw new Error('Contact popup does not default to the main window size')
    // A portal no longer inherits the main panel's interactive region. Verify the
    // real main-process click-through state, which CDP clicks alone bypass.
    await run("window.__floatingMouseIgnored = null; window.__stopFloatingMouseState = window.electronAPI.onMouseEventsState(value => { window.__floatingMouseIgnored = value }); window.electronAPI.setIgnoreMouseEvents(false)")
    window.webContents.send('cursor-position', { x: -10, y: -10 })
    await waitForRenderer(window, 'window.__floatingMouseIgnored === true')
    const floatingHit = await run("(() => { const el=document.querySelector('[data-contact-dialog-tab=history]'), r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()")
    if (!await run(`Boolean(document.elementFromPoint(${floatingHit.x}, ${floatingHit.y})?.closest('.contact-work-sheet[data-interactive]'))`)) throw new Error('Floating panel is not an interactive hit target')
    window.webContents.send('cursor-position', floatingHit)
    await waitForRenderer(window, 'window.__floatingMouseIgnored === false')
    await run('window.__stopFloatingMouseState(); delete window.__stopFloatingMouseState; delete window.__floatingMouseIgnored')
    await run("document.querySelector('.input-textarea').focus()")
    if (!await run("document.activeElement === document.querySelector('.input-textarea') && document.querySelector('.contact-work-sheet').open")) throw new Error('Floating work panel blocks the chat composer')
    if (!await run("(() => { const r=document.querySelector('.contact-work-sheet').getBoundingClientRect(); return Math.abs(r.left+r.width/2-innerWidth/2)<2 && Math.abs(r.top+r.height/2-innerHeight/2)<2 })()")) throw new Error('Contact popup is not centered after loading')
    const floatingStyle = await run("document.querySelector('.contact-work-sheet').getAttribute('style')")
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const floatingBefore = await run("document.querySelector('.contact-work-sheet').getBoundingClientRect().toJSON()")
    const listWidthBefore = await run("document.querySelector('.contact-work-sheet .topic-list').getBoundingClientRect().width")
    const pointerDrag = async (x: number, y: number, dx: number, dy: number) => {
      await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
      await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx, y: y + dy, button: 'left', buttons: 1 })
      await run('new Promise(resolve => requestAnimationFrame(resolve))')
      await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + dx, y: y + dy, button: 'left', buttons: 0, clickCount: 1 })
    }
    await pointerDrag(floatingBefore.x + 100, floatingBefore.y + 15, -floatingBefore.x - 60, 0)
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet').getBoundingClientRect().left < -50")
    await pointerDrag(40, floatingBefore.y + 15, floatingBefore.x + 60, 0)
    await pointerDrag(floatingBefore.x + 100, floatingBefore.y + 15, -30, -20)
    const floatingMoved = await run("document.querySelector('.contact-work-sheet').getBoundingClientRect().toJSON()")
    if (Math.abs(floatingMoved.x - (floatingBefore.x - 30)) > 2 || Math.abs(floatingMoved.y - (floatingBefore.y - 20)) > 2) throw new Error(`Title bar drag did not move the panel: ${JSON.stringify({ floatingBefore, floatingMoved })}`)
    await pointerDrag(floatingMoved.right - 6, floatingMoved.bottom - 6, -70, -50)
    const floatingResized = await run("document.querySelector('.contact-work-sheet').getBoundingClientRect().toJSON()")
    if (Math.abs(floatingResized.width - floatingMoved.width + 70) > 2 || Math.abs(floatingResized.height - floatingMoved.height + 50) > 2) throw new Error('Resize handle did not change both dimensions')
    if (floatingResized.width > 660 && Math.abs(await run("document.querySelector('.contact-work-sheet .topic-list').getBoundingClientRect().width") - listWidthBefore) > 1) throw new Error('Task list width changed with dialog resize')
    await pointerDrag(floatingResized.left + 2, floatingResized.top + floatingResized.height / 2, 24, 0)
    const leftResized = await run("document.querySelector('.contact-work-sheet').getBoundingClientRect().toJSON()")
    if (Math.abs(leftResized.left - floatingResized.left - 24) > 2 || Math.abs(leftResized.right - floatingResized.right) > 2) throw new Error('Left edge resize did not preserve the opposite edge: ' + JSON.stringify({ floatingBefore, floatingMoved, floatingResized, leftResized, viewport: await run('({ width: innerWidth, height: innerHeight })') }))
    await pointerDrag(leftResized.left + leftResized.width / 2, leftResized.top + 2, 0, 20)
    const topResized = await run("document.querySelector('.contact-work-sheet').getBoundingClientRect().toJSON()")
    if (Math.abs(topResized.top - leftResized.top - 20) > 2 || Math.abs(topResized.bottom - leftResized.bottom) > 2) throw new Error('Top edge resize did not preserve the opposite edge')
    if (!await run("getComputedStyle(document.querySelector('.contact-work-sheet-heading')).cursor === 'default' && document.querySelectorAll('.contact-work-resize').length === 8")) throw new Error('Window edge affordances regressed')
    await run("document.querySelector('.input-textarea').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true,button:0}))")
    if (!await run("(() => { const main=document.querySelector('.chat-panel'), floating=document.querySelector('.contact-work-sheet'), a=main.getBoundingClientRect(), b=floating.getBoundingClientRect(), x=(Math.max(a.left,b.left)+Math.min(a.right,b.right))/2, y=(Math.max(a.top,b.top)+Math.min(a.bottom,b.bottom))/2; return document.elementFromPoint(x,y)?.closest('[data-panel-window]') === main })()")) throw new Error('Overlapping area still sends clicks to the floating panel after activating main')
    if (!await run("Number(getComputedStyle(document.querySelector('.chat-panel')).zIndex) > Number(getComputedStyle(document.querySelector('.contact-work-sheet')).zIndex)")) throw new Error('Main window cannot come in front: ' + await run("JSON.stringify(Array.from(document.querySelectorAll('[data-panel-window]')).map(el=>({kind:el.dataset.panelWindow,active:el.dataset.panelActive,style:el.getAttribute('style'),z:getComputedStyle(el).zIndex,transition:getComputedStyle(el).transition,animations:el.getAnimations().map(a=>a.effect.getKeyframes())})))"))
    await run("document.querySelector('[data-contact-work-tab=work]').click()")
    if (!await run("(() => { const el=document.querySelector('.contact-work-sheet'), r=el.getBoundingClientRect(); return document.elementFromPoint(r.left+r.width/2,r.top+20)?.closest('[data-panel-window]') === el })()")) throw new Error('Floating window did not regain pointer hits after activation')
    if (!await run("document.querySelector('.contact-work-sheet').open && Number(getComputedStyle(document.querySelector('.contact-work-sheet')).zIndex) > Number(getComputedStyle(document.querySelector('.chat-panel')).zIndex)")) throw new Error('Task entry closed the covered panel instead of bringing it forward')
    if (!await run("Array.from(document.querySelectorAll('.contact-work-sheet .topic-list-card:not([data-assistant-task]) .topic-card-times')).every(el => el.querySelectorAll('time[datetime]').length === 2)")) throw new Error('Task timestamps are missing')
    await run(`document.querySelector('.contact-work-sheet').setAttribute('style', ${JSON.stringify(floatingStyle)}); document.querySelector('.contact-work-sheet').dataset.resized='true'`)
    // Screenshot passes above visit narrow layouts. Rail assertions need an explicit desktop width.
    await run("Object.assign(document.querySelector('.contact-work-sheet').style, {width:'min(960px, calc(100vw - 32px))',left:'16px',transform:'none'})")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .contact-topics').clientWidth > 640 && document.querySelector('.contact-work-sheet .topic-list-rail').getBoundingClientRect().width > 0")
    await waitForRenderer(window, "document.querySelectorAll('.contact-work-sheet [data-topic-change]').length === 4")
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    if (!await run("(() => { const heading=document.querySelector('.contact-work-sheet .topic-stage-heading'), toggle=heading.querySelector('.topic-list-toggle'), label=heading.querySelector('span'); return toggle.getBoundingClientRect().right <= label.getBoundingClientRect().left && heading.firstElementChild===toggle })()")) throw new Error('Task list toggle must precede the stage heading')
    const expandedContentWidth = await run("document.querySelector('.contact-work-sheet .topic-detail-pane').clientWidth")
    await run("document.querySelector('.contact-work-sheet .topic-stage-nav .topic-list-toggle').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-list-rail').getBoundingClientRect().width === 0")
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet .topic-detail-pane').clientWidth > ${expandedContentWidth}`)
    const listCollapsedWidth = await run("document.querySelector('.contact-work-sheet .topic-detail-pane').clientWidth")
    if (!await run("(() => { const heading=document.querySelector('.contact-work-sheet .topic-title-group'); return heading.querySelector('.topic-stage-toggle').getBoundingClientRect().right <= heading.querySelector('h4').getBoundingClientRect().left })()")) throw new Error('Stage toggle must precede the task title')
    await run("document.querySelector('.contact-work-sheet .topic-stage-toggle').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-stage-nav').getBoundingClientRect().width === 0")
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet .topic-detail-pane').clientWidth > ${listCollapsedWidth} && document.querySelector('.contact-work-sheet .topic-stage-toggle').getAttribute('aria-expanded')==='false'`)
    if (process.env.CHOUYU_SMOKE_ARTIFACTS) {
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
      await run('new Promise(resolve => setTimeout(resolve, 160))')
      writeFileSync(join(process.env.CHOUYU_SMOKE_ARTIFACTS, 'task-rails-collapsed.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
    }
    await run("document.querySelector('.contact-work-sheet .topic-stage-toggle').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-stage-nav').getBoundingClientRect().width > 0")
    if (!await run("document.querySelector('.contact-work-sheet .topic-list-rail').getBoundingClientRect().width === 0")) throw new Error('Restoring stages changed the independently collapsed task list')
    await run("document.querySelector('.contact-work-sheet .topic-stage-nav .topic-list-toggle').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-list-rail').getBoundingClientRect().width > 0")
    await run("document.querySelector('.contact-work-sheet .topic-stage-toggle').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-stage-nav').getBoundingClientRect().width === 0")
    if (!await run("document.querySelector('.contact-work-sheet .topic-list-rail').getBoundingClientRect().width > 0")) throw new Error('Collapsing stages also hid the task list')
    await run("document.querySelector('.contact-work-sheet .topic-stage-toggle').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-stage-nav').getBoundingClientRect().width > 0")
    if (!await run("document.querySelector('.contact-work-sheet [data-topic-judgement]').textContent.includes('团队已有免费方案') && document.querySelector('.contact-work-sheet [data-topic-run]').textContent.includes('立即执行')")) throw new Error('Task dialog did not show the ended topic')
    await run("document.querySelector('.contact-work-sheet .topic-content-tabs [id$=history]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-timeline').getBoundingClientRect().height > 0")
    if (!await run("(() => { const sheet=document.querySelector('.contact-work-sheet'), header=sheet.querySelector('.topic-content-header'), action=sheet.querySelector('.topic-floating-action'), scroll=sheet.querySelector('.topic-content-scroll'), before=header.getBoundingClientRect().top, actionTop=action.getBoundingClientRect().top; scroll.scrollTop=scroll.scrollHeight; return scroll.scrollTop>0 && Math.abs(header.getBoundingClientRect().top-before)<1 && Math.abs(action.getBoundingClientRect().top-actionTop)<1 && sheet.querySelectorAll('[data-topic-run], [data-topic-pause]').length===1 })()")) throw new Error('Task header did not stay pinned while content scrolled')
    const settingsScroll = await run("document.querySelector('.contact-work-sheet .topic-content-scroll').scrollTop")
    await run("document.querySelector('.contact-work-sheet [data-topic-settings]').focus(); document.querySelector('.contact-work-sheet [data-topic-settings]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-task-dialog:modal'))")
    if (!await run("document.querySelector('.contact-task-dialog').matches(':modal') && document.querySelector('.contact-task-dialog').contains(document.activeElement) && document.querySelectorAll('.contact-task-dialog input, .contact-task-dialog textarea, .contact-task-dialog select').length === 1 && document.querySelector('.contact-work-sheet .topic-timeline').getBoundingClientRect().height>0")) throw new Error('Task settings must open as a focused modal over the existing task content')
    if (process.env.CHOUYU_SMOKE_ARTIFACTS) {
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
      await run('new Promise(resolve => setTimeout(resolve, 160))')
      writeFileSync(join(process.env.CHOUYU_SMOKE_ARTIFACTS, 'task-settings-modal.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
    }
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    // The app intentionally clears restored button focus on Escape (core/escape.ts).
    await waitForRenderer(window, "!document.querySelector('.contact-task-dialog') && (document.activeElement === document.body || document.activeElement.matches('[data-topic-settings]'))")
    if (!await run(`document.querySelector('.contact-work-sheet').open && Math.abs(document.querySelector('.contact-work-sheet .topic-content-scroll').scrollTop-${settingsScroll})<1`)) throw new Error('Closing task settings changed the parent window or its scroll position')
    await run("document.querySelector('.contact-work-sheet [data-topic-settings]').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true})); document.querySelector('.contact-work-sheet [data-topic-settings]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-task-dialog[open]'))")
    await run("document.querySelector('.contact-task-dialog button[type=button]').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-task-dialog') && document.activeElement.matches('[data-topic-settings]')")
    await run("document.querySelector('.contact-work-sheet .topic-content-tabs [id$=overview]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet [data-topic-overview]').getBoundingClientRect().height > 0")
    if (!await run("document.querySelector('.contact-work-sheet [data-topic-tokens]').textContent === '600' && document.querySelector('.contact-work-sheet [data-topic-calls]').textContent.includes('5') && document.querySelector('.contact-work-sheet [data-topic-run] svg') && document.querySelector('.contact-work-sheet [data-topic-settings] svg')")) throw new Error('Overview metrics or task button icons are missing')
    await run("document.querySelector('.contact-work-sheet .topic-content-tabs [id$=interactions]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet [data-interaction-kind=answer]'))")
    if (!await run("document.querySelector('.contact-work-sheet [data-topic-interactions]').textContent.includes('开发者工具')")) throw new Error('Task interaction history did not display the user reply')
    await run("document.querySelector('.contact-work-sheet .topic-content-tabs [id$=overview]').click()")
    await run("document.querySelector('[data-topic-create]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-task-dialog[open]'))")
    if (!await run("document.querySelectorAll('.contact-task-dialog textarea').length===1 && !document.querySelector('.contact-task-dialog input') && document.querySelector('[data-task-dialog-submit]').disabled")) throw new Error('New task form must require only a description')
    // A body portal must disable native desktop click-through, not just accept DOM .click().
    // The main controller deduplicates identical states; it does not acknowledge
    // a no-op command. Establish an actual false -> true transition before
    // waiting for the broadcast, regardless of the previous suite's cursor.
    await run("window.__taskMouseIgnored = null; window.__stopTaskMouseState = window.electronAPI.onMouseEventsState(value => { window.__taskMouseIgnored = value }); window.electronAPI.setIgnoreMouseEvents(false); window.electronAPI.setIgnoreMouseEvents(true)")
    await waitForRenderer(window, 'window.__taskMouseIgnored === true')
    const taskInputHit = await run("(() => { const el=document.querySelector('[data-task-description]'), r=el.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2; if (document.elementFromPoint(x,y)!==el || !el.closest('[data-interactive]')) throw new Error('Task input enables desktop click-through'); el.blur(); return {x,y} })()")
    window.webContents.send('cursor-position', taskInputHit)
    await waitForRenderer(window, 'window.__taskMouseIgnored === false')
    window.webContents.sendInputEvent({ type: 'mouseMove', ...taskInputHit })
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...taskInputHit })
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...taskInputHit })
    await waitForRenderer(window, "document.activeElement === document.querySelector('[data-task-description]')")
    if (!await run("(() => { const s=getComputedStyle(document.querySelector('[data-task-description]')); return s.outlineStyle==='none' && s.boxShadow==='none' })()")) throw new Error('Task description still shows a colored focus highlight')
    await window.webContents.insertText('点击输入验收')
    await waitForRenderer(window, "document.querySelector('[data-task-description]').value === '点击输入验收' && !document.querySelector('[data-task-dialog-submit]').disabled")
    await run('window.__stopTaskMouseState(); delete window.__stopTaskMouseState; delete window.__taskMouseIgnored')
    await run("document.querySelector('.contact-task-dialog button[type=button]').click()")
    await run("document.querySelector('[aria-label=\"关闭联系人工作弹窗\"]').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-work-sheet[open]')")
    scenario = 'assign'; toolStep = 0
    await fill('.input-textarea', '帮我持续核对团队知识库的检索需求，只读验证，预算 500 元')
    await run("document.querySelector('[aria-label=\"发送消息\"]').click()")
    await waitStatus('waiting')
    await waitForRenderer(window, "document.querySelector('.message-area').textContent.includes('团队通常检索什么内容')")
    await waitForRenderer(window, "!document.querySelector('[aria-label=\"停止生成\"]')")
    if (!toolResponses.some(value => value.includes('任务已接下'))) throw new Error('Chat did not dispatch a real contact task')
    await fill('.input-textarea', '保留在聊天输入框中的草稿')
    await run("document.querySelector('[data-contact-work-tab=\"work\"]').click()")
    const assignedTopicId = (await get()).focusTopicId
    await waitForRenderer(window, `Boolean(document.querySelector('[data-topic-id="${assignedTopicId}"]'))`)
    // Background focus changes preserve the task the user was reading.
    if (await run(`document.querySelector('[data-topic-current]')?.dataset.topicCurrent !== ${JSON.stringify(topicId)}`)) throw new Error('Background assignment interrupted the task being read')
    await run(`document.querySelector('[data-topic-id="${assignedTopicId}"]').click()`)
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet [data-topic-current]')?.textContent.includes('研究另一个独立方向') && !document.querySelector('.contact-work-sheet [data-topic-editor]')")
    await run("document.querySelector('.contact-work-sheet [data-topic-pause]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .topic-overview-status')?.textContent.includes('已暂停') && document.querySelector('.contact-work-sheet [data-topic-run]')?.textContent.includes('立即执行') && !document.querySelector('.contact-work-sheet [data-topic-editor]')")
    if ((await get()).runs.some(r => ['queued', 'running', 'waiting', 'interrupted'].includes(r.status))) throw new Error('Pause left an active run')
    await run(`Array.from(document.querySelectorAll('.contact-work-sheet [data-topic-id]')).find(button => button.dataset.topicId === ${JSON.stringify(topicId)}).click()`)
    if ((await get()).focusTopicId === topicId) throw new Error('Browsing a task changed the scheduling focus')
    await waitForRenderer(window, "document.querySelectorAll('.contact-work-sheet [data-topic-change]').length === 4")

    await run("document.querySelector('[data-contact-dialog-tab=settings]').click()")
    if (directory) {
      const settingsSheetStyle = await run("document.querySelector('.contact-work-sheet').getAttribute('style')")
      for (const theme of ['light', 'dark']) {
        await run(`document.documentElement.dataset.theme='${theme}'`)
        for (const width of [1024, 375]) {
          window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
          await run(`Object.assign(document.querySelector('.contact-work-sheet').style,{left:'8px',top:'8px',width:'${width - 16}px',height:'880px',transform:'none'}); window.dispatchEvent(new Event('resize')); document.querySelector('.contact-work-sheet-content').scrollTop=0`)
          await waitForRenderer(window, `innerWidth === ${width} && document.querySelector('.contact-work-sheet').getBoundingClientRect().right <= ${width + 1}`)
          await waitForRenderer(window, `getComputedStyle(document.querySelector('.work-setting-section h3')).color === '${theme === 'light' ? 'rgb(23, 23, 23)' : 'rgb(240, 240, 240)'}'`)
          await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          if (!await run("(() => { const form=document.querySelector('.contact-work-sheet .work-settings-flat'); return form.scrollWidth <= form.clientWidth + 1 })()")) throw new Error('Work settings overflow at narrow width')
          writeFileSync(join(directory, `work-settings-${theme}-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
          await run("document.querySelector('.work-setting-section:last-child').scrollIntoView({block:'end'})")
          await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          writeFileSync(join(directory, `work-settings-footer-${theme}-${width}.png`), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
        }
      }
      window.webContents.disableDeviceEmulation()
      await run(`document.documentElement.dataset.theme='light'; document.querySelector('.contact-work-sheet').setAttribute('style',${JSON.stringify(settingsSheetStyle || '')}); document.querySelector('.contact-work-sheet-content').scrollTop=0`)
    }
    await fill('.contact-work-sheet [data-work-call-limit]', '181')
    await run("document.querySelector('[data-contact-dialog-tab=\"memory\"]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet .agent-memories li'))")
    if ((await run("document.querySelector('.contact-work-sheet').textContent")).includes('BOB_PRIVATE_SMOKE')) throw new Error('Chat toolbar exposed another contact memory')
    await run("document.querySelector('[aria-label=\"关闭联系人工作弹窗\"]').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-work-sheet')?.open")
    await run("document.querySelector('[data-contact-work-tab=\"work\"]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet[open] [data-work-call-limit]')?.value === '181'")
    if (await run("document.querySelector('.input-textarea').value") !== '保留在聊天输入框中的草稿') throw new Error('Toolbar replaced the chat draft')
    await run("document.querySelector('[data-contact-dialog-tab=\"history\"]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet .agent-record'))")
    await run("document.querySelector('.contact-work-sheet .agent-record > button').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-work-sheet .agent-record') && document.querySelector('.contact-work-sheet .agent-history')?.hidden === false")
    await waitForRenderer(window, "Boolean(document.querySelectorAll('.contact-work-sheet .agent-history button')[1])")
    await run("document.querySelectorAll('.contact-work-sheet .agent-history button')[1].click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet .agent-report'))")
    await run("document.querySelector('[data-contact-dialog-tab=\"work\"]').click()")
    if (directory) {
      await run("document.querySelector('[aria-label=\"最大化窗口\"]')?.click()")
      for (const theme of ['light', 'dark']) {
        saveConfig({ theme: theme as 'light' | 'dark' }); window.webContents.send('config:changed', getConfig())
        await run(`document.documentElement.dataset.theme='${theme}'`)
        for (const width of [1024, 375]) {
          window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 768 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 768 }, scale: 1 })
          await run("window.dispatchEvent(new Event('resize'))")
          await waitForRenderer(window, `innerWidth === ${width} && document.querySelector('.chat-panel').getBoundingClientRect().width <= ${width + 1}`)
          await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
          await run('new Promise(resolve => setTimeout(resolve, 160))')
          const fits = await run(`(() => { const sheet=document.querySelector('.contact-work-sheet'), content=document.querySelector('.contact-work-sheet-content'), input=document.querySelector('.input-area'); const r=sheet.getBoundingClientRect(), i=input.getBoundingClientRect(); return r.x >= 0 && r.right <= ${width + 1} && content.scrollWidth <= content.clientWidth + 1 && i.bottom <= 769 && i.height > 0 })()`)
          if (!await run("(() => { const sheet=document.querySelector('.contact-work-sheet'), card=sheet.querySelector('[data-topic-id]'), settings=sheet.querySelector('.agent-settings-view'); return sheet.clientHeight <= innerHeight - 16 && card.clientHeight < 125 && (!settings || settings.getBoundingClientRect().height === 0) })()")) throw new Error('Task dialog density or settings separation regressed')
          if (!fits) {
            const bounds = await run("JSON.stringify({ viewport:[innerWidth,innerHeight], panel:document.querySelector('.chat-panel').getBoundingClientRect().toJSON(), sheet:document.querySelector('.contact-work-sheet').getBoundingClientRect().toJSON(), input:document.querySelector('.input-area').getBoundingClientRect().toJSON(), content:[document.querySelector('.contact-work-sheet-content').scrollWidth,document.querySelector('.contact-work-sheet-content').clientWidth] })")
            throw new Error(`Chat work toolbar overflows the viewport or hides the composer: ${bounds}`)
          }
          writeFileSync(join(directory, `chat-work-${theme}-${width}.png`), (await window.webContents.capturePage({ x: 0, y: 0, width, height: 768 }, { stayHidden: true, stayAwake: true })).toPNG())
        }
      }
      window.webContents.disableDeviceEmulation()
    }
    await run("document.querySelector('.contact-work-sheet-heading button').focus()")
    await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitForRenderer(window, "!document.querySelector('.contact-work-sheet')?.open && Boolean(document.querySelector('.chat-panel'))")
    await run("document.querySelector('[data-contact-work-tab=\"work\"]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet[open] [data-topic-evidence]'))")
    await run("document.querySelector('.contact-work-sheet [data-topic-evidence]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .agent-report')?.textContent.includes('团队已有免费方案')")
    await run("document.querySelector('.contact-work-sheet .agent-record > button.primary').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.agent-composer-reference'))")
    // Change the active contact through the real session event used by the renderer.
    createChatSession('另一个联系人', other.id)
    window.webContents.send('sessions:changed')
    await waitForRenderer(window, `Boolean(document.querySelector('[data-contact-work-tools="${other.id}"]'))`)
    if (await run("Boolean(document.querySelector('.contact-work-sheet'))")) throw new Error('Toolbar kept the previous contact panel mounted')
    if (await run("Boolean(document.querySelector('.agent-composer-reference'))")) throw new Error('Work reference leaked into another contact')
    await run("document.querySelector('.contact-work-more-btn').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-contact-work-tab=\"memory\"]'))")
    await run("document.querySelector('[data-contact-work-tab=\"memory\"]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet')?.textContent.includes('BOB_PRIVATE_SMOKE')")
    if ((await run("document.querySelector('.contact-work-sheet').textContent")).includes('需求存在的证据')) throw new Error('Toolbar kept previous contact memories')
    selectChatSession(fixtureSession); window.webContents.send('sessions:changed')
    await waitForRenderer(window, `Boolean(document.querySelector('[data-contact-work-tools="${DEFAULT_CHARACTER_ID}"]'))`)
    await run(`window.electronAPI.agents.pause(${id})`)
    await startFeedback('deny')
    await run("[...document.querySelectorAll('[data-contact-interaction=\"'+window.__contactFeedbackCard.id+'\"] button')].find(b=>b.textContent==='拒绝').click()")
    await finishFeedback()
    await waitForRenderer(window, "document.querySelector('[data-contact-interaction=\"'+window.__contactFeedbackCard.id+'\"]')?.textContent.includes('已拒绝')")
    await startFeedback('stale')
    const beforeStale = await get(), target = beforeStale.topics.find(t => t.id === beforeStale.focusTopicId)!
    await run(`window.electronAPI.agents.editTopic(${id}, ${JSON.stringify(target.id)}, ${target.revision}, ${JSON.stringify({ title: target.title, goal: target.goal, constraints: '确认期间手动变更' })}, '验收过期操作')`)
    const staleRejected = await run(`window.electronAPI.agents.submitInteraction(${id},window.__contactFeedbackCard.id,{version:window.__contactFeedbackCard.version,actionId:'apply'}).then(()=>false,e=>String(e).includes('变化'))`)
    await finishFeedback()
    if (!staleRejected) throw new Error('Stale contact confirmation was not rejected')
    await startFeedback('constraints')
    await run("document.querySelector('[data-contact-interaction=\"'+window.__contactFeedbackCard.id+'\"] .primary').click()")
    await waitForRenderer(window, "document.querySelector('[data-contact-interaction=\"'+window.__contactFeedbackCard.id+'\"]')?.textContent.includes('已提交事项调整')")
    await finishFeedback()
    if ((await get()).topics.find(t => t.id === target.id)!.constraints !== '仅验证开发者工具，预算 200 元') throw new Error('Confirmed constraints were not saved')
    if (Number(calls) !== 3) throw new Error('Opening the chat toolbar unexpectedly started model work')
    researching = true
    const budgetSettings = (await get()).settings
    await run(`window.electronAPI.agents.savePreferences(${id}, ${JSON.stringify({ ...budgetSettings, dailyCalls: 16 })})`)
    await run("document.querySelector('[data-contact-work-tab=\"work\"]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-work-sheet [data-agent-search-key]'))")
    await run("document.querySelector('[data-contact-dialog-tab=settings]').click()")
    await fill('[data-agent-search-key]', 'search-smoke-secret')
    await run("document.querySelector('[data-agent-search-key-save]').click()")
    await waitForRenderer(window, "document.querySelector('[data-agent-search-key]')?.placeholder.includes('已配置')")
    await run("document.querySelector('[data-agent-search-enabled]').click()")
    await settingsIdle()
    const researchBefore = await get(), researchTopic = researchBefore.topics.find(t => t.id === target.id)!
    if (!researchBefore.settings.searchEnabled) throw new Error('Autonomous search setting was not saved')
    await run(`window.electronAPI.agents.topicStatus(${id}, ${JSON.stringify(target.id)}, ${researchTopic.revision}, 'planned', '补查团队定价')`)
    await run(`window.electronAPI.agents.run(${id}, ${JSON.stringify(target.id)})`)
    const discovered = await waitStatus('completed')
    if (researchCalls !== 2 || discovered.reports[0].evidence[0].url !== 'https://chouyu-agent-smoke.invalid/search-evidence') throw new Error('Autonomous search did not read discovered original evidence')
    const savedResearch = await run(`window.electronAPI.agents.delivery(${id}, ${JSON.stringify(target.id)})`)
    if (!savedResearch?.sections.some((section: { body: string }) => section.body.includes('团队收费说明'))) throw new Error('The research fixture did not save its explicit substantive delivery')
    await restartAgentsForSmoke()
    await run(`window.electronAPI.agents.run(${id}, ${JSON.stringify(target.id)})`)
    const unchanged = await waitStatus('completed')
    if (Number(researchCalls) !== 3 || unchanged.reports.length !== discovered.reports.length || unchanged.searchesToday !== 2 || unchanged.nextAt < Date.now() + 359 * 60000) throw new Error('Unchanged evidence repeated analysis or lost search accounting/backoff')
    if ((await run(`window.electronAPI.agents.delivery(${id}, ${JSON.stringify(target.id)})`))?.version !== savedResearch.version) throw new Error('Restart lost the saved research delivery')
    console.log('CHOUYU_RESEARCH_DELIVERY_PERSISTED', { version: savedResearch.version, sections: savedResearch.sections.length })
    await run("document.querySelector('[data-contact-dialog-tab=\"history\"]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet .agent-history button')?.textContent.includes('资料没有变化')")
    await run("document.querySelector('.contact-work-sheet .agent-history button').click()")
    await waitForRenderer(window, "document.querySelector('.agent-research-record')?.textContent.includes('团队 免费 替代品') && document.querySelector('.agent-research-record')?.textContent.includes('资料未变')")
    await run("document.querySelector('.agent-research-record').parentElement.open=true")
    if (directory) {
      await run("document.querySelector('[aria-label=\"最大化窗口\"]')?.click()")
      for (const width of [1024, 375]) {
        window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height: 900 }, scale: 1 })
        await waitForRenderer(window, `innerWidth === ${width}`)
        await run("window.dispatchEvent(new Event('resize')); document.querySelector('.agent-research-record').scrollIntoView({block:'center'})")
        await run('new Promise(resolve => setTimeout(resolve, 180))')
        const fits = await run(`(() => { const e=document.querySelector('.contact-work-sheet'), r=e.getBoundingClientRect(); return r.x >= 0 && r.right <= ${width + 1} && e.scrollWidth <= e.clientWidth + 1 })()`)
        if (!fits) throw new Error('Research record overflows')
        writeFileSync(join(directory, `agent-research-${width}.png`), (await window.webContents.capturePage({ x: 0, y: 0, width, height: 900 }, { stayHidden: true, stayAwake: true })).toPNG())
      }
      window.webContents.disableDeviceEmulation()
    }
    await run("document.querySelector('[data-contact-dialog-tab=\"work\"]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet[open]')?.getAttribute('data-view') === 'work'")
    // Background research must not switch the task the user is reading. Select
    // the researched task explicitly before checking its saved delivery.
    const researchedCard = `.contact-work-sheet[open] [data-topic-id="${target.id}"]`
    await waitForRenderer(window, `document.querySelector(${JSON.stringify(researchedCard)})?.disabled === false`)
    await run(`document.querySelector(${JSON.stringify(researchedCard)}).click()`)
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet[open] [data-topic-current]')?.dataset.topicCurrent === ${JSON.stringify(target.id)}`)
    await run("document.querySelector('.contact-work-sheet[open] .topic-content-tabs [id$=delivery]').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet[open] .contact-delivery')?.clientWidth > 0 && Boolean(document.querySelector('.contact-work-sheet[open] [data-delivery-revise]'))")
    const beforeRevision = await run(`window.electronAPI.agents.delivery(${id}, ${JSON.stringify(target.id)})`)
    revisedSectionId = beforeRevision.sections[0].id; revisingDelivery = true
    // This scenario revises saved source text. The default reading presentation
    // loads asynchronously; select the source explicitly before citing it.
    await waitForRenderer(window, "Boolean([...document.querySelectorAll('.contact-work-sheet[open] [data-result-design-view] button')].find(b => b.textContent === '原文'))")
    await run("[...document.querySelectorAll('.contact-work-sheet[open] [data-result-design-view] button')].find(b => b.textContent === '原文').click()")
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet[open] .delivery-reader')?.getClientRects().length > 0")
    await run("document.querySelector('.contact-work-sheet[open] [data-delivery-revise]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-contact-revision-dialog][open]'))")
    await fill('[data-delivery-feedback]', '明确指出团队付费仍缺乏证据')
    await waitForRenderer(window, "document.querySelector('[data-delivery-submit]')?.disabled === false")
    await run("document.querySelector('[data-delivery-submit]').click()")
    await waitForRenderer(window, 'Boolean(document.querySelector(".contact-work-sheet[open] [data-delivery-latest]"))', 20000)
    await run('document.querySelector(".contact-work-sheet[open] [data-delivery-latest]").click()')
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet[open] .contact-delivery')?.dataset.deliveryVersion === '${beforeRevision.version + 1}'`, 20000)
    await waitForRenderer(window, "document.querySelector('.contact-work-sheet[open] .delivery-reader')?.textContent.includes('已按修改意见补充局限')")
    await run("document.querySelector('.contact-work-sheet[open] [data-delivery-prev]').click()")
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet[open] .contact-delivery')?.dataset.deliveryVersion === '${beforeRevision.version}'`)
    if (await run("document.querySelector('.contact-work-sheet[open] .delivery-reader')?.textContent.includes('已按修改意见补充局限')")) throw new Error('Old artifact version was overwritten')
    await run("document.querySelector('.contact-work-sheet[open] [data-delivery-next]').click()")
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet[open] .contact-delivery')?.dataset.deliveryVersion === '${beforeRevision.version + 1}'`)
    await run(`window.electronAPI.agents.pause(${id})`)
    const beforeCreate = (await get()).topics.length
    scenario = 'assign'
    await run("document.querySelector('[data-topic-create]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-task-description]'))")
    await fill('[data-task-description]', '帮我研究一个新的独立方向')
    await run('new Promise(resolve => setTimeout(resolve, 180))')
    if (!await run("(() => { const r=document.querySelector('.contact-task-dialog').getBoundingClientRect(); return Math.abs(r.left+r.width/2-innerWidth/2)<2 && Math.abs(r.top+r.height/2-innerHeight/2)<2 })()")) throw new Error('Task dialog is not centered')
    if (directory) writeFileSync(join(directory, 'task-create-dialog.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
    await run("document.querySelector('[data-task-dialog-submit]').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-task-dialog')")
    await waitStatus('waiting')
    const newTaskId = (await get()).focusTopicId
    await run("document.querySelector('.contact-work-sheet[open] .topic-content-tabs [id$=stages]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-initial-plan]'))")
    if (!await run("document.querySelector('[data-initial-plan]').textContent.includes('核对团队需求并交付分析')")) throw new Error('Initial task plan is missing before the first deliverable')
    await run(`window.electronAPI.agents.pause(${id})`)
    await waitForRenderer(window, `document.querySelector('.contact-work-sheet[open] [data-topic-id="${newTaskId}"]')?.textContent.includes('已暂停')`)
    await run("document.querySelector('.contact-work-sheet[open] [data-topic-settings]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-task-dialog:modal [data-task-description]'))")
    if (await run("document.querySelectorAll('.contact-task-dialog input, .contact-task-dialog textarea, .contact-task-dialog select').length !== 1")) throw new Error('Task editing must have exactly one description field')
    await fill('[data-task-description]', '核对团队需求并交付分析，重点说明成本与实施步骤')
    await run("document.querySelector('[data-task-dialog-submit]').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-task-dialog')")
    await waitForRenderer(window, `window.electronAPI.agents.get(${id}).then(data => data.topics.find(t => t.id === ${JSON.stringify(newTaskId)})?.goal === '核对团队需求并交付分析，重点说明成本与实施步骤')`)
    await waitForRenderer(window, `document.querySelector('[data-task-menu="${newTaskId}"]')?.disabled === false`)
    await run(`document.querySelector('[data-task-menu="${newTaskId}"]').click()`)
    await waitForRenderer(window, "Boolean(document.querySelector('[data-task-delete]'))")
    await run('new Promise(resolve => setTimeout(resolve, 180))')
    if (directory) writeFileSync(join(directory, 'task-card-menu.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
    await run("document.querySelector('[data-task-delete]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('.contact-task-dialog[open]'))")
    await run("document.querySelector('[data-task-dialog-submit]').click()")
    await waitForRenderer(window, `!document.querySelector('[data-topic-id="${newTaskId}"]') && !document.querySelector('.contact-task-dialog')`)
    if ((await get()).topics.length !== beforeCreate) throw new Error('Single-task deletion affected other tasks')
    // Receiving another task must work even when today's capacity is exhausted.
    const beforeQueue = await get()
    await run(`window.electronAPI.agents.savePreferences(${id}, ${JSON.stringify({ ...beforeQueue.settings, enabled: false, dailyCalls: 2 })})`)
    await run("document.querySelector('[data-topic-create]').click()")
    await waitForRenderer(window, "Boolean(document.querySelector('[data-task-description]'))")
    await fill('[data-task-description]', '排队验收：明日继续核对资料')
    await run("document.querySelector('[data-task-dialog-submit]').click()")
    await waitForRenderer(window, "!document.querySelector('.contact-task-dialog') && document.querySelector('[data-topic-overview]')?.textContent.includes('等待调整额度')")
    await run("[...document.querySelectorAll('.contact-work-sheet[open] [data-topic-overview] button')].find(button => button.textContent === '调整工作额度').click()")
    await waitForRenderer(window, "document.querySelector('[data-contact-dialog-tab=settings]')?.getAttribute('aria-selected') === 'true' || document.querySelector('.contact-work-sheet .work-settings-flat')?.getClientRects().length > 0")
    await run("document.querySelector('[data-contact-dialog-tab=work]').click()")
    const queuedData = await get(), queuedId = queuedData.queuedTopicIds?.[0]
    if (!queuedId || queuedData.callsToday !== beforeQueue.callsToday || queuedData.runs.some(r => r.topicId === queuedId)) throw new Error('Queued task consumed calls or lost its pending state')
    if (directory) {
      for (const theme of ['light', 'dark']) {
        saveConfig({ theme: theme as 'light' | 'dark' }); window.webContents.send('config:changed', getConfig())
        await run(`document.documentElement.dataset.theme='${theme}'`)
        for (const width of [375, 1024]) {
          window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height: 900 }, viewPosition: { x: 0, y: 0 }, viewSize: { width, height: 900 }, deviceScaleFactor: 1, scale: 1 })
          await run("window.dispatchEvent(new Event('resize')); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
          await run('new Promise(resolve => setTimeout(resolve, 200))')
          if (!await run("(() => { const action=document.querySelector('.topic-floating-action').getBoundingClientRect(), heading=document.querySelector('.topic-content-header').getBoundingClientRect(); return action.bottom<=heading.bottom && Array.from(document.querySelectorAll('.topic-floating-action button')).every(button => button.getBoundingClientRect().height<90) })()")) throw new Error('Queue actions overlap the task or wrap vertically')
          writeFileSync(join(directory, `contact-queue-${theme}-${width}.png`), (await window.webContents.capturePage({ x: 0, y: 0, width, height: 900 }, { stayHidden: true, stayAwake: true })).toPNG())
        }
      }
      window.webContents.disableDeviceEmulation()
    }
    await run("document.querySelector('[data-topic-pause]').click()")
    await waitForRenderer(window, "document.querySelector('[data-topic-overview]')?.textContent.includes('已暂停')")
    if ((await get()).queuedTopicIds?.includes(queuedId)) throw new Error('Paused task remained in the queue')
    console.log('CHOUYU_SMOKE_CONTACT_QUEUE_PASSED acceptedWithoutCapacity=true noCalls=true pause=true stableSelection=true')
    await runContactInteractionsSmoke(window)
    await runContactChatChangeSmoke(window)
    await runContactConversationSmoke(window)
    console.log('CHOUYU_SMOKE_AGENTS_PASSED utilityProcess=true restart=true calls=3 feedbackRevisionCalls=1 researchCalls=5 isolatedMemory=true evidence=true chatToolbar=true topics=true notices=true deepLinks=true confirmedFeedback=true autonomousResearch=true unchangedBackoff=true deliverableVersions=true export=true revisionForm=true')
  } catch (error) {
    console.error('CHOUYU_AGENT_SMOKE_ERROR', error)
    console.error('CHOUYU_AGENT_VIEW_STATE', await run(`JSON.stringify({page:document.querySelector('.chat-panel')?.dataset.workspacePage,hidden:document.hidden,tabs:[...document.querySelectorAll('[data-agent-tab][aria-pressed=true]')].map(el=>({tab:el.dataset.agentTab,visible:!!el.getClientRects().length})),analytics:[...document.querySelectorAll('.contact-analytics')].map(el=>({visible:!!el.getClientRects().length,text:el.innerText.slice(0,800)}))})`))
    console.error('CHOUYU_AGENT_UI', await run("(document.querySelector('.contact-work-sheet') || document.querySelector('.contacts-detail'))?.textContent.slice(0, 5000)"))
    console.error('CHOUYU_AGENT_SURFACES', JSON.stringify(await run(`Array.from(document.querySelectorAll('.contact-work-sheet')).map(sheet => ({
      open: sheet.open, view: sheet.dataset.view,
      tasks: Array.from(sheet.querySelectorAll('.topic-content-tabs [role=tab]')).map(tab => ({ id: tab.id, selected: tab.getAttribute('aria-selected') })),
      current: sheet.querySelector('[data-topic-current]')?.dataset.topicCurrent,
      deliveries: Array.from(sheet.querySelectorAll('.contact-delivery')).map(el => ({ width: el.clientWidth, text: el.innerText.slice(0, 500), ancestors: Array.from((function*(node) { while(node && node !== sheet) { yield node; node=node.parentElement; } })(el)).map(node => ({tag:node.tagName,hidden:node.hidden,display:getComputedStyle(node).display,width:node.clientWidth})) }))
    }))`)))
    throw error
  } finally {
    if (window.webContents.debugger.isAttached()) window.webContents.debugger.detach()
    window.webContents.disableDeviceEmulation()
    await run("document.querySelector('[data-contacts-close]')?.click(); document.querySelector('[aria-label=\"关闭面板\"]')?.click()")
    await waitForRenderer(window, "!document.querySelector('.chat-panel') || getComputedStyle(document.querySelector('.chat-panel')).display === 'none'")
    await run('window.electronAPI.db.getSessionWorkspace()')
    saveConfig(original); window.webContents.send('config:changed', getConfig()); selectChatSession(session); flushDatabase()
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
  }
}
