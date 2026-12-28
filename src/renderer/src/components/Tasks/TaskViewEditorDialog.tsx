import type { FormEvent } from 'react'
import type { TaskDueRange, TaskGroup, TaskPriority, TaskProject, TaskSortMode } from '../../../../shared/tasks'

export interface TaskViewDraft {
  sortMode?: TaskSortMode
  statusFilter?: 'open' | 'done' | 'all'
  groupId: string | null
  id: string
  name: string
  projectIds: string[]
  priorities: TaskPriority[]
  dueRange: TaskDueRange
}

export const EMPTY_TASK_VIEW_DRAFT: TaskViewDraft = {
  groupId: null,
  id: '',
  name: '',
  projectIds: [],
  priorities: [],
  dueRange: 'any'
}

interface TaskViewEditorDialogProps {
  draft: TaskViewDraft
  groups: TaskGroup[]
  projects: TaskProject[]
  busy: boolean
  error: string
  onChange: (next: TaskViewDraft) => void
  onSubmit: (event: FormEvent) => void
  onClose: () => void
}

export default function TaskViewEditorDialog({
  draft,
  groups,
  projects,
  busy,
  error,
  onChange,
  onSubmit,
  onClose
}: TaskViewEditorDialogProps) {
  return (
    <div
      className="tasks-dialog-backdrop"
      role="presentation"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <div
        className="tasks-dialog tasks-view-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tasks-view-dialog-title"
        onMouseDown={event => event.stopPropagation()}
      >
        <header className="tasks-dialog-header">
          <h2 id="tasks-view-dialog-title">{draft.id ? '编辑视图' : '新建视图'}</h2>
          <button type="button" aria-label="关闭视图弹窗" onClick={onClose}>×</button>
        </header>
        <form className="tasks-form" onSubmit={onSubmit} aria-label={draft.id ? '编辑视图' : '新建视图'}>
          {error && <p role="alert" className="tasks-error">{error}</p>}
          <label className="tasks-view-property">
            <span className="tasks-view-property-name">名称：</span>
            <input
              value={draft.name}
              onChange={e => onChange({ ...draft, name: e.target.value })}
              autoFocus
              aria-label="视图名称"
              placeholder="例如：高优跟进"
            />
          </label>
          <fieldset className="tasks-view-filters">
            <legend>视图范围</legend>
            <label className="tasks-view-property">
              <span className="tasks-view-property-name">分组：</span>
              <select
                aria-label="视图分组"
                value={draft.groupId ?? ''}
                onChange={e => {
                  const groupId = e.target.value || null
                  onChange({
                    ...draft,
                    groupId,
                    projectIds: draft.projectIds.filter(id =>
                      projects.some(project => project.id === id && !project.archivedAt && (!groupId || project.groupId === groupId))
                    )
                  })
                }}
              >
                <option value="">不限</option>
                {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                {draft.groupId && !groups.some(group => group.id === draft.groupId) && (
                  <option value={draft.groupId}>已删除分组</option>
                )}
              </select>
            </label>
            <label className="tasks-view-property">
              <span className="tasks-view-property-name">清单：</span>
              <select
                aria-label="视图清单"
                value={draft.projectIds.length > 1 ? '__existing_multiple__' : draft.projectIds[0] ?? ''}
                onChange={e => {
                  if (e.target.value !== '__existing_multiple__') {
                    onChange({ ...draft, projectIds: e.target.value ? [e.target.value] : [] })
                  }
                }}
              >
                <option value="">不限</option>
                {draft.projectIds.length > 1 && (
                  <option value="__existing_multiple__">已选 {draft.projectIds.length} 个清单（保留原筛选）</option>
                )}
                {projects
                  .filter(project => !project.archivedAt && (!draft.groupId || project.groupId === draft.groupId))
                  .map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                {draft.projectIds.length === 1 && !projects.some(project =>
                  project.id === draft.projectIds[0] && !project.archivedAt && (!draft.groupId || project.groupId === draft.groupId)
                ) && (
                  <option value={draft.projectIds[0]}>原清单（当前不可用）</option>
                )}
              </select>
            </label>
          </fieldset>
          <p className="tasks-tool-title">筛选和排序在视图工具栏中调整，会自动保存到当前视图。</p>
          <div className="tasks-form-actions">
            <button type="button" onClick={onClose}>取消</button>
            <button type="submit" disabled={busy}>{draft.id ? '保存' : '创建'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}
