import TaskIcon from './TaskIcon'
import type { TaskSelection } from './taskData'

interface TasksEmptyStateProps {
  selection: TaskSelection
  selectionTitle: string
  hasPeriodOptions: boolean
  filterCount: number
  viewFilterSaving: boolean
  effectiveStatus: 'open' | 'done' | 'all'
  query: string
  onClearFilters: () => void
  onClearQuery: () => void
  onCreate: () => void
}

export default function TasksEmptyState({
  selection,
  selectionTitle,
  hasPeriodOptions,
  filterCount,
  viewFilterSaving,
  effectiveStatus,
  query,
  onClearFilters,
  onClearQuery,
  onCreate
}: TasksEmptyStateProps) {
  const hasQuery = Boolean(query.trim())

  return (
    <div className="tasks-empty">
      <span className="tasks-empty-icon">
        <TaskIcon name={selection === 'unplanned' ? 'unplanned' : 'task'} />
      </span>
      {filterCount > 0 ? (
        <>
          <h2>当前条件下没有匹配的任务</h2>
          <p>{hasQuery ? '可以调整筛选条件或搜索关键词。' : '可以在工具栏中调整筛选条件。'}</p>
          <div className="tasks-empty-actions">
            <button type="button" className="tasks-empty-action" disabled={viewFilterSaving} onClick={onClearFilters}>
              清除筛选
            </button>
            {hasQuery && (
              <button type="button" className="tasks-empty-action" onClick={onClearQuery}>
                清空搜索
              </button>
            )}
          </div>
        </>
      ) : effectiveStatus === 'done' ? (
        <>
          <h2>{hasQuery ? '没有匹配的已完成任务' : '还没有已完成的任务'}</h2>
          <p>{hasQuery ? '试试其他关键词，或清空搜索。' : '完成的任务会保留在这里，可随时恢复。'}</p>
          {hasQuery && (
            <div className="tasks-empty-actions">
              <button type="button" className="tasks-empty-action" onClick={onClearQuery}>
                清空搜索
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <h2>
            {hasQuery
              ? '没有匹配的任务'
              : hasPeriodOptions
                ? `${selectionTitle}没有匹配的任务`
                : selection === 'unplanned'
                  ? '没有待规划的任务'
                  : selection.startsWith('project:')
                    ? '这个清单还没有任务'
                    : selection.startsWith('view:')
                      ? '这个视图还没有匹配的任务'
                      : '这里没有待办任务'}
          </h2>
          <p>
            {hasQuery
              ? '试试其他关键词，或清空搜索。'
              : selection === 'unplanned'
                ? '未设置开始时间和截止时间的任务会显示在这里。'
                : '点击「新建任务」，记录下一件要做的事。'}
          </p>
          <div className="tasks-empty-actions">
            {hasQuery ? (
              <button type="button" className="tasks-empty-action" onClick={onClearQuery}>
                清空搜索
              </button>
            ) : (
              <button type="button" className="tasks-empty-action tasks-empty-action-primary" onClick={onCreate}>
                <TaskIcon name="plus" />新建任务
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
