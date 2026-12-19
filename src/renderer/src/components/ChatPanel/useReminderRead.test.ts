import { expect, it } from 'vitest'
import { findLastVisibleUnreadMessageId, isLatestMessageVisible } from './useReminderRead'

function viewport(overrides: { focused?: boolean; hidden?: boolean; modal?: boolean; height?: number; bottom?: number; nodes?: { id: string; top: number; bottom: number }[] } = {}) {
  const height = overrides.height ?? 500
  const nodes = (overrides.nodes ?? []).map(({ id, top, bottom }) => ({
    dataset: { messageId: id },
    getBoundingClientRect: () => ({ top, bottom, height: bottom - top })
  }))
  const area = {
    ownerDocument: {
      hasFocus: () => overrides.focused ?? true,
      visibilityState: overrides.hidden ? 'hidden' : 'visible',
      querySelector: () => overrides.modal ? {} : null
    },
    clientHeight: height,
    getBoundingClientRect: () => ({ top: 0, bottom: height }),
    querySelectorAll: () => nodes
  } as unknown as HTMLElement
  const last = { getBoundingClientRect: () => ({ top: (overrides.bottom ?? height) - 1, bottom: overrides.bottom ?? height }) } as HTMLElement
  return { area, last }
}

it('recognizes the latest visible content in a focused conversation', () => {
  const { area, last } = viewport()
  expect(isLatestMessageVisible(area, last, true)).toBe(true)
})

it.each([
  { focused: false }, { hidden: true }, { modal: true }, { height: 0 }, { bottom: 600 }, { bottom: -10 }
])('keeps replies unread when the content is not being viewed: %j', options => {
  const { area, last } = viewport(options)
  expect(isLatestMessageVisible(area, last, true)).toBe(false)
})

it('does not acknowledge closed, inactive, searching or unmounted conversations', () => {
  const { area, last } = viewport()
  expect(isLatestMessageVisible(area, last, false)).toBe(false)
  expect(isLatestMessageVisible(null, last, true)).toBe(false)
  expect(isLatestMessageVisible(area, null, true)).toBe(false)
})

it('only acknowledges unread messages actually visible inside the viewport', () => {
  const { area } = viewport({
    height: 400,
    nodes: [
      { id: 'm1', top: -180, bottom: -20 },
      { id: 'm2', top: 10, bottom: 150 },
      { id: 'm3', top: 160, bottom: 320 },
      { id: 'm4', top: 410, bottom: 540 },
      { id: 'm5', top: 550, bottom: 700 }
    ]
  })
  const unread = new Set(['m2', 'm3', 'm4', 'm5'])
  expect(findLastVisibleUnreadMessageId(area, unread, true)).toBe('m3')
  // Once m2 & m3 are read, offscreen m4 & m5 remain unread until scrolled into view.
  expect(findLastVisibleUnreadMessageId(area, new Set(['m4', 'm5']), true)).toBeNull()
})

it('ignores offscreen, unfocused, hidden, or modal-blocked viewports for unread read receipts', () => {
  const nodes = [{ id: 'm1', top: 20, bottom: 140 }]
  const unread = new Set(['m1'])
  expect(findLastVisibleUnreadMessageId(viewport({ focused: false, nodes }).area, unread, true)).toBeNull()
  expect(findLastVisibleUnreadMessageId(viewport({ hidden: true, nodes }).area, unread, true)).toBeNull()
  expect(findLastVisibleUnreadMessageId(viewport({ modal: true, nodes }).area, unread, true)).toBeNull()
  expect(findLastVisibleUnreadMessageId(viewport({ nodes }).area, unread, false)).toBeNull()
  expect(findLastVisibleUnreadMessageId(viewport({ nodes }).area, new Set(), true)).toBeNull()
})
