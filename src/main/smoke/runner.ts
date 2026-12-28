import { app, type BrowserWindow } from 'electron'
import { contactAgentsCall } from '../agents'
import { capabilityRegistry } from '../capabilities/registry'
import { getConfig } from '../database'
import { runContactSoak } from '../evaluation/contact-soak'
import {
  createMemoryTopic,
  getMemoryInsights,
  getMemoryProvider,
  importMemories,
  listMemoryClusters,
  previewMemoryImport,
  proposeMemoryCandidate,
  runMemoryMaintenance,
  searchMemories,
  splitMemoryCluster
} from '../memory/service'
import { runAgentsSmoke } from './agents-smoke'
import { runAssistantRoutinesSmoke } from './assistant-routines-smoke'
import { runChatRuntimeSmoke } from './chat-smoke'
import { runCompanionSmoke } from './companion-smoke'
import { runContactCardLinksSmoke } from './contact-card-links-smoke'
import { runContactLiveSmoke } from './contact-live-smoke'
import { runContactPerformanceSmoke } from './contact-performance-smoke'
import { runContactReliabilitySmoke } from './contact-reliability-smoke'
import { runContactWorkbenchSmoke } from './contact-workbench-smoke'
import { runContactsSmoke } from './contacts-smoke'
import { runDashboardSmoke } from './dashboard-smoke'
import { runDshHarnessSmoke } from './dsh-harness-smoke'
import { runJournalMigrationSmoke } from './journal-migration-smoke'
import { runJournalPlaybookSmoke } from './journal-playbook-smoke'
import { runJournalProjectSmoke } from './journal-project-smoke'
import { runJournalSemanticCacheSmoke } from './journal-semantic-cache-smoke'
import { runJournalSmoke } from './journal-smoke'
import { runJournalWeeklySmoke } from './journal-weekly-smoke'
import { runMem0RuntimeSmoke } from './mem0-smoke'
import { runMem0V3Smoke } from './mem0-v3-smoke'
import { runMemoryFullDataSmoke } from './memory-full-data-smoke'
import { runMemoryPaginationSmoke } from './memory-pagination-smoke'
import { runNativeCaptureSmoke } from './native-capture-smoke'
import { runProviderProfilesUISmoke } from './provider-profiles-ui-smoke'
import { runRemindersSmoke } from './reminders-smoke'
import { runResultDesignerSmoke } from './result-designer-smoke'
import { runStorageScaleSmoke } from './storage-scale-smoke'
import { runStorageRuntimeSmoke } from './storage-smoke'
import { runTaskAssistantSmoke } from './task-assistant-smoke'
import { runTaskEditUISmoke } from './task-edit-ui-smoke'
import { runTaskRequestsSmoke } from './task-requests-smoke'
import { runTaskSchedulingUISmoke } from './task-scheduling-ui-smoke'
import { runTaskViewsUISmoke } from './task-views-ui-smoke'
import { runTasksSmoke } from './tasks-smoke'
import { runTasksUISmoke } from './tasks-ui-smoke'
import { runUpdatesSmoke } from './updates-smoke'

export { runStorageScaleSmoke }

