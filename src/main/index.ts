import { runDshHarnessSmoke } from './smoke/dsh-harness-smoke'
import { runUpdatesSmoke } from './smoke/updates-smoke'
import { runContactWorkbenchSmoke } from './smoke/contact-workbench-smoke'
import { runContactReliabilitySmoke } from './smoke/contact-reliability-smoke'
import { runTaskRequestsSmoke } from './smoke/task-requests-smoke'
import { runStorageScaleSmoke } from './smoke/storage-scale-smoke'
import { StorageQuitGuard } from './storage/quit-guard'
import { recoverHarnessModules } from './harness/service'
import { closeChatHarness, disposeIpcHandlers } from './ipc'
import { runContactSoak } from './evaluation/contact-soak'
import { runContactCardLinksSmoke } from './smoke/contact-card-links-smoke'
import { runContactPerformanceSmoke } from './smoke/contact-performance-smoke'
import { runResultDesignerSmoke } from './smoke/result-designer-smoke'
import { runRemindersSmoke } from './smoke/reminders-smoke'
import { runAssistantRoutinesSmoke } from './smoke/assistant-routines-smoke'
import { runCompanionSmoke } from './smoke/companion-smoke'
import { initializeReminders, closeReminders } from './reminders'
import { runJournalMigrationSmoke } from './smoke/journal-migration-smoke'
import { runMemoryFullDataSmoke } from './smoke/memory-full-data-smoke'
import { runJournalSemanticCacheSmoke } from './smoke/journal-semantic-cache-smoke'
import { runJournalWeeklySmoke } from './smoke/journal-weekly-smoke'
import { app, BrowserWindow, screen, shell, globalShortcut, dialog } from 'electron'
import { join } from 'path'
import { registerIpcHandlers } from './ipc'
import { initializeJournal, closeJournal } from './journal'
import { initializeAssistantRoutines, closeAssistantRoutines } from './assistant-routines'
import { initializeAgents, closeAgents, startIdeaLab, contactAgentsCall } from './agents'
import { initializeUsage, closeUsage } from './usage'
import { initializeTasks, closeTasks, stopTaskScheduling } from './tasks'
import { runTasksSmoke } from './smoke/tasks-smoke'
import { runTaskAssistantSmoke } from './smoke/task-assistant-smoke'
import { runAgentsSmoke } from './smoke/agents-smoke'
import { runTasksUISmoke } from './smoke/tasks-ui-smoke'
import { runTaskEditUISmoke } from './smoke/task-edit-ui-smoke'
import { runTaskViewsUISmoke } from './smoke/task-views-ui-smoke'
import { runTaskSchedulingUISmoke } from './smoke/task-scheduling-ui-smoke'
import { closeTray, setTrayUnread, setupTray } from './tray'
import { registerHotkey } from './hotkey'
import { initDatabase, setState, getConfig, flushDatabase, closeDatabase, getStorageStatus, getAssistantUnreadCount, getAssistantUnreadPreview } from './database'
import { initAutoUpdater, cancelPendingUpdateInstall, hasPendingUpdateInstall, installPendingUpdate } from './updater'
import { pluginRegistry } from './plugins/registry'
import { registerPluginTools } from './tools/plugin-tools'
import { closeMemory, createMemoryTopic, getMemoryInsights, getMemoryProvider, importMemories, initializeMemory, listMemoryClusters, previewMemoryImport, proposeMemoryCandidate, runMemoryMaintenance, searchMemories, splitMemoryCluster } from './memory/service'
import { setClipboardWatcherEnabled, stopClipboardWatcher } from './clipboard'
import { registerBuiltInCapabilities } from './capabilities/builtins'
import { capabilityRegistry } from './capabilities/registry'
import { runMem0RuntimeSmoke } from './smoke/mem0-smoke'
import { runMemoryPaginationSmoke } from './smoke/memory-pagination-smoke'
import { runMem0V3Smoke } from './smoke/mem0-v3-smoke'
import { runJournalProjectSmoke } from './smoke/journal-project-smoke'
import { runJournalPlaybookSmoke } from './smoke/journal-playbook-smoke'
import { attachMainWindowMouseEvents } from './mouse-events'
import { runStorageRuntimeSmoke } from './smoke/storage-smoke'
import { runContactsSmoke } from './smoke/contacts-smoke'
import { runDashboardSmoke } from './smoke/dashboard-smoke'
import { runChatRuntimeSmoke } from './smoke/chat-smoke'
import { runContactLiveSmoke } from './smoke/contact-live-smoke'
import { runProviderProfilesUISmoke } from './smoke/provider-profiles-ui-smoke'
import { runNativeCaptureSmoke } from './smoke/native-capture-smoke'
import { runJournalSmoke } from './smoke/journal-smoke'

