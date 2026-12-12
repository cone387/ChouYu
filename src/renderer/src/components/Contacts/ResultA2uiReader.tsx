import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { A2uiSurface, createComponentImplementation, type ReactCatalogComponent } from '@a2ui/react'
import { Catalog, MessageProcessor, type SurfaceModel } from '@a2ui/web_core'
import { z } from 'zod'
import { readingSchema } from './readingSchema'
import { createResultReadingSurface, RESULT_READING_CATALOG } from '../../../../shared/result-a2ui'
import type { ResultSourceSnapshot } from '../../../../shared/result-design'
import { orderedLayoutSectionIds, type ResultReadingLayout } from '../../../../shared/result-reading-layout'
import ContactMarkdown from './ContactMarkdown'
import ResultReadingSources from './ResultReadingSources'
import { readingScrollContainer, readingArticleBounds, readingScrollRatio } from './deliveryScroll'
import './ResultA2uiReader.css'

type Reading = ReturnType<typeof createResultReadingSurface>
type GroupState = {
  activeTabs: Record<number, number>
  openDisclosures: Record<number, boolean>
  selectTab(groupIndex: number, tabIndex: number): void
  toggleDisclosure(groupIndex: number): void
}
const ReadingContext = createContext<{ saved: Reading; navigate(index: number): void; groups: GroupState } | null>(null)
function useReading() {
  const value = useContext(ReadingContext)
  if (!value) throw new Error('成果阅读来源不可用。')
  return value
}

const renderChildNode = (child: string | { id: string; basePath?: string }, buildChild: (id: string, basePath?: string) => React.ReactNode) =>
  typeof child === 'string' ? buildChild(child) : buildChild(child.id, child.basePath)
const childKey = (child: string | { id: string; basePath?: string }) =>
  typeof child === 'string' ? child : `${child.id}:${child.basePath ?? ''}`