export async function runMainSmokeStage(): Promise<void> {
  const capabilityCatalog = capabilityRegistry.list(getConfig())
  const activeMemoryEngines = capabilityCatalog.filter((item) => item.kind === 'memory-engine' && item.active)
  if (activeMemoryEngines.length !== 1 || !activeMemoryEngines.some((item) => item.id === 'chouyu-sqlite')) {
    throw new Error('Capability registry smoke test failed')
  }
  const memoryProvider = getMemoryProvider()
  memoryProvider.createActive({
    type: 'preference',
    content: '用户偏好简短回答',
    importance: 0.8,
    confidence: 1,
    sensitivity: 'normal',
    sourceSessionId: 'smoke-session'
  })
  if (memoryProvider.search('回答风格', 3).length === 0) throw new Error('Memory smoke test failed')

  const identityMemory = memoryProvider.createActive({
    type: 'person', content: '我的名字是 Smoke User', importance: 0.9, confidence: 1, sensitivity: 'normal'
  })
  const identityResults = await searchMemories('我是谁', 3)
  if (!identityResults.some((memory) => memory.id === identityMemory.id)) {
    throw new Error('Cross-session identity retrieval smoke test failed')
  }
  memoryProvider.delete(identityMemory.id)
  const invalidIdentity = memoryProvider.createActive({
    type: 'person', content: '我的名字是什么', importance: 0.8, confidence: 0.9, sensitivity: 'normal'
  })
  if (!runMemoryMaintenance().archivedIds.includes(invalidIdentity.id)) {
    throw new Error('Invalid identity cleanup smoke test failed')
  }

  const oldMemory = memoryProvider.createActive({
    type: 'fact',
    content: '我的显示器是 4K',
    importance: 0.8,
    confidence: 1,
    sensitivity: 'normal'
  })
  const candidate = proposeMemoryCandidate({
    type: 'fact',
    content: '我的显示器是 5K',
    importance: 0.8,
    confidence: 1,
    sensitivity: 'normal'
  })
  if (!candidate?.conflicts?.length) throw new Error('Memory conflict smoke test failed')
  let approvalBlocked = false
  try {
    memoryProvider.approve(candidate.id)
  } catch {
    approvalBlocked = true
  }
  if (!approvalBlocked) throw new Error('Conflicting memory was approved without a decision')
  const replacement = memoryProvider.resolveConflict(candidate.id, 'replace')
  if (!replacement || replacement.status !== 'active') throw new Error('Memory replacement smoke test failed')
  if (memoryProvider.list({ status: 'archived' }).every((memory) => memory.id !== oldMemory.id)) {
    throw new Error('Replaced memory was not archived')
  }
  if (memoryProvider.listRevisions(oldMemory.id)[0]?.reason !== 'replace') {
    throw new Error('Replacement revision was not saved')
  }
  memoryProvider.update(replacement.id, { content: '我的显示器是 6K' })
  const revision = memoryProvider.listRevisions(replacement.id)[0]
  if (!revision || memoryProvider.restoreRevision(replacement.id, revision.id).content !== '我的显示器是 5K') {
    throw new Error('Memory revision restore smoke test failed')
  }

  const helpful = memoryProvider.recordFeedback(replacement.id, 'smoke-answer', 'helpful')
  const duplicateHelpful = memoryProvider.recordFeedback(replacement.id, 'smoke-answer', 'helpful')
  const correctedFeedback = memoryProvider.recordFeedback(replacement.id, 'smoke-answer', 'unhelpful')
  if (helpful.helpfulCount !== 1 || duplicateHelpful.helpfulCount !== 1 || correctedFeedback.helpfulCount !== 0 || correctedFeedback.unhelpfulCount !== 1) {
    throw new Error('Memory feedback smoke test failed')
  }

  const expiring = memoryProvider.createActive({
    type: 'fact', content: '临时 smoke 记忆', importance: 0.4, confidence: 1, sensitivity: 'normal', expiresAt: Date.now() - 1
  })
  if (!memoryProvider.expireDue().includes(expiring.id) || memoryProvider.list({ status: 'archived' }).find((memory) => memory.id === expiring.id)?.archivedReason !== 'expired') {
    throw new Error('Memory expiration smoke test failed')
  }

  const cleanup = memoryProvider.createActive({
    type: 'fact', content: '低价值 smoke 记忆', importance: 0.1, confidence: 1, sensitivity: 'normal'
  })
  if (!memoryProvider.cleanupCandidates().some((memory) => memory.id === cleanup.id)) {
    throw new Error('Memory cleanup preview smoke test failed')
  }
  if (!memoryProvider.archiveMany([cleanup.id], 'cleanup').includes(cleanup.id)) {
    throw new Error('Memory bulk archive smoke test failed')
  }

  for (let index = 0; index < 49; index += 1) {
    memoryProvider.createActive({ type: 'fact', content: `容量 smoke 记忆 ${index}`, importance: 0.5, confidence: 1, sensitivity: 'normal' })
  }
  if (memoryProvider.enforceCapacity(50).length !== 1 || memoryProvider.stats().active !== 50) {
    throw new Error('Memory capacity smoke test failed')
  }
  const smokeClusters = listMemoryClusters()
  const compressedMemories = await searchMemories('容量 smoke', 6)
  if (!smokeClusters.some((cluster) => cluster.memoryIds.length > 2)) {
    throw new Error('Memory clustering smoke test failed')
  }
  if (!compressedMemories.some((memory) => (memory.compressedCount || 0) > 2 && (memory.sourceMemoryIds?.length || 0) > 2)) {
    throw new Error('Memory compression smoke test failed')
  }

  const manualLeft = memoryProvider.createActive({ type: 'project', content: '人工主题来源 Alpha', importance: 0.7, confidence: 1, sensitivity: 'normal' })
  const manualRight = memoryProvider.createActive({ type: 'project', content: '人工主题来源 Beta', importance: 0.7, confidence: 1, sensitivity: 'normal' })
  const manualTopic = createMemoryTopic('Smoke 人工主题', [manualLeft.id, manualRight.id])
  if (!manualTopic.manual || manualTopic.memoryIds.length !== 2) throw new Error('Manual memory topic smoke test failed')
  splitMemoryCluster(manualTopic.id, manualTopic.memoryIds, true)
  if (listMemoryClusters().some((cluster) => cluster.id === manualTopic.id)) {
    throw new Error('Memory topic split smoke test failed')
  }

  const importPreview = previewMemoryImport({ memories: [
    { type: 'fact', content: '导入 smoke 事实', importance: 0.7, confidence: 1 },
    { type: 'fact', content: '我的显示器是 5K', importance: 0.7, confidence: 1 },
    { type: 'fact', content: '我的显示器是 8K', importance: 0.7, confidence: 1 }
  ] })
  if (!importPreview.items.some((item) => item.status === 'new') || !importPreview.items.some((item) => item.status === 'duplicate') || !importPreview.items.some((item) => item.status === 'conflict')) {
    throw new Error('Memory import preview smoke test failed')
  }
  const importResult = await importMemories(importPreview.items.map((item) => ({ item, action: item.status === 'new' ? 'add' : item.status === 'conflict' ? 'replace' : 'skip' })))
  if (importResult.added !== 1 || importResult.replaced !== 1 || importResult.skipped !== 1) {
    throw new Error('Memory import commit smoke test failed')
  }
  const insights = getMemoryInsights()
  if (insights.byType.length !== 5 || insights.createdByWeek.length !== 8) {
    throw new Error('Memory insights smoke test failed')
  }

  await runMem0RuntimeSmoke()
  runMemoryPaginationSmoke()
  await runMemoryFullDataSmoke()
  await runMem0V3Smoke()
  runJournalProjectSmoke()
  runJournalPlaybookSmoke()
  runJournalWeeklySmoke()
  runJournalSemanticCacheSmoke()
  await runJournalMigrationSmoke()
  await runTasksSmoke()
}

