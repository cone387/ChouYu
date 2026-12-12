// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { sourceSnapshot } from '../../../../shared/result-design'
import ResultA2uiReader from './ResultA2uiReader'

let root: Root | undefined
afterEach(async () => { if (root) await act(async () => root?.unmount()); document.body.replaceChildren() })
it('locates an initial section after the SDK has mounted its child tree', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: document.documentElement })
  const source = sourceSnapshot({domain:'contact',ownerId:'a',taskId:'t'},'1','书',[
    {id:'a',title:'第一节',body:'第一节正文',sources:[]},{id:'b',title:'第二节',body:'第二节正文',sources:[]}
  ],[])
  const host=document.createElement('div');document.body.append(host);root=createRoot(host)
  const position=vi.fn()
  await act(async()=>root!.render(<ResultA2uiReader source={source} initialSectionId="b" onReadingPosition={position} onError={()=>{throw Error('unexpected')}}/>))
  await vi.waitFor(()=>expect(document.activeElement?.getAttribute('data-result-section')).toBe('b'))
  expect(position).toHaveBeenLastCalledWith('b',0)
})

it('renders the real SDK surface with full saved sections and local directory navigation', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // jsdom has no layout viewport; supply the browser's standards-mode scroller.
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: document.documentElement })
  const source = sourceSnapshot({ domain: 'contact', ownerId: 'author', taskId: 'task' }, '1', '保存的报告', [
    { id: 'a', title: '同名章节', body: '**第一节原文**', sources: [] },
    { id: 'b', title: '同名章节', body: '末尾正文', sources: [] }
  ], [])
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const onReadingPosition = vi.fn()
  await act(async () => { root!.render(<ResultA2uiReader source={source} onReadingPosition={onReadingPosition} onError={() => { host.dataset.failed = 'true' }} />) })
  await vi.waitFor(() => expect(host.querySelectorAll('[data-reading-section]')).toHaveLength(2))
  expect(host.textContent).toContain('末尾正文')
  expect(host.querySelector('strong')?.textContent).toBe('第一节原文')
  await act(async () => { host.querySelectorAll<HTMLButtonElement>('nav button')[1].click() })
  expect(document.activeElement?.getAttribute('data-reading-section')).toBe('1')
  expect(onReadingPosition).toHaveBeenLastCalledWith('b', 0)
  expect(host.dataset.failed).toBeUndefined()
  const next = sourceSnapshot({ domain: 'contact', ownerId: 'other', taskId: 'task' }, '1', '另一联系人', [
    { id: 'a', title: '另一节', body: '新的固定正文', sources: [] }
  ], [])
  await act(async () => { root!.render(<ResultA2uiReader source={next} onError={() => { host.dataset.failed = 'true' }} />) })
  expect(host.textContent).toContain('新的固定正文')
  expect(host.textContent).not.toContain('末尾正文')
  expect(host.querySelectorAll('[data-reading-section]')).toHaveLength(1)
  expect(host.dataset.failed).toBeUndefined()
})

it('renders composable tabs, columns and disclosure groups with keyboard switching and reveal-on-navigate', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: document.documentElement })
  const source = sourceSnapshot({ domain: 'contact', ownerId: 'author', taskId: 'grouped' }, '1', '组合调研报告', [
    { id: 'verdict', title: '核心结论', body: '建议先做小范围验证。', sources: [] },
    { id: 'optA', title: '方案甲', body: '方案甲完整正文。', sources: [] },
    { id: 'optB', title: '方案乙', body: '方案乙完整正文。', sources: [] },
    { id: 'notes', title: '访谈依据', body: '访谈原始依据正文。', sources: [] }
  ], [])
  const layout = {
    kind: 'report' as const,
    sections: [
      { id: 'verdict', treatment: 'emphasis' as const },
      { id: 'optA', treatment: 'body' as const },
      { id: 'optB', treatment: 'body' as const },
      { id: 'notes', treatment: 'body' as const }
    ],
    groups: [
      { layout: 'stack' as const, sections: ['verdict'] },
      { layout: 'tabs' as const, title: '备选方案', sections: ['optA', 'optB'] },
      { layout: 'disclosure' as const, title: '详细依据', sections: ['notes'] }
    ]
  }
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const position = vi.fn()
  await act(async () => { root!.render(<ResultA2uiReader source={source} layout={layout} onReadingPosition={position} onError={() => { throw Error('unexpected') }} />) })
  await vi.waitFor(() => expect(host.querySelectorAll('[data-reading-section]')).toHaveLength(4))
  // Hidden tabpanel and closed disclosure stay mounted with intact prose, toggled only by visibility.
  const panels = host.querySelectorAll<HTMLElement>('[role="tabpanel"]')
  expect(panels).toHaveLength(2)
  expect(panels[0].hidden).toBe(false)
  expect(panels[1].hidden).toBe(true)
  const disclosure = host.querySelector<HTMLDetailsElement>('details.result-a2ui-group-disclosure')!
  expect(disclosure.open).toBe(false)

  // Keyboard tab switching via ArrowRight / ArrowLeft / End / Home.
  const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  await act(async () => { tabs[0].focus(); tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(tabs[1].getAttribute('aria-selected')).toBe('true')
  expect(panels[1].hidden).toBe(false)
  expect(document.activeElement).toBe(tabs[1])
  await act(async () => { tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
  expect(tabs[0].getAttribute('aria-selected')).toBe('true')
  expect(panels[0].hidden).toBe(false)

  // TOC navigation reveals hidden tab and focuses the target section.
  const navButtons = host.querySelectorAll<HTMLButtonElement>('nav button')
  await act(async () => { navButtons[2].click() })
  await vi.waitFor(() => {
    expect(panels[1].hidden).toBe(false)
    expect(document.activeElement?.getAttribute('data-result-section')).toBe('optB')
  })
  expect(position).toHaveBeenLastCalledWith('optB', 0)

  // TOC navigation expands collapsed disclosure and focuses the target section.
  await act(async () => { navButtons[3].click() })
  await vi.waitFor(() => {
    expect(disclosure.open).toBe(true)
    expect(document.activeElement?.getAttribute('data-result-section')).toBe('notes')
  })

  // Switching to a new source with initialSectionId inside a collapsed disclosure reveals and focuses it cleanly.
  const secondSource = sourceSnapshot({ domain: 'contact', ownerId: 'author', taskId: 'grouped-2' }, '2', '第二份报告', source.sections, [])
  await act(async () => { root!.render(<ResultA2uiReader source={secondSource} layout={layout} initialSectionId="notes" onReadingPosition={position} onError={() => { throw Error('unexpected') }} />) })
  await vi.waitFor(() => {
    const freshDisclosure = host.querySelector<HTMLDetailsElement>('details.result-a2ui-group-disclosure')
    expect(freshDisclosure?.open).toBe(true)
    expect(document.activeElement?.getAttribute('data-result-section')).toBe('notes')
  })
})