const Document = createComponentImplementation({
  name: 'ReadingDocument', schema: readingSchema(z.object({ children: z.array(z.string()).max(300).describe('REF:ChildList') }))
}, ({ props, buildChild }) => {
  const { saved } = useReading()
  return <div className={`result-a2ui-document result-a2ui-${saved.layout.kind}`} data-reading-kind={saved.layout.kind}><header><h2>{saved.title}</h2></header>
    {Array.isArray(props.children) && props.children.map(child => <div key={childKey(child)}>{renderChildNode(child, buildChild)}</div>)}
  </div>
})
const Contents = createComponentImplementation({ name: 'ReadingContents', schema: readingSchema(z.object({})) }, () => {
  const { saved, navigate } = useReading()
  if (saved.sections.length < 2) return null
  return <details className="result-a2ui-contents" open><summary>目录</summary><nav aria-label="成果分节目录">
    {orderedLayoutSectionIds(saved.layout).map(id => { const index = saved.sections.findIndex(section => section.id === id), section = saved.sections[index]
      return <button type="button" key={section.id} onClick={() => navigate(index)}>{section.title || `分节 ${index + 1}`}</button>
    })}
  </nav></details>
})
const Sections = createComponentImplementation({ name: 'ReadingSections', schema: readingSchema(z.object({ children: z.array(z.string()).max(300).describe('REF:ChildList') })) }, ({ props, buildChild }) => {
  const { saved } = useReading()
  const grouped = Boolean(saved.layout.groups?.length)
  return <div className="result-a2ui-sections" data-reading-grouped={grouped ? 'true' : undefined}>{Array.isArray(props.children) && props.children.map(child => <div className={grouped ? 'result-a2ui-group-slot' : 'result-a2ui-section-slot'} key={childKey(child)}>
    {renderChildNode(child, buildChild)}
  </div>)}</div>
})
const Group = createComponentImplementation({
  name: 'ReadingGroup',
  schema: readingSchema(z.object({
    groupIndex: z.number().int().min(0).max(59),
    layout: z.enum(['stack', 'columns', 'tabs', 'disclosure']),
    title: z.string().max(60),
    children: z.array(z.string()).max(300).describe('REF:ChildList')
  }))
}, ({ props, buildChild }) => {
  const { saved, groups } = useReading()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const groupIndex = typeof props.groupIndex === 'number' ? props.groupIndex : -1
  const groupDef = saved.layout.groups?.[groupIndex]
  const children = Array.isArray(props.children) ? props.children : []
  const label = typeof props.title === 'string' ? props.title : ''
  if (!groupDef) throw new Error('成果分组不存在。')
  const groupLayout = groupDef.layout
  const sectionTitles = groupDef.sections.map((id, pos) => saved.sections.find(s => s.id === id)?.title || `分节 ${pos + 1}`)
  if (groupLayout === 'tabs') {
    const active = Math.min(groups.activeTabs[groupIndex] ?? 0, Math.max(0, children.length - 1))
    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
      let next = index
      if (event.key === 'ArrowRight') next = (index + 1) % children.length
      else if (event.key === 'ArrowLeft') next = (index - 1 + children.length) % children.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = children.length - 1
      else return
      event.preventDefault()
      groups.selectTab(groupIndex, next)
      tabRefs.current[next]?.focus()
    }
    return <div className="result-a2ui-group result-a2ui-group-tabs" data-reading-group={groupIndex} data-reading-group-layout="tabs">
      {label && <div className="result-a2ui-group-title">{label}</div>}
      <div className="result-a2ui-tablist" role="tablist" aria-label={label || '分节切换'}>
        {children.map((child, index) => <button key={childKey(child)} ref={el => { tabRefs.current[index] = el }} type="button" role="tab"
          id={`${saved.surfaceId}-g${groupIndex}-tab-${index}`} aria-controls={`${saved.surfaceId}-g${groupIndex}-panel-${index}`}
          aria-selected={active === index} tabIndex={active === index ? 0 : -1} data-reading-targets={groupDef.sections[index]}
          onClick={() => groups.selectTab(groupIndex, index)} onKeyDown={event => onKeyDown(event, index)}>
          {sectionTitles[index]}
        </button>)}
      </div>
      {children.map((child, index) => <div key={childKey(child)} role="tabpanel" id={`${saved.surfaceId}-g${groupIndex}-panel-${index}`}
        aria-labelledby={`${saved.surfaceId}-g${groupIndex}-tab-${index}`} className="result-a2ui-tabpanel" hidden={active !== index}>
        {renderChildNode(child, buildChild)}
      </div>)}
    </div>
  }
  if (groupLayout === 'disclosure') {
    const isOpen = Boolean(groups.openDisclosures[groupIndex])
    const summaryLabel = label || sectionTitles[0] || '展开详情'
    return <details className="result-a2ui-group result-a2ui-group-disclosure" data-reading-group={groupIndex} data-reading-group-layout="disclosure" open={isOpen}>
      <summary data-reading-targets={groupDef.sections.join(',')} onClick={event => { event.preventDefault(); groups.toggleDisclosure(groupIndex) }}>{summaryLabel}</summary>
      <div className="result-a2ui-disclosure-body">{children.map(child => <div className="result-a2ui-section-slot" key={childKey(child)}>{renderChildNode(child, buildChild)}</div>)}</div>
    </details>
  }
  const style = groupLayout === 'columns' ? ({ '--reading-columns': String(Math.min(3, Math.max(1, children.length))) } as CSSProperties) : undefined
  return <div className={`result-a2ui-group result-a2ui-group-${groupLayout}`} data-reading-group={groupIndex} data-reading-group-layout={groupLayout}>
    {label && <div className="result-a2ui-group-title">{label}</div>}
    <div className={groupLayout === 'columns' ? 'result-a2ui-columns' : 'result-a2ui-stack'} style={style}>
      {children.map(child => <div className="result-a2ui-section-slot" key={childKey(child)}>{renderChildNode(child, buildChild)}</div>)}
    </div>
  </div>
})
const Section = createComponentImplementation({
  name: 'SavedSection', schema: readingSchema(z.object({ sectionIndex: z.number().int().min(0).max(299), treatment: z.enum(['body', 'emphasis']) }))
}, ({ props }) => {
  const { saved } = useReading()
  if (typeof props.sectionIndex !== 'number') throw new Error('成果分节编号无效。')
  const section = saved.sections[props.sectionIndex]
  if (!section) throw new Error('成果分节不存在。')
  return <section className={`result-a2ui-section result-a2ui-${props.treatment}`} data-reading-section={props.sectionIndex} data-result-section={section.id} tabIndex={-1}>
    {!(saved.sections.length === 1 && (section.title === saved.title || /^(正文|正式成果|成果|执行结果|本次结果)$/.test(section.title))) && <h3>{section.title}</h3>}<ContactMarkdown imageMode="link">{section.body}</ContactMarkdown>
    <ResultReadingSources sources={section.sources}/>
  </section>
})

