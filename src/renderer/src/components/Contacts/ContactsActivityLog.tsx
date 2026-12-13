import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentDashboard } from '../../../../shared/agents'
import type { CharacterStats } from '../../../../shared/characters'
import { workLogActivity } from './workLogActivity'
import { advanceLogScroll } from './logScroll'
import './ContactsActivityLog.css'

type Row = { key: string; at: number; characterId: string; text: string; kind: string; topicTitle?: string; topicId?: string | null }
const clock = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })

export default function ContactsActivityLog({ data, error, characters, active, onDetail, onTask, title = '全员活动' }: {
  data?: AgentDashboard; error: string; characters: CharacterStats[]; active: boolean; onDetail(character: CharacterStats): void
  title?: string; onTask?: (characterId: string, topicId: string) => void
}) {
  const [now, setNow] = useState(Date.now())
  const [isFollowing, setIsFollowing] = useState(true)
  const [unreadCount, setUnreadCount] = useState(0)
  const viewport = useRef<HTMLDivElement>(null)
  const initialized = useRef(false)
  const following = useRef(true)
  const seenEventId = useRef(0)
  const lastProgrammaticTop = useRef(0)
  const cancelFollow = useRef<() => void>(() => {})
  const wakeScroll = useRef<() => void>(() => {})
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  const monitors = characters.flatMap(character => {
    const contact = data?.contacts[character.id]
    if (!contact?.run) return []
    const activity = workLogActivity(contact.run, contact, contact.latestActivity, now, error)
    return activity.moving ? [{ characterId: character.id, ...activity }] : []
  })
  // Each contact has one live row. Clock/countdown changes update it in place;
  // only persisted work events add history rows.
  const rows: Row[] = [
    ...(data?.events.map(event => ({ key: `event-${event.id}`, ...event })) ?? []),
    ...monitors.map(monitor => ({ key: `heartbeat-${monitor.characterId}`, at: now, characterId: monitor.characterId, text: monitor.text, kind: 'heartbeat' }))
  ]
  const lastEventId = data?.events.at(-1)?.id ?? 0
  const revision = rows.map(row => row.key).join('|')
  const pauseFollowing = () => {
    if (!following.current) return
    following.current = false
    setIsFollowing(false)
    cancelFollow.current()
  }
  const jumpToBottom = () => {
    following.current = true
    setIsFollowing(true)
    seenEventId.current = lastEventId
    setUnreadCount(0)
    const node = viewport.current
    if (!node) return
    const target = Math.max(0, node.scrollHeight - node.clientHeight)
    lastProgrammaticTop.current = target
    node.scrollTo({ top: target, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  useLayoutEffect(() => {
    if (!active) { initialized.current = false; return }
    if (following.current) {
      seenEventId.current = lastEventId
      setUnreadCount(0)
    } else if (data?.events.length) {
      setUnreadCount(data.events.filter(event => event.id > seenEventId.current).length)
    }
    const node = viewport.current
    if (!node?.clientHeight) return
    if (!initialized.current && rows.length) {
      const target = Math.max(0, node.scrollHeight - node.clientHeight)
      node.scrollTop = target
      lastProgrammaticTop.current = node.scrollTop
      initialized.current = true
      following.current = true
      setIsFollowing(true)
    }
    if (following.current) wakeScroll.current()
  }, [active, revision, lastEventId])
  useLayoutEffect(() => {
    const node = viewport.current
    if (!active || !node) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0, previous = 0, position = node.scrollTop, previousHeight = node.clientHeight
    const follow = (at: number) => {
      frame = 0
      if (!following.current || !node.clientHeight) return
      const elapsed = previous ? Math.min(at - previous, 100) : 16
      previous = at
      const target = Math.max(0, node.scrollHeight - node.clientHeight)
      position = reducedMotion.matches ? target : advanceLogScroll(position, target, elapsed)
      node.scrollTop = position
      lastProgrammaticTop.current = node.scrollTop
      if (Math.abs(target - position) > 0.5) frame = requestAnimationFrame(follow)
    }
    const stop = () => { cancelAnimationFrame(frame); frame = 0 }
    const wake = () => {
      if (!following.current) return
      cancelAnimationFrame(frame)
      position = node.scrollTop; previous = 0
      frame = requestAnimationFrame(follow)
    }
    cancelFollow.current = stop
    wakeScroll.current = wake
    const observer = new ResizeObserver(() => {
      if (!previousHeight && node.clientHeight && following.current) {
        node.scrollTop = node.scrollHeight
        lastProgrammaticTop.current = node.scrollTop
      }
      previousHeight = node.clientHeight
      if (following.current) wake()
    })
    observer.observe(node)
    const content = node.querySelector('ol')
    if (content) observer.observe(content)
    if (following.current) wake()
    return () => { cancelAnimationFrame(frame); observer.disconnect(); cancelFollow.current = () => {}; wakeScroll.current = () => {} }
  }, [active])
  const running = monitors.filter(monitor => monitor.label === 'RUNNING').length
  return <section className="contacts-activity" data-contacts-activity aria-label={title}>
    <header><strong><i aria-hidden="true" data-live={Boolean(monitors.length && !error)} />{title}</strong>
      <span>{error ? '正在重连' : !data ? '正在读取' : `${running} 执行 · ${monitors.length - running} 等待`}</span>
      <time aria-live="off">{clock(now)}</time>
    </header>
    <div className="contacts-activity-viewport-wrap">
      <div ref={viewport} className="contacts-activity-viewport" role="log" aria-label="全员最近活动与状态心跳" aria-live="off"
        onWheel={event => { if (event.deltaY < 0) pauseFollowing() }}
        onTouchStart={pauseFollowing}
        onKeyDown={event => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) pauseFollowing() }}
        onScroll={() => {
          const node = viewport.current
          if (!node) return
          const distance = node.scrollHeight - node.clientHeight - node.scrollTop
          if (distance < 20) {
            if (!following.current) {
              following.current = true
              setIsFollowing(true)
              seenEventId.current = lastEventId
              setUnreadCount(0)
            }
          } else if (following.current && Math.abs(node.scrollTop - lastProgrammaticTop.current) > 4) {
            pauseFollowing()
          }
        }}>
        {!data && <p>{error || '正在读取所有联系人的活动…'}</p>}
        {data && !rows.length && <p>暂无工作日志，联系人开始任务后会自动出现在这里。</p>}
        <ol>{rows.map(row => {
          const character = characters.find(item => item.id === row.characterId)
          if (!character) return null
          return <li key={row.key} data-kind={row.kind}>
            <time dateTime={new Date(row.at).toISOString()} title={new Date(row.at).toLocaleString()}>{clock(row.at)}</time>
            <button type="button" onClick={() => onDetail(character)} title={`查看${character.name}的详情`}>{character.name}</button>
            <span title={`${row.topicTitle ? `${row.topicTitle}\n` : ''}${row.text}`}>
              {row.kind === 'heartbeat' && <b>心跳</b>}{row.text.split('\n')[0]}
            </span>
            {row.topicId && onTask && <button className="contacts-activity-task" type="button" onClick={() => onTask(row.characterId, row.topicId!)} aria-label={`查看任务：${row.topicTitle || '原任务'}`}>查看任务{row.topicTitle ? ` · ${row.topicTitle}` : ''}</button>}
          </li>
        })}</ol>
      </div>
      {!isFollowing && <button type="button" className="contacts-activity-jump" onClick={jumpToBottom}>{unreadCount > 0 ? `${unreadCount} 条新活动 · 回到底部 ↓` : '回到底部 ↓'}</button>}
    </div>
    {error && <p role="status">{error}</p>}
  </section>
}
