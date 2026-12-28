import { useEffect, useState, type ReactNode } from 'react'
import TaskIcon from '../Tasks/TaskIcon'
import ContactDailyOverview from './ContactDailyOverview'
import ContactHandoffs from './ContactHandoffs'
import { AGENT_STATUS, agentUsesPlanner, type AgentOverview, type AgentTopic } from '../../../../shared/agents'
import { taskState } from '../../../../shared/task-state'
import { calendarScheduleLabel } from '../../../../shared/calendar-schedule'
import { taskEndingFacts } from '../../../../shared/task-ending'
import { sanitizeTaskWorkingBrief } from '../../../../shared/task-working-brief'

const time = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })
function duration(ms: number) {
  if (ms > 0 && ms < 1000) return '不足 1 秒'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds} 秒`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds % 3600 / 60)} 分`
}

export default function ContactTaskOverview({ topic, data, visible, children, attention, onWorkSettings }: { topic: AgentTopic; data: AgentOverview; visible: boolean; children?: ReactNode; attention?: ReactNode; onWorkSettings?: () => void }) {
  const metric = data.topicMetrics?.[topic.id]
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (!visible || !metric?.activeRuns) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [visible, metric?.activeRuns])
  const latest = metric?.latestRun ?? data.runs.find(run => run.topicId === topic.id)
  const queued = data.queuedTopicIds?.includes(topic.id)
  const state = taskState(data, topic, now)
  const firstRoundCalls = agentUsesPlanner(data.settings) ? 3 : 2
  const workingBrief = sanitizeTaskWorkingBrief(topic.workingBrief)
  const workingBriefFields: [string, ReactNode][] = workingBrief ? [
    ...(workingBrief.focus ? [['当前焦点', workingBrief.focus] as [string, ReactNode]] : []),
    ...(workingBrief.verifiedFacts.length ? [['已确认结论', workingBrief.verifiedFacts.join('\n')] as [string, ReactNode]] : []),
    ...(workingBrief.rejectedDirections.length ? [['已避开方向', workingBrief.rejectedDirections.join('\n')] as [string, ReactNode]] : []),
    ...(workingBrief.openQuestions.length ? [['待解问题', workingBrief.openQuestions.join('\n')] as [string, ReactNode]] : [])
  ] : []
  const token = (value: number | undefined, reported: number | undefined) => !metric ? '—' : metric.calls === 0 ? '0' : !reported ? '未记录' : `${value!.toLocaleString()}${reported < metric.calls ? '（部分）' : ''}`
  const elapsed = metric ? duration(metric.elapsedMs + Math.max(0, now - metric.measuredAt) * metric.activeRuns) : '—'
  return <ContactTaskOverviewBody
    goal={topic.goal}
    attention={attention}
    prioritizeAttention={state.code === 'waiting'}
    nextStep={topic.nextStep || (topic.calendar ? data.taskSchedule?.[topic.id]?.finishedAt ? '本次安排已执行，可查看历史记录。' : '日历安排已保存，到计划时间后按任务要求执行。' : '尚未安排，执行后由联系人更新。')}
    latest={topic.judgement || '尚未形成判断。'}
    status={state.label}
    statusDescription={state.description}
    values={[elapsed, token(metric?.totalTokens, metric?.totalReported), metric ? `${metric.calls.toLocaleString()} 次` : '—', metric ? `${metric.runs.toLocaleString()} 轮` : '—', token(metric?.inputTokens, metric?.inputReported), token(metric?.outputTokens, metric?.outputReported)]}
    notices={<>{state.recovery && <p className="agent-caption" data-task-recovery role="status">{state.recovery.conditions.join(' ')}</p>}{queued && <p className="agent-caption" role="status">按接单顺序等待，当前任务完成、暂停或等待回复时接续。今日额度不足时保留安排，额度恢复后执行；排队不消耗调用。</p>}
      {queued && data.settings.dailyCalls < firstRoundCalls && <p role="status">首轮需要预留 {firstRoundCalls} 次调用，当前每日上限为 {data.settings.dailyCalls} 次。提高上限后才能继续，等待次日不会解决此限制。{onWorkSettings && <button type="button" onClick={onWorkSettings}>调整工作额度</button>}</p>}
      {queued && data.settings.dailyCalls >= firstRoundCalls && data.settings.dailyCalls - data.callsToday < firstRoundCalls && <p role="status">今日剩余额度不足，次日额度恢复后可继续。{onWorkSettings && <button type="button" onClick={onWorkSettings}>调整工作额度</button>}</p>}</>}
    notes={<><p className="agent-caption">累计耗时为本任务所有轮次的起止时间之和，包含失败、重试、排队和等待回复；运行按钮只显示当前这一轮的耗时。调用次数包含失败和重试。</p>
      {metric && metric.calls > metric.totalReported && <p className="agent-caption">Token 已记录 {metric.totalReported} / {metric.calls} 次调用，历史缺失或供应商未返回的用量未计入。</p>}</>}
    fields={[
      ...taskEndingFacts(topic.ending),
      ...(topic.calendar ? [['日历安排', calendarScheduleLabel(topic.calendar)] as [string, string]] : []),
      ['任务目标', topic.goal], ['约束与边界', topic.constraints || '未设置'], ['当前判断', topic.judgement || '尚未形成判断'], ['下一步', topic.nextStep || '尚未安排'],
      ['使用模型', metric?.models.join('、') || '未记录'], ['搜索调用', metric ? `${metric.searches.toLocaleString()} 次` : '—'],
      ['创建时间', time(topic.createdAt)], ['最近更新', time(topic.updatedAt)], ['最近一轮', latest ? `${time(latest.createdAt)} · ${AGENT_STATUS[latest.status]}` : '尚未执行'], ['任务 ID', topic.id]
    ]}>
    {children}
    <ContactHandoffs active={visible} owner={topic.characterId} topicId={topic.id} />
    {workingBriefFields.length > 0 && (
      <details className="topic-secondary topic-working-brief" data-topic-working-brief>
        <summary>任务活页摘要 · {workingBrief!.verifiedFacts.length} 条结论{workingBrief!.rejectedDirections.length ? ` · ${workingBrief!.rejectedDirections.length} 条避开方向` : ''}</summary>
        <ContactTaskFacts fields={workingBriefFields} />
      </details>
    )}
    <details className="topic-secondary"><summary>工作时间</summary><ContactDailyOverview characterId={topic.characterId} topicId={topic.id} active={visible} timelineOnly /></details>
  </ContactTaskOverviewBody>
}

