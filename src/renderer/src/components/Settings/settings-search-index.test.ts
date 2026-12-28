import { describe, expect, it } from 'vitest'
import { SETTINGS_SEARCH_INDEX, searchSettings } from './settings-search-index'

describe('settings search index', () => {
  it('returns empty list for blank queries and matches labels, nav labels, and synonyms case-insensitively', () => {
    expect(searchSettings('')).toEqual([])
    expect(searchSettings('   ')).toEqual([])

    const hotkeyHits = searchSettings('快捷键')
    expect(hotkeyHits.some(entry => entry.fieldId === 'settings-hotkey')).toBe(true)
    expect(hotkeyHits.some(entry => entry.fieldId === 'settings-search-hotkey')).toBe(true)

    const providerHits = searchSettings('OPENAI')
    expect(providerHits.some(entry => entry.nav === 'ai' && entry.fieldId === 'settings-provider')).toBe(true)

    const memoryHits = searchSettings('记忆中心')
    expect(memoryHits.length).toBeGreaterThanOrEqual(4)
    expect(memoryHits.every(entry => entry.nav === 'memory')).toBe(true)
  })

  it('references only valid settings navigation keys', () => {
    const validNavs = new Set(['ai', 'tools', 'memory', 'journal', 'capabilities', 'persona', 'general', 'about'])
    for (const entry of SETTINGS_SEARCH_INDEX) {
      expect(validNavs.has(entry.nav)).toBe(true)
      expect(entry.label.trim().length).toBeGreaterThan(0)
      expect(entry.keywords.length).toBeGreaterThan(0)
    }
  })
})