let mainWindow: BrowserWindow | null = null
const isSmokeTest = process.env['CHOUYU_SMOKE_TEST'] === '1'
const isContactSoak = isSmokeTest && Boolean(process.env.CHOUYU_CONTACT_SOAK_OPTIONS)
const smokeUserDataDir = process.env['CHOUYU_SMOKE_USER_DATA']

if (isSmokeTest) {
  process.on('uncaughtException', error => {
    console.error('CHOUYU_SMOKE_FAILED uncaught-main-error', error)
    app.exit(1)
  })
  if (smokeUserDataDir) app.setPath('userData', smokeUserDataDir)
  app.disableHardwareAcceleration()
}

function createWindow(): void {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize

  mainWindow = new BrowserWindow({
    width,
    height,
    x: 0,
    y: 0,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: !isSmokeTest
    }
  })

  const openExternal = (target: string): void => {
    try {
      const url = new URL(target)
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        void shell.openExternal(url.toString())
      }
    } catch {
      // Ignore malformed or unsupported URLs.
    }
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow?.webContents.getURL()) {
      event.preventDefault()
      openExternal(url)
    }
  })

  if (isSmokeTest) {
    mainWindow.webContents.on('console-message', details => {
      if (details.level === 'error') console.error(`CHOUYU_SMOKE_RENDERER_ERROR ${details.message}`)
    })
    mainWindow.webContents.once('did-finish-load', async () => {
      // Hidden Windows windows can stop producing animation frames even with
      // backgroundThrottling disabled. Keep the isolated test compositor awake
      // without showing a window or replacing requestAnimationFrame with timers.
      let painting = true
      let paintTimer: ReturnType<typeof setTimeout> | undefined
      const paint = async () => {
        if (!painting || !mainWindow || mainWindow.isDestroyed()) return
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
        if(process.env.CHOUYU_SMOKE_RESULT_DESIGNER_ONLY!=='1'&&process.env.CHOUYU_SMOKE_CONTACT_LIVE!=='1'&&!isContactSoak){
          const designer=await contactAgentsCall('result-designer','get')
          await contactAgentsCall('result-designer','save',[{...designer.settings,enabled:false},designer.revision])
        }
        if (process.env.CHOUYU_SMOKE_UPDATES_ONLY === '1') {
          await stage('updates', () => runUpdatesSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_CONTACT_WORKBENCH === '1') {
          await stage('contact-workbench', () => runContactWorkbenchSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_TASK_REQUESTS === '1') {
          await stage('task-requests', () => runTaskRequestsSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_CONTACT_RELIABILITY === '1') {
          await stage('contact-reliability', () => runContactReliabilitySmoke(mainWindow!))
        } else if(process.env.CHOUYU_SMOKE_DSH==='1'){
          await stage('dsh-harness',()=>runDshHarnessSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_CONTACT_LIVE === '1') {
          await stage('contact-live', () => runContactLiveSmoke(mainWindow!))
        } else if (isContactSoak) {
          await runContactSoak(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_CONTACT_CARD_LINKS_ONLY === '1') {
          await runContactCardLinksSmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_CONTACT_PERFORMANCE_ONLY === '1') {
          await runContactPerformanceSmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_CAPTURE_ONLY === '1') {
          await runNativeCaptureSmoke()
        } else if (process.env.CHOUYU_SMOKE_COMPANION_ONLY === '1') {
          await stage('companion', () => runCompanionSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_ASSISTANT_ROUTINES_ONLY === '1') {
          await stage('assistant-routines', () => runAssistantRoutinesSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_REMINDERS_ONLY === '1') {
          await stage('reminders', () => runRemindersSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_RESULT_DESIGNER_ONLY === '1') {
          await runResultDesignerSmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_DASHBOARD_ONLY === '1') {
          await runDashboardSmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_AGENTS_ONLY === '1') {
          await runAgentsSmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_CONTACTS_ONLY === '1' || process.env.CHOUYU_SMOKE_CONTACT_EXPERIENCE_ONLY === '1') {
          await runContactsSmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_TASK_ASSISTANT_ONLY === '1') {
          await runTaskAssistantSmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_TASK_EDIT_ONLY === '1') {
          await runTaskEditUISmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_TASK_VIEWS_ONLY === '1') {
          await runTaskViewsUISmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_TASK_SCHEDULING_ONLY === '1') {
          await runTaskSchedulingUISmoke(mainWindow!)
        } else if (process.env.CHOUYU_SMOKE_JOURNAL_ONLY === '1') {
          await stage('journal', () => runJournalSmoke(mainWindow!))
        } else if (process.env.CHOUYU_SMOKE_NAVIGATION_ONLY === '1' || process.env.CHOUYU_SMOKE_CHAT_ONLY === '1') {
          await stage('chat', () => runChatRuntimeSmoke(mainWindow!))
        } else {
          await stage('storage', () => runStorageRuntimeSmoke(mainWindow!))
          await stage('contacts', () => runContactsSmoke(mainWindow!))
          await stage('tasks', () => runTasksUISmoke(mainWindow!))
          await stage('providers', () => runProviderProfilesUISmoke(mainWindow!))
          await stage('chat', () => runChatRuntimeSmoke(mainWindow!))
          await stage('journal', () => runJournalSmoke(mainWindow!))
          await stage('task-assistant', () => runTaskAssistantSmoke(mainWindow!))
          await stage('agents', () => runAgentsSmoke(mainWindow!))
          await stage('reminders', () => runRemindersSmoke(mainWindow!))
        }
        if (process.env.CHOUYU_SMOKE_SHUTDOWN === '1') {
          const title = `退出保存验收 ${Date.now()}`
          const saved = await contactAgentsCall('result-designer', 'createTopic', [{ title, goal: '仅保存，不执行', constraints: '' }])
          const topic = saved.topics.find(topic => topic.title === title)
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
    })
    mainWindow.webContents.once('did-fail-load', (_event, errorCode, errorDescription) => {
      console.error(`CHOUYU_SMOKE_FAILED code=${errorCode} message=${errorDescription}`)
      app.exit(1)
    })
    mainWindow.webContents.once('render-process-gone', (_event, details) => {
      console.error(`CHOUYU_SMOKE_FAILED renderer=${details.reason}`)
      app.exit(1)
    })
  }

  attachMainWindowMouseEvents(mainWindow)

  // Intercept keyboard shortcuts
  mainWindow.webContents.on('before-input-event', (_event, input) => {
    // Prevent Ctrl+W from closing the window (only hide the panel)
    if (input.control && !input.shift && input.key.toLowerCase() === 'w') {
      _event.preventDefault()
      mainWindow!.webContents.send('hide-panel')
      return
    }
    // Dev tools toggle (dev mode only)
    if (!app.isPackaged && input.control && input.shift && input.key.toLowerCase() === 'i') {
      _event.preventDefault()
      if (mainWindow!.webContents.isDevToolsOpened()) {
        mainWindow!.webContents.closeDevTools()
      } else {
        mainWindow!.webContents.openDevTools({ mode: 'detach' })
      }
    }
  })

  // Show window once renderer is ready to avoid blank frame
  mainWindow.once('ready-to-show', () => {
    if (!isSmokeTest) mainWindow!.show()
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  if (isSmokeTest && process.env.CHOUYU_SMOKE_STORAGE_SCALE === '1') {
    try { await runStorageScaleSmoke(); console.log('CHOUYU_SMOKE_READY storage-scale'); app.exit(0) }
    catch (error) { console.error('CHOUYU_SMOKE_FAILED storage-scale', error); app.exit(1) }
    return
  }
  if (process.platform === 'win32') app.setAppUserModelId('com.chouyu.app')
  // Init database first (needed by plugins and IPC handlers)
  initDatabase()
  initializeUsage(app.getPath('userData'))
  try{await recoverHarnessModules();setState('harness:recovery-error','')}catch(error){setState('harness:recovery-error',error instanceof Error?error.message:'执行记录恢复失败。')}
  registerBuiltInCapabilities()
  initializeMemory()
  if (isSmokeTest && !isContactSoak && process.env.CHOUYU_SMOKE_CAPTURE_ONLY !== '1' && process.env.CHOUYU_SMOKE_UPDATES_ONLY !== '1') {
    try {
      const capabilityCatalog = capabilityRegistry.list(getConfig())
      const activeMemoryEngines = capabilityCatalog.filter((item) => item.kind === 'memory-engine' && item.active)
      if (activeMemoryEngines.length !== 1 || !activeMemoryEngines.some((item) => item.id === 'chouyu-sqlite')) throw new Error('Capability registry smoke test failed')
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
      if (!identityResults.some((memory) => memory.id === identityMemory.id)) throw new Error('Cross-session identity retrieval smoke test failed')
      memoryProvider.delete(identityMemory.id)
      const invalidIdentity = memoryProvider.createActive({
        type: 'person', content: '我的名字是什么', importance: 0.8, confidence: 0.9, sensitivity: 'normal'
      })
      if (!runMemoryMaintenance().archivedIds.includes(invalidIdentity.id)) throw new Error('Invalid identity cleanup smoke test failed')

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
      if (memoryProvider.list({ status: 'archived' }).every((memory) => memory.id !== oldMemory.id)) throw new Error('Replaced memory was not archived')
      if (memoryProvider.listRevisions(oldMemory.id)[0]?.reason !== 'replace') throw new Error('Replacement revision was not saved')
      memoryProvider.update(replacement.id, { content: '我的显示器是 6K' })
      const revision = memoryProvider.listRevisions(replacement.id)[0]
      if (!revision || memoryProvider.restoreRevision(replacement.id, revision.id).content !== '我的显示器是 5K') throw new Error('Memory revision restore smoke test failed')

      const helpful = memoryProvider.recordFeedback(replacement.id, 'smoke-answer', 'helpful')
      const duplicateHelpful = memoryProvider.recordFeedback(replacement.id, 'smoke-answer', 'helpful')
      const correctedFeedback = memoryProvider.recordFeedback(replacement.id, 'smoke-answer', 'unhelpful')
      if (helpful.helpfulCount !== 1 || duplicateHelpful.helpfulCount !== 1 || correctedFeedback.helpfulCount !== 0 || correctedFeedback.unhelpfulCount !== 1) throw new Error('Memory feedback smoke test failed')

      const expiring = memoryProvider.createActive({
        type: 'fact', content: '临时 smoke 记忆', importance: 0.4, confidence: 1, sensitivity: 'normal', expiresAt: Date.now() - 1
      })
      if (!memoryProvider.expireDue().includes(expiring.id) || memoryProvider.list({ status: 'archived' }).find((memory) => memory.id === expiring.id)?.archivedReason !== 'expired') throw new Error('Memory expiration smoke test failed')

      const cleanup = memoryProvider.createActive({
        type: 'fact', content: '低价值 smoke 记忆', importance: 0.1, confidence: 1, sensitivity: 'normal'
      })
      if (!memoryProvider.cleanupCandidates().some((memory) => memory.id === cleanup.id)) throw new Error('Memory cleanup preview smoke test failed')
      if (!memoryProvider.archiveMany([cleanup.id], 'cleanup').includes(cleanup.id)) throw new Error('Memory bulk archive smoke test failed')

      for (let index = 0; index < 49; index += 1) {
        memoryProvider.createActive({ type: 'fact', content: `容量 smoke 记忆 ${index}`, importance: 0.5, confidence: 1, sensitivity: 'normal' })
      }
      if (memoryProvider.enforceCapacity(50).length !== 1 || memoryProvider.stats().active !== 50) throw new Error('Memory capacity smoke test failed')
      const smokeClusters = listMemoryClusters()
      const compressedMemories = await searchMemories('容量 smoke', 6)
      if (!smokeClusters.some((cluster) => cluster.memoryIds.length > 2)) throw new Error('Memory clustering smoke test failed')
      if (!compressedMemories.some((memory) => (memory.compressedCount || 0) > 2 && (memory.sourceMemoryIds?.length || 0) > 2)) throw new Error('Memory compression smoke test failed')

      const manualLeft = memoryProvider.createActive({ type: 'project', content: '人工主题来源 Alpha', importance: 0.7, confidence: 1, sensitivity: 'normal' })
      const manualRight = memoryProvider.createActive({ type: 'project', content: '人工主题来源 Beta', importance: 0.7, confidence: 1, sensitivity: 'normal' })
      const manualTopic = createMemoryTopic('Smoke 人工主题', [manualLeft.id, manualRight.id])
      if (!manualTopic.manual || manualTopic.memoryIds.length !== 2) throw new Error('Manual memory topic smoke test failed')
      splitMemoryCluster(manualTopic.id, manualTopic.memoryIds, true)
      if (listMemoryClusters().some((cluster) => cluster.id === manualTopic.id)) throw new Error('Memory topic split smoke test failed')

      const importPreview = previewMemoryImport({ memories: [
        { type: 'fact', content: '导入 smoke 事实', importance: 0.7, confidence: 1 },
        { type: 'fact', content: '我的显示器是 5K', importance: 0.7, confidence: 1 },
        { type: 'fact', content: '我的显示器是 8K', importance: 0.7, confidence: 1 }
      ] })
      if (!importPreview.items.some((item) => item.status === 'new') || !importPreview.items.some((item) => item.status === 'duplicate') || !importPreview.items.some((item) => item.status === 'conflict')) throw new Error('Memory import preview smoke test failed')
      const importResult = await importMemories(importPreview.items.map((item) => ({ item, action: item.status === 'new' ? 'add' : item.status === 'conflict' ? 'replace' : 'skip' })))
      if (importResult.added !== 1 || importResult.replaced !== 1 || importResult.skipped !== 1) throw new Error('Memory import commit smoke test failed')
      const insights = getMemoryInsights()
      if (insights.byType.length !== 5 || insights.createdByWeek.length !== 8) throw new Error('Memory insights smoke test failed')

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
    } catch (error) {
      console.error(`CHOUYU_SMOKE_FAILED stage=main message=${error instanceof Error ? error.message : String(error)}`)
      app.exit(1)
      return
    }
  }

  // Register plugins and IPC channels synchronously (before window loads renderer)
  pluginRegistry.register()
  registerPluginTools()

  // Create window
  initializeJournal({ recordingDisabled: isSmokeTest, openWorkspace: () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    mainWindow.webContents.send('open-journal-panel')
  } })
  initializeTasks({
    notificationsEnabled: () => getConfig().taskNotifications !== false,
    openTasksWorkspace: taskId => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      mainWindow.webContents.send('open-tasks-panel', taskId)
    }
  })
  initializeReminders()
  initializeAgents()
  initializeAssistantRoutines()
  if (!app.isPackaged && process.argv.includes('--idea-lab')) {
    try { console.log('CHOUYU_IDEA_LAB_READY', JSON.stringify(await startIdeaLab())) }
    catch (error) { console.error('CHOUYU_IDEA_LAB_FAILED', error instanceof Error ? error.message : error) }
  }
  createWindow()

  // Register IPC handlers immediately after window creation
  registerIpcHandlers(mainWindow!)
  if (app.isPackaged && !isSmokeTest) initAutoUpdater(mainWindow!)

  // Async plugin init (network requests etc) - IPC handlers already available
  await pluginRegistry.initializePlugins()
  if (!isSmokeTest && !journalClosing) {
    setupTray(mainWindow!)
    setTrayUnread(getAssistantUnreadCount(), getAssistantUnreadPreview())
    registerHotkey(mainWindow!)
    setClipboardWatcherEnabled(mainWindow!, getConfig().clipboardWatch)
  }

  if (app.isPackaged && !isSmokeTest) {
    // Sync auto-start setting with system
    const config = getConfig()
    app.setLoginItemSettings({
      openAtLogin: config.autoStart ?? false
    })

  }
}).catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('Failed to initialize ChouYu:', error)
  if (isSmokeTest) {
    console.error(`CHOUYU_SMOKE_FAILED stage=startup message=${message}`)
    app.exit(1)
    return
  }
  try { closeTray() } catch { /* ignore */ }
  dialog.showMessageBoxSync({
    type: 'error',
    title: 'ChouYu 启动失败',
    message: '应用初始化失败，无法启动。',
    detail: message,
    buttons: ['退出'],
    defaultId: 0,
    noLink: true
  })
  app.exit(1)
})

app.on('window-all-closed', () => {
  app.quit()
})

let journalClosed = false
let journalClosing = false
const storageQuit = new StorageQuitGuard(flushDatabase, error => {
    if (isSmokeTest) return true
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      title: '还有数据尚未保存',
      message: '退出会丢失尚未保存的修改。',
      detail: error,
      buttons: ['返回并处理', '仍然退出'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    return choice !== 0
})
app.on('before-quit', (event) => {
  if (journalClosing && !journalClosed) { event.preventDefault(); return }
  if (!journalClosed && !storageQuit.mayExit()) {
    event.preventDefault()
    cancelPendingUpdateInstall()
    mainWindow?.show()
    return
  }
  if (!journalClosed) {
    event.preventDefault()
    if (!journalClosing) {
      journalClosing = true
      closeTray()
      for (const window of BrowserWindow.getAllWindows()) {
        window.hide()
        window.setEnabled(false)
      }
      const assistantClosing = closeAssistantRoutines()
      // Stop every producer before the final flush; the recovery dialog remains usable.
      stopClipboardWatcher()
      closeReminders()
      stopTaskScheduling()
      void storageQuit.finish(
        () => Promise.allSettled([assistantClosing, closeChatHarness(false).finally(() => closeAgents()), closeJournal()]),
        async error => {
          if (isSmokeTest) return 'discard'
          const { response } = await dialog.showMessageBox({
            type: 'warning', title: '退出前保存失败',
            message: '后台工作已停止，还有修改尚未保存。',
            detail: `${error}\n可处理磁盘或目录问题后重试保存。保存成功后将退出；再次打开应用即可继续使用。`,
            buttons: ['重试保存', '打开数据目录', '放弃未保存修改并退出'],
            defaultId: 0, cancelId: 0, noLink: true
          })
          if (response === 1) await shell.openPath(app.getPath('userData'))
          return response === 2 ? 'discard' : 'retry'
        }
      ).then(() => closeDatabase(Boolean(getStorageStatus().error)))
        .then(() => { journalClosed = true; app.quit() })
    }
    return
  }
  disposeIpcHandlers()
  stopClipboardWatcher()
  closeReminders()
  closeTasks()
  closeMemory()
  closeUsage()
  globalShortcut.unregisterAll()
  if (hasPendingUpdateInstall()) {
    // macOS must finish its asynchronous native updater handoff before it can quit.
    // The updater owns the next quit, which passes this branch because pending is cleared.
    event.preventDefault()
    installPendingUpdate()
  }
})

export { mainWindow }
