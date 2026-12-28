import { afterEach, expect, it } from 'vitest'
import { ContactTaskStore } from '../task-center/contact-store'
import { DEFAULT_AGENT_SETTINGS } from '../../shared/agents'

const stores: ContactTaskStore[] = []
afterEach(() => stores.splice(0).reverse().forEach(s => s.close()))

it('tracks reviewer delivery version and returned revision outcome in handoff state', () => {
  const store = new ContactTaskStore(':memory:')
  stores.push(store)
  const progress = { status: 'researching' as const, judgement: '已保存正文', openQuestions: '', nextStep: '继续', reason: '更新' }

  store.save('author', { ...DEFAULT_AGENT_SETTINGS, enabled: true, goal: '写短篇小说', shareDeliveries: true, readContactDeliveries: true })
  store.save('reviewer', { ...DEFAULT_AGENT_SETTINGS, enabled: true, goal: '审稿', shareDeliveries: true, readContactDeliveries: true })

  // Author produces v1
  const authorTopicId = store.overview('author').focusTopicId!
  const authorRun1 = store.createRun('author', '', 1000, authorTopicId)
  store.finish(authorRun1, { runId: authorRun1, title: '第一章', body: '初稿', nextStep: '继续', evidence: [], createdAt: 1000 }, [], progress, {
    completionCriteria: '完成小说',
    summary: '首章',
    stages: [{ id: 'ch1', title: '第一章', status: 'active' }],
    section: { id: 'sec1', title: '初遇', body: '雾港灯塔亮起蓝光。' }
  })

  // Handoff to reviewer
  const prep = store.handoffs.stage('author', {
    requestId: 'handoff-1',
    source: { characterId: 'author', topicId: authorTopicId, version: 1, sectionId: 'sec1' },
    recipientId: 'reviewer',
    description: '请评审第一章节奏'
  }, { description: '评审第一章节奏', requestLog: '评审', continuous: false })
  const handoff = store.handoffs.commit('author', prep)

  // Reviewer reads & delivers review v1
  const reviewerRun = store.createRun('reviewer', '', 2000, handoff.topicId)
  store.handoffs.bindRun(reviewerRun)
  const ev = store.handoffs.evidence(reviewerRun)
  expect(ev).toHaveLength(1)
  store.finish(reviewerRun, { runId: reviewerRun, title: '评审意见', body: '节奏略快', nextStep: '等待修订', evidence: ev, createdAt: 2000 }, [], {
    ...progress,
    status: 'completed',
    nextStep: ''
  }, {
    completionCriteria: '完成评审',
    summary: '完成首轮评审',
    stages: [{ id: 'r1', title: '评审', status: 'done' }],
    section: { id: 'rev1', title: '节奏建议', body: '建议放慢灯塔出场的铺垫，补充环境描写。' }
  })

  let state = store.handoffs.state('author', handoff.id)
  expect(state.reviewedVersion).toBe(1)
  expect(state.reviewDeliveryVersion).toBe(1)
  expect(state.returnedRevision).toBeUndefined()

  // Return whole review section back to author
  const authorTopic = store.topics.get('author', authorTopicId)
  const revisionRunId = store.handoffs.returnReview('author', {
    handoffId: handoff.id,
    review: { ref: { characterId: 'reviewer', topicId: handoff.topicId, version: 1, sectionId: 'rev1' } },
    source: { ref: { characterId: 'author', topicId: authorTopicId, version: 1, sectionId: 'sec1' } },
    feedback: '请按评审意见放慢灯塔出场铺垫。',
    topicRevision: authorTopic.revision
  }, '')

  state = store.handoffs.state('author', handoff.id)
  expect(state.returnedRevision?.runId).toBe(revisionRunId)
  expect(state.returnedRevision?.status).toBe('queued')
  expect(state.returnedRevision?.resultVersion).toBeUndefined()

  // Author finishes revision -> v2
  store.finish(revisionRunId, { runId: revisionRunId, title: '第一章修订', body: '已放慢节奏', nextStep: '第二章', evidence: [], createdAt: 3000 }, [], progress, {
    completionCriteria: '完成小说',
    summary: '第一章修订完成',
    stages: [{ id: 'ch1', title: '第一章', status: 'done' }],
    section: { id: 'sec1', title: '初遇', body: '暮色漫过防波堤，潮汐拍岸许久后，雾港灯塔才缓缓亮起蓝光。' }
  })

  state = store.handoffs.state('author', handoff.id)
  expect(state.returnedRevision?.status).toBe('completed')
  expect(state.returnedRevision?.resultVersion).toBe(2)
  expect(state.latestVersion).toBe(2)
})