export async function runRendererSmokeStage(mainWindow: BrowserWindow, isContactSoak: boolean): Promise<void> {
  // Hidden Windows windows can stop producing animation frames even with
  // backgroundThrottling disabled. Keep the isolated test compositor awake
  // without showing a window or replacing requestAnimationFrame with timers.
  let painting = true
  let paintTimer: ReturnType<typeof setTimeout> | undefined
  const paint = async () => {
    if (!painting || mainWindow.isDestroyed()) return
    try { await mainWindow.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }) }
    catch (error) { if (painting) console.error('CHOUYU_SMOKE_PAINT_ERROR', error) }
    if (painting) paintTimer = setTimeout(() => { void paint() }, 50)
  }
  if (!isContactSoak) void paint()

  const stage = async (name: string, run: () => Promise<void>) => {
    const started = Date.now()
    console.log(`CHOUYU_SMOKE_STAGE_START name=${name}`)
    await run()
    console.log(`CHOUYU_SMOKE_STAGE_PASSED name=${name} durationMs=${Date.now() - started}`)
  }

  try {
    // These suites exercise author/assistant behavior with text-only provider fixtures.
    // The dedicated designer suite separately validates automatic visual execution.
    if (process.env.CHOUYU_SMOKE_RESULT_DESIGNER_ONLY !== '1' && process.env.CHOUYU_SMOKE_CONTACT_LIVE !== '1' && !isContactSoak) {
      const designer = await contactAgentsCall('result-designer', 'get')
      await contactAgentsCall('result-designer', 'save', [{ ...designer.settings, enabled: false }, designer.revision])
    }
    if (process.env.CHOUYU_SMOKE_UPDATES_ONLY === '1') {
      await stage('updates', () => runUpdatesSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_CONTACT_WORKBENCH === '1') {
      await stage('contact-workbench', () => runContactWorkbenchSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_TASK_REQUESTS === '1') {
      await stage('task-requests', () => runTaskRequestsSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_CONTACT_RELIABILITY === '1') {
      await stage('contact-reliability', () => runContactReliabilitySmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_DSH === '1') {
      await stage('dsh-harness', () => runDshHarnessSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_CONTACT_LIVE === '1') {
      await stage('contact-live', () => runContactLiveSmoke(mainWindow))
    } else if (isContactSoak) {
      await runContactSoak(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_CONTACT_CARD_LINKS_ONLY === '1') {
      await runContactCardLinksSmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_CONTACT_PERFORMANCE_ONLY === '1') {
      await runContactPerformanceSmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_CAPTURE_ONLY === '1') {
      await runNativeCaptureSmoke()
    } else if (process.env.CHOUYU_SMOKE_COMPANION_ONLY === '1') {
      await stage('companion', () => runCompanionSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_ASSISTANT_ROUTINES_ONLY === '1') {
      await stage('assistant-routines', () => runAssistantRoutinesSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_REMINDERS_ONLY === '1') {
      await stage('reminders', () => runRemindersSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_RESULT_DESIGNER_ONLY === '1') {
      await runResultDesignerSmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_DASHBOARD_ONLY === '1') {
      await runDashboardSmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_AGENTS_ONLY === '1') {
      await runAgentsSmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_CONTACTS_ONLY === '1' || process.env.CHOUYU_SMOKE_CONTACT_EXPERIENCE_ONLY === '1') {
      await runContactsSmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_TASK_ASSISTANT_ONLY === '1') {
      await runTaskAssistantSmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_TASK_EDIT_ONLY === '1') {
      await runTaskEditUISmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_TASK_VIEWS_ONLY === '1') {
      await runTaskViewsUISmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_TASK_SCHEDULING_ONLY === '1') {
      await runTaskSchedulingUISmoke(mainWindow)
    } else if (process.env.CHOUYU_SMOKE_JOURNAL_ONLY === '1') {
      await stage('journal', () => runJournalSmoke(mainWindow))
    } else if (process.env.CHOUYU_SMOKE_NAVIGATION_ONLY === '1' || process.env.CHOUYU_SMOKE_CHAT_ONLY === '1') {
      await stage('chat', () => runChatRuntimeSmoke(mainWindow))
    } else {
      await stage('storage', () => runStorageRuntimeSmoke(mainWindow))
      await stage('contacts', () => runContactsSmoke(mainWindow))
      await stage('tasks', () => runTasksUISmoke(mainWindow))
      await stage('providers', () => runProviderProfilesUISmoke(mainWindow))
      await stage('chat', () => runChatRuntimeSmoke(mainWindow))
      await stage('journal', () => runJournalSmoke(mainWindow))
      await stage('task-assistant', () => runTaskAssistantSmoke(mainWindow))
      await stage('agents', () => runAgentsSmoke(mainWindow))
      await stage('reminders', () => runRemindersSmoke(mainWindow))
    }
    if (process.env.CHOUYU_SMOKE_SHUTDOWN === '1') {
      const title = `退出保存验收 ${Date.now()}`
      const saved = await contactAgentsCall('result-designer', 'createTopic', [{ title, goal: '仅保存，不执行', constraints: '' }])
      const topic = saved.topics.find(item => item.title === title)
      if (!topic) throw new Error('退出验收修改未保存。')
      console.log(`CHOUYU_SHUTDOWN_EVIDENCE topicId=${topic.id}`)
    }
    console.log(`CHOUYU_SMOKE_READY version=${app.getVersion()} packaged=${app.isPackaged}`)
    setTimeout(() => app.quit(), 300)
  } catch (error) {
    console.error(`CHOUYU_SMOKE_FAILED stage=runtime-ui message=${error instanceof Error ? error.message : String(error)}`)
    app.exit(1)
  } finally {
    painting = false
    if (paintTimer) clearTimeout(paintTimer)
  }
}
