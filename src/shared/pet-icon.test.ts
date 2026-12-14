import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { PET_ICON_PNG_BASE64, PET_ICON_SVG } from './pet-icon'

describe('pet icon consistency', () => {
  it('uses the unified brand mark for the tray and workspace navigation', () => {
    const traySource = readFileSync(resolve(process.cwd(), 'src/main/tray.ts'), 'utf8')
    const navigationSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/Workspace/WorkspaceNav.tsx'), 'utf8')

    expect(PET_ICON_SVG).toContain('#1490ff')
    expect(PET_ICON_SVG).toContain('#ff7849')
    expect(Buffer.from(PET_ICON_PNG_BASE64, 'base64').subarray(1, 4).toString()).toBe('PNG')
    expect(traySource).toContain('PET_ICON_PNG_BASE64')
    expect(traySource).toContain('nativeImage.createFromBuffer')
    expect(traySource).toContain('icon.isEmpty()')
    expect(traySource).toContain("mainWindow.webContents.send('open-chat-panel')")
    expect(traySource).toContain('tray.on(\'click\', onTrayClick)')
    expect(traySource).toContain("mainWindow.webContents.send('open-assistant-chat')")
    expect(traySource).not.toContain('proactive-unread-changed')
    expect(traySource).toContain('mainWindow.focus()')
    expect(traySource).toContain('mainWindow.moveTop()')
    expect(navigationSource).toContain('brandMark')
    expect(navigationSource).not.toContain('PET_ICON_SVG')
  })
})
