import { Tray, Menu, BrowserWindow, MenuItem, app, nativeImage, ipcMain } from 'electron'
import { PET_ICON_PNG_BASE64, TRANSPARENT_ICON_PNG_BASE64 } from '../shared/pet-icon'
import { TrayFlasher } from './tray-flasher'
import { setWindowMouseIgnored } from './mouse-events'
import { openJournalWorkspace, toggleJournalPause, getJournalStatus } from './journal'

let tray: Tray | null = null
let petVisibilityItem: MenuItem | null = null
let trayUnreadCount = 0
let trayUnreadPreview = ''
let trayFlasher: TrayFlasher | null = null
let updateTrayStatus: (() => void) | null = null
let journalTimer: ReturnType<typeof setInterval> | undefined

export function closeTray(): void {
  clearInterval(journalTimer)
  updateTrayStatus = null
  petVisibilityItem = null
  trayFlasher?.dispose()
  trayFlasher = null
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
}

export function setTrayPetVisible(visible: boolean): void {
  if (petVisibilityItem) petVisibilityItem.checked = visible
}

export function setTrayUnread(count: number, preview = ''): void {
  const next = Math.max(0, Math.floor(count) || 0)
  trayUnreadCount = next
  trayUnreadPreview = next > 0 ? preview : ''
  if (!tray || tray.isDestroyed()) return
  if (trayFlasher) {
    if (next > 0) trayFlasher.start()
    else trayFlasher.stop()
  }
  updateTrayStatus?.()
}

export function setupTray(mainWindow: BrowserWindow): void {
  const icon = nativeImage.createFromBuffer(Buffer.from(PET_ICON_PNG_BASE64, 'base64')).resize({ width: 16, height: 16, quality: 'best' })
  if (icon.isEmpty()) throw new Error('Tray icon failed to render')
  tray = new Tray(icon)

  const blankIcon = nativeImage.createFromBuffer(Buffer.from(TRANSPARENT_ICON_PNG_BASE64, 'base64')).resize({ width: 16, height: 16, quality: 'best' })
  const flasher = new TrayFlasher({
    showNormal: () => { if (tray && !tray.isDestroyed()) tray.setImage(icon) },
    showBlank: () => { if (tray && !tray.isDestroyed()) tray.setImage(blankIcon) }
  })
  trayFlasher = flasher

  let pendingOpen: (() => void) | null = null
  mainWindow.webContents.on('did-finish-load', () => {
    const open = pendingOpen
    pendingOpen = null
    if (tray) open?.()
  })
  const whenLoaded = (open: () => void) => {
    if (mainWindow.isDestroyed()) return
    if (mainWindow.webContents.isLoadingMainFrame()) pendingOpen = open
    else open()
  }

  const openChatPanel = () => whenLoaded(() => {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    setWindowMouseIgnored(false)
    mainWindow.focus()
    mainWindow.moveTop()
    mainWindow.webContents.send('open-chat-panel')
  })

  const openAssistantChat = () => whenLoaded(() => {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    setWindowMouseIgnored(false)
    mainWindow.focus()
    mainWindow.moveTop()
    mainWindow.webContents.send('open-assistant-chat')
  })

  const contextMenu = Menu.buildFromTemplate([
    { label: '工作日志', click: openJournalWorkspace },
    { id: 'journal-state', label: '活动记录：未开启', enabled: false },
    { id: 'journal-pause', label: '暂停活动记录', click: toggleJournalPause, enabled: false },
    {
      label: '打开工作区',
      click: openChatPanel
    },
    {
      label: '查看消息',
      click: openAssistantChat
    },
    {
      label: '显示桌面宠物',
      type: 'checkbox',
      checked: true,
      click: (item) => {
        mainWindow.webContents.send('set-pet-visible', item.checked)
      }
    },
    { type: 'separator' },
    {
      label: '设置',
      click: () => {
        mainWindow.show()
        setWindowMouseIgnored(false)
        mainWindow.webContents.send('open-settings')
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.quit()
      }
    }
  ])
  petVisibilityItem = contextMenu.items.find((item) => item.type === 'checkbox') || null
  ipcMain.removeAllListeners('pet-visibility-changed')
  ipcMain.on('pet-visibility-changed', (_event, visible: boolean) => {
    if (typeof visible === 'boolean') setTrayPetVisible(visible)
  })

  tray.setToolTip('ChouYu')
  tray.setContextMenu(contextMenu)
  const updateJournalStatus = () => {
    const status = getJournalStatus()
    if (!tray || tray.isDestroyed()) return
    const unreadTooltip = trayUnreadCount > 0
      ? `ChouYu · ${trayUnreadCount} 条未读消息${trayUnreadPreview ? `\n${trayUnreadPreview}` : ''}`.slice(0, 127).replace(/[\uD800-\uDBFF]$/, '')
      : ''
    if (!status) {
      tray.setToolTip(unreadTooltip || 'ChouYu')
      return
    }
    const text = status.state === 'error' ? '记录异常' : !status.config.enabled ? '未开启' : status.config.paused ? '已暂停' : status.state === 'locked' ? '锁屏暂停' : status.state === 'idle' ? '空闲暂停' : status.state === 'excluded' ? '当前应用不记录' : status.state === 'starting' ? '启动中' : '正在记录'
    const scope = !status.config.enabled ? '' : status.captureError ? ' · 画面异常' : status.config.captureEnabled ? ' · 活动＋画面＋OCR' : ' · 仅标题'
    contextMenu.getMenuItemById('journal-state')!.label = `活动记录：${text}${scope}`
    const pause = contextMenu.getMenuItemById('journal-pause')!
    pause.enabled = status.config.enabled
    pause.label = status.config.paused ? '继续活动记录' : '暂停活动记录'
    tray.setToolTip(unreadTooltip || `ChouYu · 活动记录${text}${scope}`)
  }
  updateTrayStatus = updateJournalStatus
  updateJournalStatus()
  if (trayUnreadCount > 0) flasher.start()
  journalTimer = setInterval(updateJournalStatus, 3000)
  app.once('will-quit', closeTray)
  const onTrayClick = () => {
    if (trayUnreadCount > 0) openAssistantChat()
    else openChatPanel()
  }
  // macOS opens the attached native menu on click; don't also raise a window.
  if (process.platform !== 'darwin') {
    tray.on('click', onTrayClick)
    tray.on('double-click', onTrayClick)
  }
}
