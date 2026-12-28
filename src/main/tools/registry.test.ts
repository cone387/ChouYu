import { describe, expect, it, vi } from 'vitest'

const { clipboardMock, desktopCapturerMock, dialogMock } = vi.hoisted(() => ({
  clipboardMock: {
    readText: vi.fn(async () => 'copied text'),
    writeText: vi.fn(async () => {})
  },
  desktopCapturerMock: {
    getSources: vi.fn(async () => [
      { id: 'window:1', name: 'ChouYu' },
      { id: 'window:2', name: 'VS Code' },
      { id: 'window:3', name: 'VS Code' }
    ])
  },
  dialogMock: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] }))
  }
}))

vi.mock('electron', () => ({
  app: { getName: () => 'ChouYu' },
  BrowserWindow: class {},
  clipboard: clipboardMock,
  desktopCapturer: desktopCapturerMock,
  dialog: dialogMock
}))

import type { BrowserWindow } from 'electron'
import {
  executeRegisteredTool,
  getRegisteredTool,
  getToolDefinitions,
  prepareRegisteredTool,
  registerTool
} from './registry'

const fakeWindow = {} as BrowserWindow

describe('main/tools/registry', () => {
  it('exposes builtin tools without runtime handler functions', () => {
    const defs = getToolDefinitions()
    expect(defs.some(d => d.name === 'get_current_time')).toBe(true)
    const timeTool = getRegisteredTool('get_current_time')
    expect(timeTool).not.toBeNull()
    expect(Object.prototype.hasOwnProperty.call(timeTool, 'execute')).toBe(false)
    expect(getRegisteredTool('does_not_exist')).toBeNull()
  })

  it('executes get_current_time with valid and fallback time zones', async () => {
    const shanghai = await executeRegisteredTool('get_current_time', { timeZone: 'Asia/Shanghai' }, fakeWindow)
    expect(JSON.parse(shanghai.content).timeZone).toBe('Asia/Shanghai')

    const fallback = await executeRegisteredTool('get_current_time', { timeZone: 'Invalid/Zone_Name' }, fakeWindow)
    expect(JSON.parse(fallback.content).timeZone).toBeTruthy()
  })

  it('executes clipboard and window listing tools with filtering', async () => {
    const readRes = await executeRegisteredTool('read_clipboard', {}, fakeWindow)
    expect(readRes.content).toBe('copied text')

    const writeRes = await executeRegisteredTool('write_clipboard', { text: 'hello' }, fakeWindow)
    expect(clipboardMock.writeText).toHaveBeenCalledWith('hello')
    expect(writeRes.summary).toContain('5')

    const windows = await executeRegisteredTool('list_open_windows', {}, fakeWindow)
    expect(JSON.parse(windows.content)).toEqual(['VS Code'])

    const fileRes = await executeRegisteredTool('choose_text_file', {}, fakeWindow)
    expect(fileRes.content).toContain('取消')
  })

  it('enforces tool name constraints, duplicate guards, and argument validation', () => {
    expect(() => registerTool({
      name: 'Bad-Name',
      displayName: 'Bad',
      description: 'bad',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      risk: 'safe',
      requiresConfirmation: false,
      source: 'builtin',
      execute: () => ({ content: '', summary: '' })
    })).toThrow(/Invalid tool name/)

    expect(() => registerTool({
      name: 'get_current_time',
      displayName: 'Dup',
      description: 'dup',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      risk: 'safe',
      requiresConfirmation: false,
      source: 'builtin',
      execute: () => ({ content: '', summary: '' })
    })).toThrow(/already registered/)

    expect(() => prepareRegisteredTool('unknown_tool', {}, fakeWindow)).toThrow(/未知工具/)
    expect(() => prepareRegisteredTool('write_clipboard', {}, fakeWindow)).toThrow()
  })
})
