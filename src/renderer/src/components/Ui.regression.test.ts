import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

const globalStyles = readFileSync(resolve(process.cwd(), 'src/renderer/src/styles/index.css'), 'utf8')
const panelStyles = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/ChatPanel.css'), 'utf8')
const memoryStyles = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/Settings/MemorySettingsTab.css'), 'utf8')
const workspaceStyles = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/Workspace/Workspace.css'), 'utf8')
const settingsStyles = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/Settings/Settings.css'), 'utf8')

describe('UI regression guardrails', () => {
  it('keeps the memory workspace responsive without horizontal overflow', () => {
    expect(panelStyles).toMatch(/\.memory-workspace-content\s*\{[\s\S]*overflow-x:\s*hidden/)
    expect(panelStyles).toMatch(/\.chat-panel-memory\s*\{[\s\S]*width:\s*min\(920px,\s*calc\(100vw\s*-\s*16px\)\)/)
    expect(memoryStyles).toContain('@media (max-width: 520px)')
    expect(memoryStyles).toContain('@media (max-width: 640px)')
  })

  it('keeps dark mode and reduced-motion protections in the global stylesheet', () => {
    expect(globalStyles).toContain('@media (prefers-color-scheme: dark)')
    expect(globalStyles).toContain('@media (prefers-reduced-motion: reduce)')
    expect(globalStyles).toContain('outline: 2px solid var(--accent) !important')
  })

  it('keeps coarse-pointer controls touchable', () => {
    expect(globalStyles).toMatch(/@media \(pointer: coarse\)[\s\S]*min-width: 44px[\s\S]*min-height: 44px/)
  })

  /*
   * Form controls must not gain a coloured border, ring or glow on focus
   * (user requirement, 2026-09-30). Keyboard users still get an outline from the
   * global :focus-visible rule, so this only forbids the decorative ring.
   */
  it('keeps memory form controls free of coloured focus decoration', () => {
    const decorated = memoryStyles.match(/[^{}]*(?:input|select|textarea|label)[^{}]*:focus(?:-within|-visible)?\s*\{[^}]*\}/g) || []
    const offenders = decorated.filter((rule) => /box-shadow:\s*(?!none)/.test(rule) || /border-color:\s*var\(--accent\)/.test(rule))
    expect(offenders, `memory form controls with coloured focus decoration:\n${offenders.join('\n')}`).toEqual([])
  })

  /*
   * Left navigation rails must not carry a coloured left border or left-side
   * accent indicator bar (user requirement, 2026-12-28).
   */
  it('keeps left navigation rails free of left border colour or accent bars', () => {
    expect(workspaceStyles).not.toMatch(/\.workspace-nav(?:-item)?[^{]*::before\s*\{/)
    const workspaceNavRules = workspaceStyles.match(/\.workspace-nav(?:-item)?[^{]*\{[^}]*\}/g) || []
    expect(workspaceNavRules.filter(rule => /border-left(?:-color)?\s*:/.test(rule))).toEqual([])
    const settingsNavRules = settingsStyles.match(/\.settings-nav(?:-item)?[^{]*\{[^}]*\}/g) || []
    expect(settingsNavRules.filter(rule => /border-left(?:-color)?\s*:/.test(rule))).toEqual([])
  })
})