export function ContactTaskFacts({ fields }: { fields: [string, ReactNode][] }) {
  return <dl className="topic-overview-meta">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}

/** The single overview renderer; callers supply facts, never a second layout. */
export function ContactTaskOverviewBody({ status, statusDescription, values, notices, notes, fields, children, goal, nextStep, latest, attention, prioritizeAttention }: {
  status: string; statusDescription: string; values?: string[]; notices?: ReactNode; notes?: ReactNode; fields: [string, ReactNode][]; children?: ReactNode
  goal?: ReactNode; nextStep?: ReactNode; latest?: ReactNode; attention?: ReactNode
  prioritizeAttention?: boolean
}) {
  const goalContent = goal && <p className="topic-overview-goal"><strong>任务目标</strong>{goal}</p>
  return <div className="topic-overview" data-topic-overview>
    {!prioritizeAttention && goalContent}
    <div className="topic-overview-status"><span className="topic-badge">{status}</span><span>{statusDescription}</span></div>
    {notices}
    {attention}
    {prioritizeAttention && goalContent}
    {nextStep && <p className="topic-next-step"><strong>下一步：</strong>{nextStep}</p>}
    {latest && <div className="topic-latest"><strong>最新进展：</strong>{latest}</div>}
    {children}
    {values ? <details className="topic-secondary topic-usage"><summary>消耗统计 · {values[2]}模型调用 · {values[1]} Token</summary><dl className="topic-metrics">
      <div className="metric-time"><dt><TaskIcon name="clock" />累计耗时</dt><dd data-topic-elapsed>{values[0]}</dd></div>
      <div className="metric-tokens"><dt><TaskIcon name="all" />消耗 Token</dt><dd data-topic-tokens>{values[1]}</dd></div>
      <div className="metric-calls"><dt><TaskIcon name="task" />模型调用</dt><dd data-topic-calls>{values[2]}</dd></div>
      <div className="metric-rounds"><dt><TaskIcon name="list" />执行轮次</dt><dd>{values[3]}</dd></div>
      <div className="metric-input"><dt><TaskIcon name="inbox" />输入 Token</dt><dd>{values[4]}</dd></div>
      <div className="metric-output"><dt><TaskIcon name="done" />输出 Token</dt><dd>{values[5]}</dd></div>
    </dl></details> : <p className="agent-caption" data-task-no-metrics>此任务尚未记录消耗统计。</p>}
    <details className="topic-metric-notes"><summary>统计口径与任务信息</summary>{notes}<ContactTaskFacts fields={fields} /></details>
  </div>
}