export type ResultReadingNavigation = { active?: boolean; initialSectionId?: string; onReadingPosition?(sectionId: string, ratio: number): void }
export default function ResultA2uiReader({ source, layout, onError, active = true, initialSectionId, onReadingPosition }: ResultReadingNavigation & { source: ResultSourceSnapshot; layout?: ResultReadingLayout; onError(): void }) {
  const root = useRef<HTMLDivElement>(null)
  const fail = useRef(onError); fail.current = onError
  const positionCallback = useRef(onReadingPosition); positionCallback.current = onReadingPosition
  const located = useRef('')
  const pendingNavigate = useRef<number | null>(null)
  const [ready, setReady] = useState<{ saved: Reading; surface: SurfaceModel<ReactCatalogComponent> }>()
  const [activeTabs, setActiveTabs] = useState<Record<number, number>>({})
  const [openDisclosures, setOpenDisclosures] = useState<Record<number, boolean>>({})
  useEffect(() => {
    let processor: MessageProcessor<ReactCatalogComponent> | undefined
    let errors: { unsubscribe(): void } | undefined
    try {
      const saved = createResultReadingSurface(source, layout)
      const catalog = new Catalog<ReactCatalogComponent>(RESULT_READING_CATALOG, '1.0', [Document, Contents, Sections, Group, Section])
      processor = new MessageProcessor<ReactCatalogComponent>([catalog], undefined, { errorHandler: () => fail.current() })
      errors = processor.model.onError.subscribe(error => { console.warn('Result reading SDK error', error); fail.current() })
      processor.processMessages([...saved.messages])
      const surface = processor.model.surfacesMap.get(saved.surfaceId)
      if (!surface) throw new Error('成果阅读界面未创建。')
      pendingNavigate.current = null
      setActiveTabs({})
      setOpenDisclosures({})
      setReady({ saved, surface })
    } catch (error) { console.warn('Result reading initialization failed', error); fail.current() }
    return () => { errors?.unsubscribe(); processor?.dispose() }
  }, [source, layout])
  const scrollAndFocus = useCallback((index: number, saved: Reading) => {
    const section = root.current?.querySelector<HTMLElement>(`[data-reading-section="${index}"]`)
    if (!section) return false
    const scroller = readingScrollContainer(section)
    scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12
    section.focus({ preventScroll: true })
    const id = saved.sections[index]?.id
    if (id) positionCallback.current?.(id, 0)
    return true
  }, [])
  const revealSection = useCallback((saved: Reading, index: number): boolean => {
    const sectionId = saved.sections[index]?.id
    if (!sectionId || !saved.layout.groups?.length) return false
    const groupIndex = saved.layout.groups.findIndex(group => group.sections.includes(sectionId))
    if (groupIndex < 0) return false
    const group = saved.layout.groups[groupIndex]
    if (group.layout === 'tabs') {
      const tabIndex = group.sections.indexOf(sectionId)
      if ((activeTabs[groupIndex] ?? 0) !== tabIndex) {
        setActiveTabs(prev => ({ ...prev, [groupIndex]: tabIndex }))
        return true
      }
    } else if (group.layout === 'disclosure' && !openDisclosures[groupIndex]) {
      setOpenDisclosures(prev => ({ ...prev, [groupIndex]: true }))
      return true
    }
    return false
  }, [activeTabs, openDisclosures])
  const navigate = useCallback((index: number) => {
    if (!ready) return
    if (revealSection(ready.saved, index)) {
      pendingNavigate.current = index
      return
    }
    scrollAndFocus(index, ready.saved)
  }, [ready, revealSection, scrollAndFocus])
  useEffect(() => {
    if (!ready || pendingNavigate.current === null) return
    const index = pendingNavigate.current
    if (scrollAndFocus(index, ready.saved)) pendingNavigate.current = null
  }, [ready, activeTabs, openDisclosures, scrollAndFocus])
  useEffect(() => {
    const element = root.current
    if (!ready || !active || !initialSectionId || !element) return
    const key = `${ready.saved.surfaceId}:${initialSectionId}`
    if (located.current === key) return
    const index = ready.saved.sections.findIndex(section => section.id === initialSectionId)
    if (index < 0) return
    const locate = () => {
      if (!element.querySelector(`[data-reading-section="${index}"]`)) return false
      located.current = key
      navigate(index)
      return true
    }
    if (locate()) return
    const observer = new MutationObserver(() => { if (locate()) observer.disconnect() })
    observer.observe(element, { subtree: true, childList: true })
    return () => observer.disconnect()
  }, [ready, initialSectionId, active, navigate])
  useEffect(() => {
    const element = root.current
    if (!ready || !element || !active) return
    const scroller = readingScrollContainer(element)
    const onScroll = (event: Event) => {
      if (!event.isTrusted || document.hidden || !element.getClientRects().length) return
      const top = scroller.getBoundingClientRect().top
      const sections = [...element.querySelectorAll<HTMLElement>('[data-result-section]')].filter(s => s.getClientRects().length > 0)
      const section = sections.find(s => s.getBoundingClientRect().bottom > top + 36 && s.getBoundingClientRect().top < top + scroller.clientHeight)
      if (!section?.dataset.resultSection) return
      positionCallback.current?.(section.dataset.resultSection, readingScrollRatio(scroller.scrollTop, scroller.clientHeight, readingArticleBounds(section, scroller)))
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [ready, active])
  const selectTab = useCallback((groupIndex: number, tabIndex: number) => {
    setActiveTabs(prev => ({ ...prev, [groupIndex]: tabIndex }))
  }, [])
  const toggleDisclosure = useCallback((groupIndex: number) => {
    setOpenDisclosures(prev => ({ ...prev, [groupIndex]: !prev[groupIndex] }))
  }, [])
  return <div ref={root} className="result-a2ui-reader" data-result-a2ui>
    {ready ? <ReadingContext.Provider value={{ saved: ready.saved, navigate, groups: { activeTabs, openDisclosures, selectTab, toggleDisclosure } }}><A2uiSurface surface={ready.surface} /></ReadingContext.Provider>
      : <p role="status">正在打开成果…</p>}
  </div>
}
