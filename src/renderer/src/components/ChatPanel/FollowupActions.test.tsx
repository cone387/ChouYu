import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import FollowupActions from './FollowupActions'
import { TrackedReminderActions } from './ReminderActions'
import type { ReminderView } from '../../../../shared/reminder-followups'
const item: ReminderView = { id: 'a', owner: 'chouyu', sessionId: 's', messageId: 'm', label: '早上好', source: { kind: 'message' },
  acknowledgement: 'received', status: 'pending', intervalMinutes: 30, nextAt: 2000, createdAt: 1000, revision: 1, read: false }
it('separates reading from explicit acceptance and keeps settings out of the default card', () => {
  const html = renderToStaticMarkup(<FollowupActions item={item} />)
  expect(html).toContain('更多通知操作'); expect(html).toContain('知道了'); expect(html).not.toContain('每 30 分钟提醒')
  const read = renderToStaticMarkup(<FollowupActions item={{ ...item, read: true }} />)
  expect(read).toContain('已读 · 待处理'); expect(read).toContain('知道了'); expect(read).not.toContain('>标记已读<')
})
it('requires a real task or interaction action and exposes lookup failures', () => {
  const todo = renderToStaticMarkup(<FollowupActions item={{ ...item, acknowledgement: 'task', source: { kind: 'todo', ref: { taskId: 't', reminderAt: 1000 } } }} />)
  expect(todo).toContain('完成任务'); expect(todo).not.toContain('知道了／已阅')
  const question = renderToStaticMarkup(<FollowupActions item={{ ...item, acknowledgement: 'action', source: { kind: 'interaction', interactionId: 'q' }, error: '读取失败' }} />)
  expect(question).toContain('去处理'); expect(question).toContain('读取失败'); expect(question).not.toContain('知道了／已阅')
})
it('retains source navigation for processed reminders without further schedule controls', () => {
  const html = renderToStaticMarkup(<FollowupActions item={{ ...item, status: 'processed', reason: '已明确接收' }} showSource />)
  expect(html).toContain('已阅'); expect(html).not.toContain('已明确接收'); expect(html).toContain('更多通知操作'); expect(html).not.toContain('稍后提醒间隔')
})
it('shows each message read receipt independently from the original reminder and its processing state', () => {
  const message = { id: 'followup', role: 'assistant' as const, content: 'reminder', timestamp: 3000, reminderIds: ['a'], reminderFollowup: true }
  const unread = renderToStaticMarkup(<TrackedReminderActions message={message} items={[{ ...item, read: true }]} onUpdated={() => {}} />)
  expect(unread).toContain('未读 · 待处理')
  expect(unread).toContain('更多通知操作')
  const read = renderToStaticMarkup(<TrackedReminderActions message={{ ...message, reminderReadIds: ['a'] }} items={[{ ...item, status: 'processed' }]} onUpdated={() => {}} />)
  expect(read).toContain('已读 · 已阅')
})
it('restores original message kind, time and body preview on followup cards', () => {
  const original = { id: 'm', role: 'assistant' as const, content: '早上好。我检查了联系人工作。\n小墨完成了第三章草稿，待你查看。', timestamp: 1000, assistantKind: 'greeting' as const, reminderIds: ['a'] }
  const followupMsg = { id: 'f1', role: 'assistant' as const, content: '这条提醒还等你处理。', timestamp: 5000, reminderIds: ['a'], reminderFollowup: true }
  const html = renderToStaticMarkup(<TrackedReminderActions message={followupMsg} allMessages={[original, followupMsg]} items={[{ ...item, label: '早上好。我检查了联系人工作。' }]} onUpdated={() => {}} />)
  expect(html).toContain('日常问候 · 再次提醒')
  expect(html).toContain('notification-card-followup-quote')
  expect(html).not.toContain('查看全文')
  expect(html).toContain('小墨完成了第三章草稿，待你查看。')
})

it('shows ×N badge directly on in-chat notification cards when multiple pending siblings exist, and shows repeat-off state', () => {
  const plan1: ReminderView = { ...item, id: 'p1', messageId: 'm1', label: '早间规划：确定今天最重要的事', acknowledgement: 'task', source: { kind: 'todo', ref: { taskId: 't1', reminderAt: 1000 } } }
  const plan2: ReminderView = { ...item, id: 'p2', messageId: 'm2', label: '早间规划：确定今天最重要的事', acknowledgement: 'task', source: { kind: 'todo', ref: { taskId: 't2', reminderAt: 2000 } }, repeatEnabled: false }
  const message = { id: 'm2', role: 'assistant' as const, content: '任务提醒：早间规划：确定今天最重要的事', timestamp: 2000, assistantKind: 'task' as const, taskReminder: { taskId: 't2', reminderAt: 2000 }, reminderIds: ['p2'] }
  const html = renderToStaticMarkup(<TrackedReminderActions message={message} items={[plan1, plan2]} onUpdated={() => {}} />)
  expect(html).toContain('×2')
  expect(html).toContain('不重复提醒')
})
