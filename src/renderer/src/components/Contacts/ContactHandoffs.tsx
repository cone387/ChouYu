import { useEffect, useRef, useState } from 'react'
import type { AgentTopic } from '../../../../shared/agents'
import { AGENT_STATUS, TOPIC_STATUS } from '../../../../shared/agents'
import type { ContentCitation } from '../../../../shared/contact-content'
import type { HandoffState } from '../../../../shared/contact-handoffs'
import ContactRevisionDialog from './ContactRevisionDialog'
import { navigateContact } from './contactNavigation'
export default function ContactHandoffs({ owner, topicId, getCitation, getWholeCitation, active = true }: {
  active?: boolean; owner: string; topicId: string
  getCitation?: () => Promise<ContentCitation>
  getWholeCitation?: () => Promise<ContentCitation>
}) {
  const [states, setStates] = useState<HandoffState[]>([]), [names, setNames] = useState<Record<string, string>>({}), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [revision, setRevision] = useState<{ topic: AgentTopic; source: ContentCitation; review: ContentCitation; handoffId: string; initialFeedback?: string } | null>(null), alive = useRef(true)
  useEffect(() => {
    if (!active) return
    alive.current = true; let epoch = 0
    const refresh = async () => {
      const current = ++epoch
      try { const handoffs = await window.electronAPI.agents.handoffs(owner, topicId); const values = await Promise.all(handoffs.map(h => window.electronAPI.agents.handoffState(owner, h.id))); if (alive.current && current === epoch) setStates(values) }
      catch { if (alive.current && current === epoch) setError('暂时无法读取交接记录。') }
    }
    void refresh(); void window.electronAPI.characters.list().then(items => { if (alive.current) setNames(Object.fromEntries(items.map(c => [c.id, c.name]))) })
    const off = window.electronAPI.agents.onChanged(() => void refresh())
    return () => { alive.current = false; epoch++; off() }
  }, [owner, topicId, active])
  const returnReview = async (state: HandoffState, mode: 'selected' | 'whole') => {
    const picker = mode === 'whole' ? getWholeCitation : getCitation
    if (!picker) return
    setError(''); setNotice('')
    try {
      const review = await picker(), overview = await window.electronAPI.agents.get(state.handoff.source.characterId), topic = overview.topics.find(t => t.id === state.handoff.source.topicId)
      if (!topic) throw new Error('原任务已移除。')
      if (alive.current) setRevision({
        topic,
        source: { ref: { ...state.handoff.source, version: state.reviewedVersion ?? state.handoff.source.version } },
        review,
        handoffId: state.handoff.id,
        initialFeedback: mode === 'whole' ? '请参考本份评审意见修订对应分节。' : ''
      })
    } catch (reason) { if (alive.current) setError(String(reason)) }
  }
  const navigate = (fn: () => Promise<void>) => { setError(''); setNotice(''); void fn().catch(reason => { if (alive.current) setError(String(reason)) }) }
  if (!states.length && !error && !notice) return null
  return <section className="contact-handoffs" data-contact-handoffs><h4>评审交接</h4>{error && <p role="alert" className="agent-error">{error}</p>}{notice && <p role="status" className="agent-caption">{notice}</p>}{states.map(state => {
    const returned = state.returnedRevision
    const returnedLabel = returned
      ? returned.resultVersion
        ? `已交回原作者修订 · 产出第 ${returned.resultVersion} 版`
        : `已交回原作者修订 · ${AGENT_STATUS[returned.status]}`
      : ''
    return <article key={state.handoff.id} data-handoff-record={state.handoff.id}>
      <p title={state.state?.description}>{names[state.handoff.source.characterId] || '原作者'} → {names[state.handoff.recipientId] || '接收者'} · {state.state?.label || TOPIC_STATUS[state.status as keyof typeof TOPIC_STATUS] || state.status}</p>
      <p className="agent-caption">{state.reviewedVersion ? `已评审原文第 ${state.reviewedVersion} 版` : `交接原文第 ${state.handoff.source.version} 版，尚未完成评审`}{state.latestVersion > (state.reviewedVersion ?? state.handoff.source.version) ? ` · 原文已有第 ${state.latestVersion} 版，尚未评审` : ''}{state.handoff.continuous ? ' · 持续跟进正文变化' : ' · 仅本次交接'}{returnedLabel ? ` · ${returnedLabel}` : ''}</p>
      <div className="agent-actions">
        <button type="button" onClick={() => navigate(() => navigateContact({ kind: 'delivery', ref: state.handoff.source }))}>交接原文</button>
        <button type="button" onClick={() => navigate(() => navigateContact({ kind: 'task', characterId: state.handoff.recipientId, topicId: state.handoff.topicId }))}>评审任务</button>
        {owner === state.handoff.source.characterId && state.reviewDeliveryVersion !== undefined && <button type="button" data-open-review-delivery onClick={() => navigate(() => navigateContact({ kind: 'delivery', ref: { characterId: state.handoff.recipientId, topicId: state.handoff.topicId, version: state.reviewDeliveryVersion! } }))}>查看评审结论</button>}
        {owner === state.handoff.recipientId && getWholeCitation && <button type="button" data-return-review-whole onMouseDown={e => e.preventDefault()} onClick={() => void returnReview(state, 'whole')}>交回当前评审</button>}
        {owner === state.handoff.recipientId && getCitation && <button type="button" data-return-review onMouseDown={e => e.preventDefault()} onClick={() => void returnReview(state, 'selected')}>将所选意见交回作者</button>}
      </div>
    </article>
  })}
    {revision && <ContactRevisionDialog characterId={revision.source.ref.characterId} topic={revision.topic} citation={revision.source} review={{ handoffId: revision.handoffId, citation: revision.review }} initialFeedback={revision.initialFeedback} onClose={() => setRevision(null)} onSaved={() => { setError(''); setNotice('意见已交回，原作者将按你的修改要求修订。') }} />}
  </section>
}
