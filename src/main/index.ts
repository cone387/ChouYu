import { app, BrowserWindow, screen, shell, globalShortcut, dialog } from 'electron'
import { join } from 'path'
import { StorageQuitGuard } from './storage/quit-guard'
import { recoverHarnessModules } from './harness/service'
import { closeChatHarness, disposeIpcHandlers, registerIpcHandlers } from './ipc'
import { initializeReminders, closeReminders } from './reminders'
import { initializeJournal, closeJournal } from './journal'
import { initializeAssistantRoutines, closeAssistantRoutines } from './assistant-routines'
import { initializeAgents, closeAgents, startIdeaLab } from './agents'
import { initializeUsage, closeUsage } from './usage'
import { initializeTasks, closeTasks, stopTaskScheduling } from './tasks'
import { closeTray, setTrayUnread, setupTray } from './tray'
import { registerHotkey } from './hotkey'
import { initDatabase, getState, setState, getConfig, flushDatabase, closeDatabase, getStorageStatus, getAssistantUnreadCount, getAssistantUnreadPreview } from './database'
import { initAutoUpdater, cancelPendingUpdateInstall, hasPendingUpdateInstall, installPendingUpdate } from './updater'
import { pluginRegistry } from './plugins/registry'
import { closeMcpService } from './mcp'
import { registerPluginTools } from './tools/plugin-tools'
import { closeMemory, initializeMemory } from './memory/service'
import { setClipboardWatcherEnabled, stopClipboardWatcher } from './clipboard'
import { registerBuiltInCapabilities } from './capabilities/builtins'
import { attachMainWindowMouseEvents } from './mouse-events'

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
    mainWindow.webContents.once('did-finish-load', () => {
      void import('./smoke/runner')
        .then(smoke => smoke.runRendererSmokeStage(mainWindow!, isContactSoak))
        .catch(error => {
          console.error(`CHOUYU_SMOKE_FAILED stage=runtime-ui message=${error instanceof Error ? error.message : String(error)}`)
          app.exit(1)
        })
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
    try {
      const smoke = await import('./smoke/runner')
      await smoke.runStorageScaleSmoke()
      console.log('CHOUYU_SMOKE_READY storage-scale')
      app.exit(0)
    } catch (error) {
      console.error('CHOUYU_SMOKE_FAILED storage-scale', error)
      app.exit(1)
    }
    return
  }
  if (process.platform === 'win32') app.setAppUserModelId('com.chouyu.app')
  // Init database first (needed by plugins and IPC handlers)
  initDatabase()
  initializeUsage(app.getPath('userData'))
  try {
    await recoverHarnessModules()
    setState('harness:recovery-error', '')
  } catch (error) {
    setState('harness:recovery-error', error instanceof Error ? error.message : '执行记录恢复失败。')
  }
  registerBuiltInCapabilities()
  initializeMemory()
  if (isSmokeTest && !isContactSoak && process.env.CHOUYU_SMOKE_CAPTURE_ONLY !== '1' && process.env.CHOUYU_SMOKE_UPDATES_ONLY !== '1') {
    try {
      const smoke = await import('./smoke/runner')
      await smoke.runMainSmokeStage()
    } catch (error) {
      console.error(`CHOUYU_SMOKE_FAILED stage=main message=${error instanceof Error ? error.message : String(error)}`)
      app.exit(1)
      return
    }
  }

  // Register plugins and IPC channels synchronously (before window loads renderer)
  pluginRegistry.configureStateStore({ getState, setState })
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
  pluginRegistry.disposePlugins()
  void closeMcpService()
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
