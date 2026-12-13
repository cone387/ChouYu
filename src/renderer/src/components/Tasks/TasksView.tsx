import { foldOverdueOccurrences, OverdueCount, OverdueDetails } from './OverdueTaskCards'
import TaskList from './TaskList'
import { useTaskDrafts } from './useTaskDrafts'
import { emptyDraft, draftFromTask, toInputDate } from './taskDraftSubmission'
import { useTaskCommands } from './useTaskCommands'
import { useTaskData } from './useTaskData'
import { ChecklistDisplayContext } from './TaskCardChecklist'
import TaskFieldEditor, { type EditableTaskField } from './TaskFieldEditor'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { TaskDueRange, TaskGroup, TaskPriority, TaskProject, TaskRecord, TaskSelectField, TaskSelectFieldUpdateInput, TaskSortMode, TaskView, TaskUpdateInput } from '../../../../shared/tasks'
import { DUE_RANGE_LABELS, PRIORITY_LABELS, TASK_SORT_LABELS, compareTasks, isUnplanned, isOverdue, matchesTaskKeyword, matchesTaskSchedule, matchesTaskView, sortTasks, taskScheduleBounds } from '../../../../shared/tasks'
import TasksBoard, { groupTasks, type BoardGroupMode } from './TasksBoard'
import TaskEditorDialog, { type TaskDraft as Draft } from './TaskEditorDialog'
import TaskFieldsDialog from './TaskFieldsDialog'
import TaskCollectionDialog from './TaskCollectionDialog'
import TaskDisplayGroupDialog from './TaskDisplayGroupDialog'
import TaskTrashDialog from './TaskTrashDialog'
import TaskBackupDialog from './TaskBackupDialog'
import TaskViewManageDialog from './TaskViewManageDialog'
import type { TaskConversionDraft } from './taskNavigation'
import type { TaskSource } from '../../../../shared/tasks'
import TaskSourceDialog from './TaskSourceDialog'

import TaskIcon, { type IconName } from './TaskIcon'
import useTaskMenus from './useTaskMenus'
import useTaskLayoutOrder from './useTaskLayoutOrder'
import useTaskViewPreferences from './useTaskViewPreferences'
import useSidebarSplit from './useSidebarSplit'
import { applyTaskOrder, assignTaskToGroup, moveTaskInOrder, recommendedTaskPreferences } from './taskViewPreferences'
import { defaultTaskNavConfig, normalizeTaskNavConfig, parseTaskNavConfig, TASK_VIEW_CONFIG_KEY, type TaskNavConfig } from './taskViewConfig'
import { GROUP_LABELS, taskGroupMove, type BoardColumn } from './taskGrouping'
import { useConfirm } from '../common/ConfirmProvider'
import './Tasks.css'

import type { TaskSelection as Selection, SmartTaskView as SmartView } from './taskData'

const SMART_VIEWS: { id: SmartView; label: string }[] = [
  { id: 'today', label: '今天' },
  { id: 'week', label: '本周' },
  { id: 'unplanned', label: '待规划' },
  { id: 'all', label: '全部' },
  { id: 'overdue', label: '过期' },
  { id: 'done', label: '已完成' }
]

const SMART_ICONS: Record<SmartView, IconName> = { today: 'today', tomorrow: 'today', week: 'week', nextWeek: 'week', overdue: 'clock', unplanned: 'unplanned', all: 'all', done: 'done' }
const SMART_DESCRIPTIONS: Record<SmartView, string> = {
  today: '执行时间覆盖今天的未完成任务，以及今天完成的任务；不包含更早的过期任务。',
  tomorrow: '执行时间覆盖明天的未完成任务，按优先级提前安排。',
  week: '执行时间与本周一至周日相交的未完成任务，以及本周完成的任务。',
  nextWeek: '执行时间与下周一至周日相交的未完成任务，提前安排下一周。',
  unplanned: '开始和截止时间都未设置的任务；安排任一时间后会移出这里。',
  all: '汇总所有清单的任务，默认显示未完成任务。',
  overdue: '截止日期早于今天的任务。',
  done: '已完成任务保留原有清单与时间安排，可以随时恢复。'
}

interface ViewDraft {
  sortMode?: TaskSortMode
  statusFilter?: 'open' | 'done' | 'all'
  groupId: string | null
  id: string
  name: string
  projectIds: string[]
  priorities: TaskPriority[]
  dueRange: TaskDueRange
}

interface NavEntry { key: Selection; label: string; icon: IconName; custom?: TaskView }

const SIDEBAR_COLLAPSED_GROUPS_KEY = 'chouyu:task-sidebar-collapsed-groups:v1'
const emptyViewDraft: ViewDraft = { groupId: null, id: '', name: '', projectIds: [], priorities: [], dueRange: 'any' }

export default function TasksView({ active, focusTaskId, searchRequest, conversionRequest, taskOpenRequest, onRequestConsumed, onOpenChat }: { active: boolean; focusTaskId?: string; searchRequest?: { id: string; done: boolean; query: string; projectId?: string; nonce: number }; conversionRequest?: { id: number; draft: TaskConversionDraft }; taskOpenRequest?: { id: number; taskId: string }; onRequestConsumed?: () => void; onOpenChat?: (id: string) => Promise<void> }) {
  const consumedTaskOpen = useRef<number>()
  const [fieldEdit, setFieldEdit] = useState<{ task: TaskRecord; field: EditableTaskField } | null>(null)
  const editField = (task: TaskRecord, field: EditableTaskField) => { setError(''); setFieldEdit({ task, field }) }
  const [sourcePreview, setSourcePreview] = useState<TaskSource | null>(null)
  const consumedConversion = useRef<number>()
  const layoutOrder = useTaskLayoutOrder()
  const confirm = useConfirm()
  const menusRef = useTaskMenus(active)
  const sidebarRef = useRef<HTMLElement>(null)
  const sidebarSplit = useSidebarSplit(sidebarRef)
  const [closedSidebarGroups, setClosedSidebarGroups] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(SIDEBAR_COLLAPSED_GROUPS_KEY) ?? '[]')
      return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === 'string') : []
    } catch { return [] }
  })
  const [sidebarGroupError, setSidebarGroupError] = useState('')
  const toggleSidebarGroup = (key: string) => {
    const next = closedSidebarGroups.includes(key) ? closedSidebarGroups.filter(item => item !== key) : [...closedSidebarGroups, key]
    setClosedSidebarGroups(next)
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_GROUPS_KEY, JSON.stringify(next))
      setSidebarGroupError('')
    } catch { setSidebarGroupError('分组展开状态暂时无法保存，重启后可能恢复默认。') }
  }
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const sidebarToggleRef = useRef<HTMLButtonElement>(null)
  const toggleSidebar = () => {
    setSidebarCollapsed(value => !value)
    requestAnimationFrame(() => sidebarToggleRef.current?.focus())
  }
  const viewNavRef = useRef<HTMLDivElement>(null)
  const [fitCount, setFitCount] = useState(Number.POSITIVE_INFINITY)
  const [selection, setSelection] = useState<Selection>(() => {
    try {
      const last = localStorage.getItem('chouyu:task-selection') ?? ''
      if (last === 'tomorrow') return 'today'
      if (last === 'nextWeek') return 'week'
      return SMART_VIEWS.some(view => view.id === last) || /^(project|view):.+$/.test(last) ? last as Selection : 'today'
    } catch { return 'today' }
  })
  const navigationSelection = selection === 'tomorrow' ? 'today' : selection === 'nextWeek' ? 'week' : selection
  const weekPeriod = selection === 'nextWeek' ? 'nextWeek' : 'week'
  useEffect(() => { try { localStorage.setItem('chouyu:task-selection', navigationSelection) } catch { /* Preferences report storage errors separately. */ } }, [navigationSelection])
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const preferences = useTaskViewPreferences(selection)
  const { mode, listGrouped, groupMode, groupFieldId, sortMode, hiddenFields, taskOrder, customGroups } = preferences.value
  const [temporaryPriorities, setTemporaryPriorities] = useState<TaskPriority[]>([])
  const [temporaryProjects, setTemporaryProjects] = useState<string[]>([])
  const [temporaryDue, setTemporaryDue] = useState<TaskDueRange>('any')
  const statusFilter = preferences.value.statusFilter
  const effectiveStatus = selection === 'done' ? 'done' : statusFilter
  const { tasks, setTasks, doneTasks, setDoneTasks, totalDone, matchedDone, doneLimit, setDoneLimit, loading, hasLoaded, projects, setProjects,
    views, setViews, fields, groups, setGroups, quarantineNotice, activeView, filterPriorities, filterProjects,
    filterDue, doneCounts, changeSeq, reload, reloadRef } = useTaskData({ selection, setSelection, query, groupMode,
    groupFieldId, customGroups, effectiveStatus, temporaryPriorities, temporaryProjects, temporaryDue, onError: setError }, active)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])
  const [navConfig, setNavConfig] = useState<TaskNavConfig>(() => { try { return parseTaskNavConfig(localStorage.getItem(TASK_VIEW_CONFIG_KEY)) } catch { return defaultTaskNavConfig() } })
  const [navStorageError, setNavStorageError] = useState('')
  const nav = normalizeTaskNavConfig(navConfig, views)
  useEffect(() => {
    try { localStorage.setItem(TASK_VIEW_CONFIG_KEY, JSON.stringify(nav)); setNavStorageError('') }
    catch { setNavStorageError('视图导航配置暂时无法保存，重启后可能恢复默认。') }
  }, [nav])
  const [displayGroupDraft, setDisplayGroupDraft] = useState<{ id: string; name: string } | null>(null)
  useEffect(() => { setDisplayGroupDraft(null) }, [selection])
  const setMode = (value: 'list' | 'board') => preferences.set('mode', value)
  const setGroupFieldId = (value: string | null) => preferences.set('groupFieldId', value)
  const setSortMode = (value: TaskSortMode) => preferences.set('sortMode', value)
  const setHiddenFields = (value: string[] | ((current: string[]) => string[])) => preferences.set('hiddenFields', value)
  const [viewDraft, setViewDraft] = useState<ViewDraft | null>(null)
  const [manageViewsOpen, setManageViewsOpen] = useState(false)
  const [viewFilterSaving, setViewFilterSaving] = useState(false)
  const viewFilterSavePending = useRef(false)
  const saveViewFilters = async (patch: Partial<Pick<TaskView, 'priorities' | 'projectIds' | 'dueRange'>>) => {
    if (!activeView || viewFilterSavePending.current) return
    const id = activeView.id
    viewFilterSavePending.current = true
    setViewFilterSaving(true); setError('')
    try {
      const saved = await window.electronAPI.tasks.updateView(id, patch)
      setViews(current => current.map(view => view.id === id ? saved : view))
      reloadRef.current()
    } catch (reason) { setError(String(reason)) }
    finally { viewFilterSavePending.current = false; setViewFilterSaving(false) }
  }
  const setFilterPriorities = (value: TaskPriority[]) => { if (activeView) void saveViewFilters({ priorities: value }); else setTemporaryPriorities(value) }
  const setFilterProjects = (value: string[]) => { if (activeView) void saveViewFilters({ projectIds: value }); else setTemporaryProjects(value) }
  const setFilterDue = (value: TaskDueRange) => { if (activeView) void saveViewFilters({ dueRange: value }); else setTemporaryDue(value) }
  const setStatusFilter = (value: 'open' | 'done' | 'all') => preferences.set('statusFilter', value)
  const filterCount = Number(filterPriorities.length > 0) + Number(filterProjects.length > 0) + Number(filterDue !== 'any')
  const clearFilters = () => { setTemporaryPriorities([]); setTemporaryProjects([]); setTemporaryDue('any') }
  const clearCurrentFilters = () => { if (activeView) void saveViewFilters({ priorities: [], projectIds: [], dueRange: 'any' }); else clearFilters() }
  const displayFields = fields.filter(field => !hiddenFields.includes(field.id))
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const [revealGroupId, setRevealGroupId] = useState<string | null>(null)
  const [groupRenaming, setGroupRenaming] = useState<TaskGroup | null>(null)
  const [newGroup, setNewGroup] = useState<string | null>(null)
  const [projectGroupId, setProjectGroupId] = useState('')
  const [projectBusy, setProjectBusy] = useState(false)
  const [newProject, setNewProject] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string; original: string; favorite: boolean } | null>(null)
  const [fieldsOpen, setFieldsOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [backupOpen, setBackupOpen] = useState(false)
  const taskRefs = useRef<Record<string, HTMLLIElement | null>>({})
  useEffect(() => {
    if (!revealGroupId || sidebarCollapsed) return
    const element = groupRefs.current[revealGroupId]
    if (!element) return
    element.scrollIntoView({ block: 'nearest' })
    setRevealGroupId(null)
  }, [revealGroupId, sidebarCollapsed, groups])

  useEffect(() => { if (focusTaskId) { setSelection('all'); setQuery(''); clearFilters(); preferences.update('all', { mode: 'list', statusFilter: 'open' }) } }, [focusTaskId])
  useEffect(() => {
    if (!searchRequest) return
    const targetSelection: Selection = searchRequest.projectId ? `project:${searchRequest.projectId}` : searchRequest.done ? 'done' : 'all'
    setSelection(targetSelection); setQuery(searchRequest.done ? searchRequest.query : ''); clearFilters(); preferences.update(targetSelection, { mode: 'list', statusFilter: searchRequest.done ? 'done' : 'open' })
  }, [searchRequest])
  useEffect(() => {
    if (!active || !focusTaskId) return
    const element = taskRefs.current[focusTaskId]
    if (!element) return
    element.scrollIntoView({ block: 'center' })
    element.focus({ preventScroll: true })
  }, [active, focusTaskId, tasks, doneTasks, selection, searchRequest])

  const now = Date.now()
  const matchesSelection = (task: TaskRecord, target: Selection): boolean => {
    if (target.startsWith('project:')) return task.projectId === target.slice('project:'.length)
    if (target !== 'done' && projects.some(project => project.id === task.projectId && project.archivedAt)) return false
    if (target.startsWith('view:')) {
      const view = views.find(item => item.id === target.slice('view:'.length))
      return view ? matchesTaskView(task, view, now, projects) : false
    }
    if (target === 'today' || target === 'tomorrow' || target === 'week' || target === 'nextWeek') return matchesTaskSchedule(task, target, now)
    // Other scopes keep their existing date filters when browsing completed tasks.
    if (task.status === 'done') task = { ...task, status: 'open' }
    if (target === 'overdue') return isOverdue(task, now)
    if (target === 'unplanned') return isUnplanned(task)
    if (target === 'done') return false
    return true
  }
  const keyword = query.trim().toLocaleLowerCase()
  const matchesKeywordAndFilter = (task: TaskRecord): boolean =>
    matchesTaskKeyword(task, keyword) &&
    (Boolean(activeView) || matchesTaskView({ ...task, status: 'open' }, { priorities: filterPriorities, projectIds: filterProjects, dueRange: filterDue }, now))
  const visible = (effectiveStatus === 'done' ? [] : tasks).filter(task => matchesKeywordAndFilter(task) && matchesSelection(task, selection))
    .sort((a, b) => compareTasks(a, b, now))
  // Recheck the current scope while its paginated history request is still in flight.
  const doneVisible = effectiveStatus !== 'open' ? doneTasks.filter(task => matchesKeywordAndFilter(task) &&
    (selection === 'done' || matchesSelection(task, selection))) : []
  const sortedByMode = sortTasks([...visible, ...(selection === 'done' ? [] : doneVisible)], sortMode, now)
  const sorted = sortMode === 'manual' ? applyTaskOrder(sortedByMode, taskOrder) : sortedByMode
  const countFor = (target: Selection) => {
    if (target === 'done') return selection === 'done' && (Boolean(keyword) || filterCount > 0) ? matchedDone : totalDone
    const scope = target === navigationSelection ? selection : target
    return tasks.filter(task => task.status === 'open' && matchesKeywordAndFilter(task) && matchesSelection(task, scope)).length
  }
  const boardGroupMode: BoardGroupMode = groupMode === 'field' && !fields.some(field => field.id === groupFieldId) ? 'priority' : groupMode

  const { draft, setDraft, busy, setBusy, taskDialogRef, submitDraft } = useTaskDrafts({ active, preferences, menusRef,
    fields, projectBusy, selection, effectiveStatus, matchesKeywordAndFilter, matchesSelection,
    reload: () => reloadRef.current(), onError: setError, onNotice: setNotice })
  useEffect(() => {
    if (!active || (!draft && !viewDraft && !fieldsOpen && !manageViewsOpen)) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || draft || document.querySelector('dialog:modal')) return
      event.preventDefault()
      event.stopPropagation()
      if (!busy && !projectBusy) {
        if (fieldsOpen) setFieldsOpen(false)
        else if (manageViewsOpen) setManageViewsOpen(false)
        else if (viewDraft) setViewDraft(null)
        // The task editor handles Escape and unsaved changes itself.
      }
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [active, draft, viewDraft, fieldsOpen, manageViewsOpen, busy, projectBusy])
  const { actionLock, actionPending, setActionPending, performAction, complete, reopen, remove } = useTaskCommands({
    reload: () => reloadRef.current(), changeSeq, onError: setError, onNotice: setNotice, confirm
  })
  const deleteOverdueSeries = async (seriesId: string, members: TaskRecord[]) => {
    if (!await confirm({ title: '删除逾期记录', message: `将这 ${members.length} 期逾期记录移入回收站？不会计入已完成统计，之后可从回收站恢复。`, confirmLabel: `删除全部 ${members.length} 期` })) return
    void performAction(() => window.electronAPI.tasks.deleteOverdue(seriesId, members.map(task => task.id)))
  }
  const archiveProject = (project: TaskProject) => {
    void performAction(async () => {
      await window.electronAPI.tasks.archiveProject(project.id, true)
      setSelection(current => current === `project:${project.id}` ? 'all' : current)
    })
  }
  const removeProject = async (project: TaskProject) => {
    if (!await confirm({ title: '删除清单', message: `将清单「${project.name}」及其中的全部任务（包括已完成任务）移入回收站？之后可以一起恢复。`, confirmLabel: '删除清单和任务' })) return
    void performAction(async () => {
      await window.electronAPI.tasks.deleteProject(project.id)
      setSelection(current => current === `project:${project.id}` ? 'all' : current)
    })
  }
  const submitProject = (event: FormEvent) => {
    event.preventDefault()
    const name = newProject?.trim()
    if (!name || projectBusy) return
    setProjectBusy(true); setError('')
    void window.electronAPI.tasks.createProject(name, projectGroupId || null)
      .then(() => { setNewProject(null); reloadRef.current() })
      .catch(reason => setError(String(reason))).finally(() => setProjectBusy(false))
  }
  const submitGroup = (event: FormEvent) => {
    event.preventDefault()
    if (!newGroup?.trim() || projectBusy) return
    setProjectBusy(true); setError('')
    void window.electronAPI.tasks.createGroup(newGroup.trim())
      .then(group => {
        setGroups(current => [...current.filter(item => item.id !== group.id), group])
        setSidebarCollapsed(false); setRevealGroupId(group.id)
        setNewGroup(null)
        reloadRef.current()
      })
      .catch(reason => setError(String(reason))).finally(() => setProjectBusy(false))
  }

  const submitGroupRename = (event: FormEvent) => {
    event.preventDefault()
    if (!groupRenaming?.name.trim() || projectBusy) return
    setProjectBusy(true); setError('')
    void window.electronAPI.tasks.renameGroup(groupRenaming.id, groupRenaming.name.trim())
      .then(() => { setGroupRenaming(null); reloadRef.current() })
      .catch(reason => setError(String(reason))).finally(() => setProjectBusy(false))
  }
  const removeGroup = async (group: TaskGroup) => {
    let deleteContents = true
    if (!await confirm({ title: '删除分组', message: `将分组「${group.name}」移入回收站？勾选下方选项会同时移入其中全部清单（含已归档）和任务（含已完成）。取消勾选则保留清单和任务，并移到默认分组。可从回收站恢复。`, confirmLabel: '删除分组',
      checkbox: { label: '同时删除其中的全部清单和任务', defaultChecked: true, onChange: checked => { deleteContents = checked } }
    })) return
    void performAction(async () => {
      await window.electronAPI.tasks.deleteGroup(group.id, deleteContents)
      if (deleteContents && projects.some(project => project.groupId === group.id && selection === `project:${project.id}`)) setSelection('all')
    })
  }
  const startGroupProject = (group: TaskGroup) => {
    setProjectGroupId(group.id); setNewProject(''); setNewGroup(null); setGroupRenaming(null); setError('')
  }
  const createDraftProject = async (name: string, groupId: string): Promise<TaskProject | null> => {
    if (projectBusy) return null
    setProjectBusy(true); setError('')
    try {
      const project = await window.electronAPI.tasks.createProject(name, groupId)
      setProjects(current => [...current.filter(item => item.id !== project.id), project])
      return project
    } finally { setProjectBusy(false) }
  }

  const submitRename = (event: FormEvent) => {
    event.preventDefault()
    const target = renaming
    setRenaming(null)
    const name = target?.name.trim()
    if (!target || !name || name === target.original) return
    void window.electronAPI.tasks.renameProject(target.id, name).then(() => reloadRef.current()).catch(reason => setError(String(reason)))
  }
  const submitViewDraft = (event: FormEvent) => {
    event.preventDefault()
    if (!viewDraft || busy) return
    const name = viewDraft.name.trim()
    if (!name) { setError('视图名称不能为空。'); return }
    const input = { name, groupId: viewDraft.groupId, projectIds: viewDraft.projectIds, priorities: viewDraft.priorities, dueRange: viewDraft.dueRange }
    setBusy(true); setError('')
    const request = viewDraft.id
      ? window.electronAPI.tasks.updateView(viewDraft.id, input)
      : window.electronAPI.tasks.createView(input)
    void request
      .then(saved => {
        if (!viewDraft.id) {
          preferences.update(`view:${saved.id}`, { sortMode: viewDraft.sortMode ?? 'smart', statusFilter: viewDraft.statusFilter ?? 'open' })
          setViews(current => [...current.filter(view => view.id !== saved.id), saved])
          setSelection(`view:${saved.id}`)
        }
        setViewDraft(null); reloadRef.current()
      })
      .catch(reason => setError(String(reason)))
      .finally(() => setBusy(false))
  }
  const removeView = async (view: TaskView) => {
    if (!await confirm({ title: '删除视图', message: `删除视图「${view.name}」？任务本身不受影响。` })) return
    void performAction(async () => { await window.electronAPI.tasks.deleteView(view.id); setSelection(current => current === `view:${view.id}` ? 'today' : current) })
  }
  const saveField = async (id: string | null, input: TaskSelectFieldUpdateInput): Promise<TaskSelectField> => {
    setBusy(true); setError('')
    try {
      const saved = id
        ? await window.electronAPI.tasks.updateField(id, input)
        : await window.electronAPI.tasks.createField({ name: input.name ?? '', options: input.options?.map(option => typeof option === 'string' ? option : option.name) })
      reloadRef.current()
      return saved
    } catch (reason) {
      setError(String(reason))
      throw reason
    } finally { setBusy(false) }
  }
  const createDraft = (patch: TaskUpdateInput = {}): Draft => {
    const view = selection.startsWith('view:') ? views.find(item => item.id === selection.slice(5)) : undefined
    const candidate = selection.startsWith('project:') ? selection.slice(8) : view?.projectIds.length === 1 ? view.projectIds[0] : ''
    const projectId = projects.some(project => project.id === candidate && !project.archivedAt) ? candidate : projects.find(project => project.isDefault)?.id ?? ''
    const viewDueRange = view?.dueRange
    const futurePeriod = selection === 'tomorrow' || selection === 'nextWeek' ? selection : viewDueRange === 'tomorrow' || viewDueRange === 'nextWeek' ? viewDueRange : null
    const dueDate = futurePeriod ? toInputDate(taskScheduleBounds(futurePeriod, Date.now())[0]) : selection === 'today' || selection === 'week' || viewDueRange === 'today' || viewDueRange === 'week' ? toInputDate(Date.now()) : ''
    const priority = filterPriorities.length === 1 ? filterPriorities[0] : view?.priorities.length === 1 ? view.priorities[0] : emptyDraft.priority
    return { ...emptyDraft, projectId, dueDate: patch.dueAt != null ? toInputDate(patch.dueAt) : dueDate, priority, title: patch.title ?? '', ...(patch.projectId ? { projectId: patch.projectId } : {}), ...(patch.priority ? { priority: patch.priority } : {}), customFields: Object.fromEntries(Object.entries(patch.customFields ?? {}).filter((entry): entry is [string, string] => entry[1] !== null)) }
  }
  const startCreate = () => { setError(''); setDraft(createDraft()) }
  useEffect(() => {
    if (!active || !taskOpenRequest || consumedTaskOpen.current === taskOpenRequest.id || !projects.length) return
    consumedTaskOpen.current = taskOpenRequest.id
    onRequestConsumed?.()
    void window.electronAPI.tasks.get(taskOpenRequest.taskId).then(task => {
      if (!task) { setNotice('任务已删除或不在当前数据中，可到回收站查看。'); return }
      setSelection(task.projectId ? `project:${task.projectId}` : 'all')
      setQuery(''); clearFilters(); setError(''); setDraft(draftFromTask(task))
    }).catch(reason => setError(String(reason)))
  }, [active, taskOpenRequest, projects.length])
  useEffect(() => {
    if (!active || !conversionRequest || consumedConversion.current === conversionRequest.id || !projects.length) return
    consumedConversion.current = conversionRequest.id
    onRequestConsumed?.()
    const value = conversionRequest.draft
    setError(''); setDraft({ ...emptyDraft, projectId: projects.find(project => project.isDefault)?.id ?? '', title: value.title.slice(0, 200), note: value.note.slice(0, 2000), source: value.source })
  }, [active, conversionRequest, projects])
  const removeField = async (field: TaskSelectField) => {
    if (busy) return
    setBusy(true); setError('')
    try {
      await window.electronAPI.tasks.deleteField(field.id)
      if (groupFieldId === field.id) setGroupFieldId(null)
      reloadRef.current()
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(false) }
  }

  const startNewGroup = () => { setNewGroup(''); setNewProject(null); setGroupRenaming(null); setError('') }
  const startDisplayGroup = () => { setDisplayGroupDraft({ id: '', name: '' }); setError('') }
  const saveDisplayGroup = (name: string): string | void => {
    if (!displayGroupDraft) return
    if (customGroups.some(group => group.id !== displayGroupDraft.id && group.name === name)) return '当前视图已有同名分组。'
    const id = displayGroupDraft.id || crypto.randomUUID()
    preferences.update(selection, current => ({ ...current, listGrouped: true, groupMode: 'custom', groupFieldId: null,
      customGroups: displayGroupDraft.id ? current.customGroups.map(group => group.id === id ? { ...group, name } : group) : [...current.customGroups, { id, name, taskIds: [] }]
    }))
    setDisplayGroupDraft(null)
  }
  const deleteDisplayGroup = async (id: string) => {
    const group = customGroups.find(item => item.id === id)
    if (!group) return
    const scope = selection
    if (!await confirm({ title: '删除任务分组', message: `删除「${group.name}」？组内任务会保留并移到当前视图的“未分组”。`, confirmLabel: '删除分组' })) return
    preferences.update(scope, current => ({ ...current, customGroups: current.customGroups.filter(item => item.id !== id) }))
  }
  const renameDisplayGroup = (id: string) => {
    const group = customGroups.find(item => item.id === id)
    if (boardGroupMode === 'custom' && group) setDisplayGroupDraft({ id, name: group.name })
  }
  const renderDisplayGroupActions = (id: string) => {
    const group = customGroups.find(item => item.id === id)
    if (boardGroupMode !== 'custom' || !group) return null
    return <details className="tasks-item-menu tasks-display-group-menu">
      <summary aria-label={`管理任务分组 ${group.name}`} title="管理任务分组"><TaskIcon name="more" /></summary>
      <div className="tasks-item-menu-popover">
        <button type="button" onClick={() => renameDisplayGroup(id)}>重命名分组</button>
        <button type="button" className="tasks-item-menu-danger" onClick={() => void deleteDisplayGroup(id)}>删除分组</button>
      </div>
    </details>
  }
  const openProject = (id: string) => setSelection(`project:${id}`)
  const groupingValue = (mode === 'list' || selection === 'done') && !listGrouped ? 'none' : boardGroupMode === 'field' ? `field:${groupFieldId ?? ''}` : boardGroupMode

  const applyGrouping = (value: string) => {
    setDisplayGroupDraft(null)
    preferences.update(selection, value === 'none' ? { listGrouped: false } : {
      listGrouped: true,
      groupMode: value.startsWith('field:') ? 'field' : value as BoardGroupMode,
      groupFieldId: value.startsWith('field:') ? value.slice('field:'.length) : null,
      ...(value === 'status' ? { statusFilter: 'all' as const } : {})
    })
  }
  const restoreRecommendedGrouping = () => {
    const recommended = recommendedTaskPreferences(selection)
    preferences.update(selection, { listGrouped: recommended.listGrouped, groupMode: recommended.groupMode,
      groupFieldId: null, sortMode: recommended.sortMode, statusFilter: recommended.statusFilter, taskOrder: [] })
    layoutOrder.save(JSON.stringify([selection, recommended.groupMode, null]), [])
    setCollapsedGroups({}); clearFilters()
  }
  const closeCollectionDialog = () => { setNewGroup(null); setNewProject(null); setGroupRenaming(null); setError('') }
  const collectionDialogOpen = newGroup !== null || newProject !== null || groupRenaming !== null

  const orderedTasks = selection === 'done' ? (sortMode === 'manual' ? applyTaskOrder(doneVisible, taskOrder) : sortTasks(doneVisible, sortMode, now)) : sorted
  const { cards: listTasks, counts: overdueCounts, series } = foldOverdueOccurrences(orderedTasks, tasks, now, focusTaskId)
  const [detailSeries, setDetailSeries] = useState<string | null>(null)
  const detailMembers = detailSeries ? series.get(detailSeries) : undefined
  if (detailSeries && (!detailMembers || detailMembers.length < 2)) setDetailSeries(null)
  const renderOverdueCount = (task: TaskRecord) => {
    const count = overdueCounts.get(task.id)
    return count ? <OverdueCount count={count} onClick={() => setDetailSeries(task.recurrenceSeriesId!)} /> : null
  }
  const columnOrderScope = JSON.stringify([selection, boardGroupMode, boardGroupMode === 'field' ? groupFieldId : null])
  const orderedGroups = layoutOrder.sort('sidebar:groups', groups, group => group.id)
  const sidebarGroupIds = orderedGroups.map(group => group.id)
  const orderedProjects = orderedGroups.flatMap(group => layoutOrder.sort(`sidebar:projects:${group.id}`, projects.filter(project => project.groupId === group.id).sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault))), project => project.id))
  const groupingProjects = [...orderedProjects, ...projects.filter(project => !orderedProjects.some(item => item.id === project.id))]
  const listColumns = layoutOrder.sort(columnOrderScope, groupTasks(listTasks, groupingProjects, fields, boardGroupMode, groupFieldId, now, customGroups, doneCounts, weekPeriod), column => column.key)
    .filter(column => column.totalCount > 0 || (boardGroupMode !== 'week' && !(boardGroupMode === 'priority' && selection === 'unplanned')))
    .map(column => boardGroupMode === 'status' && column.key === 'done' && sortMode !== 'manual' ? { ...column, tasks: sortTasks(column.tasks, 'completed', now) } : column)
  const columnIds = listColumns.map(column => column.key)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [favoriteSaving, setFavoriteSaving] = useState<string[]>([])
  const favoritePending = useRef(new Set<string>())
  const favoriteProjects = orderedProjects.filter(project => project.isFavorite && !project.archivedAt)
  const toggleFavorite = async (project: TaskProject) => {
    if (favoritePending.current.has(project.id)) return
    favoritePending.current.add(project.id)
    setFavoriteSaving([...favoritePending.current])
    try {
      const saved = await window.electronAPI.tasks.favoriteProject(project.id, !project.isFavorite)
      setProjects(current => current.map(item => item.id === saved.id ? saved : item))
    } catch (reason) { setError(`喜欢状态保存失败：${String(reason)}`) }
    finally { favoritePending.current.delete(project.id); setFavoriteSaving([...favoritePending.current]) }
  }

  const renderProject = (project: TaskProject, favorite = false) => {
    const id = `project:${project.id}` as Selection
    const projectScope = `sidebar:projects:${project.groupId ?? ""}`
    const projectIds = layoutOrder.sort(projectScope, projects.filter(item => !item.archivedAt && item.groupId === project.groupId).sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault))), item => item.id).map(item => item.id)
    return <li key={project.id} {...(favorite ? {} : layoutOrder.drop(projectScope, project.id, projectIds))} data-project-id={favorite ? undefined : project.id} data-favorite-project-id={favorite ? project.id : undefined} className={`tasks-nav-row${project.isDefault ? ' tasks-inbox-row' : ''}`} data-selected={selection === id || undefined}>
      {renaming?.id === project.id && renaming.favorite === favorite
        ? <form className="tasks-new-project-form" onSubmit={submitRename}>
            <input value={renaming.name} autoFocus aria-label={`重命名 ${project.name}`} placeholder="清单名称"
              onChange={e => setRenaming({ ...renaming, name: e.target.value })}
              onKeyDown={e => { if (e.key === 'Escape') setRenaming(null) }} />
            <button type="button" className="tasks-new-project-cancel" aria-label={`取消重命名 ${project.name}`} onClick={() => setRenaming(null)}>取消</button>
          </form>
        : <>

            <button type="button" className="tasks-project-select" {...(favorite ? {} : layoutOrder.handle(projectScope, project.id, projectIds))} aria-current={selection === id || undefined} onClick={() => setSelection(id)}><TaskIcon name={project.isDefault ? 'inbox' : 'task'} /><span className="tasks-nav-label">{project.name}</span></button>
            <details className="tasks-project-menu">
              <summary aria-label={`管理清单 ${project.name}`} title="管理清单"><TaskIcon name="more" /></summary>
              <div className="tasks-item-menu-popover">
                <button type="button" disabled={favoriteSaving.includes(project.id)} aria-label={`${project.isFavorite ? '取消喜欢' : '标记为喜欢'} ${project.name}`} onClick={() => void toggleFavorite(project)}><TaskIcon name="heart" />{project.isFavorite ? '取消喜欢' : '标记为喜欢'}</button>
                <button type="button" aria-label={`重命名 ${project.name}`} onClick={() => setRenaming({ id: project.id, name: project.name, original: project.name, favorite })}><TaskIcon name="edit" />重命名</button>
                {!project.isDefault && <><label>移至分组<select className="tasks-move-project-select" aria-label={`移动清单 ${project.name} 到分组`} value={project.groupId ?? ''} onChange={e => void window.electronAPI.tasks.moveProject(project.id, e.target.value || null).then(() => reloadRef.current()).catch(reason => setError(String(reason)))}>
                  {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                </select></label>
                <button type="button" aria-label={`归档 ${project.name}`} onClick={() => archiveProject(project)}><TaskIcon name="archive" />归档清单</button>
                <button type="button" className="tasks-item-menu-danger" aria-label={`删除清单 ${project.name}`} onClick={() => removeProject(project)}><TaskIcon name="trash" />删除清单</button></>}
              </div>
            </details>
          </>}
    </li>
  }
  const periodOptions: { id: SmartView; label: string }[] | null = navigationSelection === 'today'
    ? [{ id: 'today', label: '今天' }, { id: 'tomorrow', label: '明天' }]
    : navigationSelection === 'week' ? [{ id: 'week', label: '本周' }, { id: 'nextWeek', label: '下周' }] : null
  const periodBounds = periodOptions ? taskScheduleBounds(selection as 'today' | 'tomorrow' | 'week' | 'nextWeek', now) : null
  const periodDate = (at: number) => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(at)
  const selectionTitle = periodOptions?.find(view => view.id === selection)?.label ?? SMART_VIEWS.find(view => view.id === selection)?.label
    ?? (selection.startsWith('project:') ? projects.find(project => project.id === selection.slice(8))?.name : views.find(view => view.id === selection.slice(5))?.name)
    ?? '任务'

  const navEntries: NavEntry[] = nav.order.flatMap(key => {
    if (key.startsWith('view:')) {
      const custom = views.find(item => `view:${item.id}` === key)
      return custom ? [{ key: key as Selection, label: custom.name, icon: 'filter' as IconName, custom }] : []
    }
    const smart = SMART_VIEWS.find(item => item.id === key)
    return smart ? [{ key: smart.id as Selection, label: smart.label, icon: SMART_ICONS[smart.id] }] : []
  })
  const visibleNavEntries = navEntries.filter(entry => !nav.hidden.includes(entry.key))
  const hiddenNavEntries = navEntries.filter(entry => nav.hidden.includes(entry.key))
  const shownNavEntries = visibleNavEntries.slice(0, fitCount)
  const overflowNavEntries = visibleNavEntries.slice(fitCount)
  const collapsedNavKeys = new Set([...nav.hidden, ...overflowNavEntries.map(entry => entry.key)])
  const hiddenViewSelected = collapsedNavKeys.has(selection.startsWith('view:') ? selection : navigationSelection)

  useEffect(() => {
    const sidebar = sidebarRef.current
    if (!sidebar || !active || sidebarCollapsed) return
    const update = () => {
      if (window.innerWidth <= 640) { setFitCount(3); return }
      const list = viewNavRef.current?.querySelector<HTMLElement>('ul')
      const row = viewNavRef.current?.querySelector<HTMLElement>('ul > li')
      const more = viewNavRef.current?.querySelector<HTMLElement>('.tasks-more-views')
      const rowHeight = (row?.offsetHeight ?? 38) + (parseFloat(getComputedStyle(list ?? document.body).rowGap) || 0)
      const moreHeight = more?.offsetHeight || 44
      const headerHeight = sidebar.querySelector('header')?.getBoundingClientRect().height ?? 44
      const budget = sidebarSplit.height ?? Math.min(sidebar.clientHeight * .52, sidebar.clientHeight - headerHeight - 120)
      setFitCount(Math.max(1, Math.floor((budget - moreHeight) / rowHeight)))
    }
    const observer = new ResizeObserver(update)
    observer.observe(sidebar)
    update()
    return () => observer.disconnect()
  }, [active, sidebarCollapsed, sidebarSplit.height, sidebarRef, visibleNavEntries.length])

  const taskGroupKey = (id: string) => listColumns.find(column => column.tasks.some(task => task.id === id))?.key
  const canMoveToColumn = (id: string, column: BoardColumn) => {
    const task = listTasks.find(item => item.id === id)
    return !actionPending && !!task && taskGroupMove(task, boardGroupMode, column, taskGroupKey(id) === column.key) !== null
  }
  const canReorderListTask = (id: string, target: string) => id !== target && listTasks.some(task => task.id === id)
    && (!listGrouped || listColumns.some(column => column.key === taskGroupKey(target) && canMoveToColumn(id, column)))
  const persistTaskMove = async (id: string, patch: TaskUpdateInput, target: string | null, after: boolean, groupId?: string) => {
    if (actionLock.current) return
    const task = listTasks.find(item => item.id === id)
    if (!task || id === target) return
    const column = groupId === undefined ? undefined : groupTasks(listTasks, groupingProjects, fields, boardGroupMode, groupFieldId, now, customGroups, undefined, weekPeriod).find(item => item.key === groupId)
    const plan = column ? taskGroupMove(task, boardGroupMode, column, taskGroupKey(id) === groupId) : { patch }
    if (!plan) return
    actionLock.current = true; setActionPending(true)
    try {
      let saved = task
      if (plan.status && plan.status !== task.status) {
        saved = await window.electronAPI.tasks[plan.status === 'done' ? 'complete' : 'reopen'](id)
      } else if (Object.keys(plan.patch).length) saved = await window.electronAPI.tasks.update(id, plan.patch)
      if (saved !== task) {
        setTasks(current => [...current.filter(item => item.id !== id), ...(saved.status === 'open' ? [saved] : [])])
        setDoneTasks(current => [...current.filter(item => item.id !== id), ...(saved.status === 'done' ? [saved] : [])])
      }
      const visibleIds = listTasks.map(item => item.id)
      preferences.update(selection, current => ({ ...current, sortMode: 'manual',
        taskOrder: moveTaskInOrder(current.sortMode === 'manual' ? current.taskOrder : visibleIds, visibleIds, id, target, after),
        customGroups: boardGroupMode === 'custom' && groupId !== undefined ? assignTaskToGroup(current.customGroups, id, groupId) : current.customGroups
      }))
      if (saved !== task) reloadRef.current()
    } finally { actionLock.current = false; setActionPending(false) }
  }
  const moveListTask = (id: string, target: string | null, after: boolean, groupId?: string) => {
    void persistTaskMove(id, {}, target, after, listGrouped ? groupId : undefined).catch(reason => setError(`移动失败：${String(reason)}`))
  }

  const isBoardMode = selection !== 'done' && mode === 'board'
  const canCreateDisplayGroup = (mode === 'list' && !listGrouped) || boardGroupMode === 'custom'
  const listIsEmpty = (selection === 'done' ? doneVisible.length : sorted.length) === 0
  const headingIcon: IconName = selection in SMART_ICONS
    ? SMART_ICONS[selection as SmartView]
    : selection.startsWith('view:')
    ? 'filter'
    : selection.startsWith('project:') && projects.find(project => project.id === selection.slice(8))?.isDefault
    ? 'inbox'
    : 'task'

  return <ChecklistDisplayContext.Provider value={{ scope: selection, expanded: preferences.value.expandChecklist }}><div className="tasks-view" ref={menusRef}>
    <aside id="tasks-sidebar" className="tasks-sidebar" aria-label="任务视图筛选" hidden={sidebarCollapsed} ref={sidebarRef}>
      <header className="tasks-sidebar-title"><span>任务</span><button ref={sidebarCollapsed ? undefined : sidebarToggleRef} type="button" className="tasks-sidebar-toggle" aria-label="收起任务侧栏" title="收起任务侧栏" aria-expanded="true" aria-controls="tasks-sidebar" onClick={toggleSidebar}><TaskIcon name="sidebar" /></button></header>
      <div ref={viewNavRef} className="tasks-sidebar-view-nav" role="region" aria-label="视图选择" style={sidebarSplit.height === null ? undefined : { maxHeight: sidebarSplit.height }}>
        <ul role="list" className="tasks-smart-views">
          {shownNavEntries.map(entry => <li key={entry.key}>
            <button type="button" data-view-selection={entry.key} aria-current={navigationSelection === entry.key || selection === entry.key || undefined} onClick={() => setSelection(entry.key)}><TaskIcon name={entry.icon} /><span className="tasks-nav-label">{entry.label}</span><span className="tasks-count">{countFor(entry.key)}</span></button>
          </li>)}
        </ul>
        <details className="tasks-tool-menu tasks-more-views">
          <summary aria-label="更多" title={hiddenViewSelected ? `${selectionTitle} · 更多` : '更多'} data-active={hiddenViewSelected || undefined}><TaskIcon name="more" /><span className="tasks-nav-label">{hiddenViewSelected ? selectionTitle : '更多'}</span><TaskIcon name="chevron" /></summary>
          <div className="tasks-item-menu-popover tasks-more-views-popover" role="group" aria-label="更多视图选择">
            <button type="button" className="tasks-more-view-create" onClick={() => setManageViewsOpen(true)}><TaskIcon name="fields" />管理视图</button>
            {[...hiddenNavEntries, ...overflowNavEntries].map(entry => entry.custom
              ? <div className="tasks-more-view-row" key={entry.key}>
                <button type="button" data-view-selection={entry.key} aria-current={selection === entry.key || undefined} onClick={() => setSelection(entry.key)} title={entry.label}><TaskIcon name={entry.icon} /><span className="tasks-nav-label">{entry.label}</span><span className="tasks-count">{countFor(entry.key)}</span></button>
                <button type="button" className="tasks-more-view-action" aria-label={`编辑视图 ${entry.label}`} title="编辑视图" onClick={() => setViewDraft({ id: entry.custom!.id, groupId: entry.custom!.groupId ?? null, name: entry.custom!.name, projectIds: [...entry.custom!.projectIds], priorities: [...entry.custom!.priorities], dueRange: entry.custom!.dueRange })}><TaskIcon name="edit" /></button>
                <button type="button" className="tasks-more-view-action tasks-item-menu-danger" aria-label={`删除视图 ${entry.label}`} title="删除视图" onClick={() => removeView(entry.custom!)}><TaskIcon name="trash" /></button>
              </div>
              : <button key={entry.key} type="button" data-view-selection={entry.key} aria-current={navigationSelection === entry.key || selection === entry.key || undefined} onClick={() => setSelection(entry.key)}><TaskIcon name={entry.icon} /><span className="tasks-nav-label">{entry.label}</span><span className="tasks-count">{countFor(entry.key)}</span></button>)}
            <button type="button" className="tasks-more-view-create" onClick={() => setViewDraft({ ...emptyViewDraft })}><TaskIcon name="plus" />新建自定义视图</button>
          </div>
        </details>
      </div>
      <div className="tasks-sidebar-divider" {...sidebarSplit.dividerProps} />
      <div className="tasks-sidebar-projects" role="region" aria-label="分组和清单列表">
        {favoriteProjects.length > 0 && <section className="tasks-favorites" aria-label="我喜欢">
          <div className="tasks-favorites-label">我喜欢</div>
          <ul role="list" aria-label="我喜欢的清单">{favoriteProjects.map(project => renderProject(project, true))}</ul>
        </section>}
        {orderedGroups.map(group => <div {...layoutOrder.drop('sidebar:groups', group.id, sidebarGroupIds)} className="tasks-group-shell" key={group.id} data-group-id={group.id} ref={element => { groupRefs.current[group.id] = element }}>
          <details className="tasks-project-group" open={!closedSidebarGroups.includes(`group:${group.id}`)}>
            <summary {...layoutOrder.handle('sidebar:groups', group.id, sidebarGroupIds)} onClick={event => { event.preventDefault(); toggleSidebarGroup(`group:${group.id}`) }} aria-label={`折叠或展开分组 ${group.name}`}><span className="tasks-disclosure-icon"><TaskIcon name="disclosure" /></span><span>{group.name}</span></summary>
            <ul role="list">{layoutOrder.sort(`sidebar:projects:${group.id}`, projects.filter(project => !project.archivedAt && project.groupId === group.id).sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault))), project => project.id).map(project => renderProject(project))}</ul>
            {!projects.some(project => !project.archivedAt && project.groupId === group.id) && <button type="button" className="tasks-empty-group-add" onClick={() => startGroupProject(group)}><TaskIcon name="plus" />添加第一个清单</button>}
          </details>
          <div className="tasks-group-actions">
            <details className="tasks-project-menu">
              <summary aria-label={`管理分组 ${group.name}`} title="管理分组"><TaskIcon name="more" /></summary>
              <div className="tasks-item-menu-popover">
                <button type="button" onClick={() => { setGroupRenaming({ ...group }); setNewGroup(null); setNewProject(null); setError('') }}><TaskIcon name="edit" />重命名</button>
                {!group.isDefault && <button type="button" className="tasks-item-menu-danger" onClick={() => removeGroup(group)}><TaskIcon name="trash" />删除分组</button>}
              </div>
            </details>
            {group.isDefault ? <details className="tasks-tool-menu tasks-add-list-menu">
              <summary aria-label="新建分组或清单" title="新建分组或清单"><TaskIcon name="plus" /></summary>
              <div className="tasks-item-menu-popover">
                <button type="button" onClick={startNewGroup}><TaskIcon name="folder" />新建清单分组</button>
                <button type="button" onClick={() => startGroupProject(group)}><TaskIcon name="task" />新建清单</button>
              </div>
            </details> : <button type="button" className="tasks-group-add" aria-label={`在 ${group.name} 中新建清单`} title="新建清单" onClick={() => startGroupProject(group)}><TaskIcon name="plus" /></button>}
          </div>
        </div>)}
        {projects.some(project => project.archivedAt) && <details className="tasks-archived" open={!closedSidebarGroups.includes('archived')}>
          <summary onClick={event => { event.preventDefault(); toggleSidebarGroup('archived') }} title="归档清单保留数据，退出日常视图并暂停提醒；点击名称查看"><span className="tasks-disclosure-icon"><TaskIcon name="disclosure" /></span><span>已归档清单</span></summary>
          <ul role="list">{projects.filter(project => project.archivedAt).map(project => <li key={project.id} className="tasks-nav-row tasks-archived-row">
            <button type="button" className="tasks-project-select" aria-current={selection === `project:${project.id}` || undefined} onClick={() => setSelection(`project:${project.id}`)}><span className="tasks-nav-label" title={project.name}>{project.name}</span></button>
            <details className="tasks-project-menu">
              <summary aria-label={`管理已归档清单 ${project.name}`} title="管理已归档清单"><TaskIcon name="more" /></summary>
              <div className="tasks-item-menu-popover">
                <button type="button" aria-label={`恢复清单 ${project.name}`} onClick={() => void performAction(() => window.electronAPI.tasks.archiveProject(project.id, false))}><TaskIcon name="archive" />恢复清单</button>
                <button type="button" className="tasks-item-menu-danger" aria-label={`删除清单 ${project.name}`} onClick={() => removeProject(project)}><TaskIcon name="trash" />删除清单</button>
              </div>
            </details>
          </li>)}</ul>
        </details>}
      </div>
    </aside>

    <section className="tasks-main" aria-label="任务列表" data-view-mode={isBoardMode ? 'board' : 'list'} data-hide-priority={hiddenFields.includes('priority') || undefined} data-hide-project={hiddenFields.includes('project') || undefined} data-hide-start={hiddenFields.includes('start') || undefined} data-hide-due={hiddenFields.includes('due') || undefined}>
      {layoutOrder.storageError && <p role="status" className="tasks-notice">{layoutOrder.storageError}</p>}
      {preferences.storageError && <p role="status" className="tasks-notice">{preferences.storageError}</p>}
      {sidebarGroupError && <p role="status" className="tasks-notice">{sidebarGroupError}</p>}
      {sidebarSplit.storageError && <p role="status" className="tasks-notice">{sidebarSplit.storageError}</p>}
      {navStorageError && <p role="status" className="tasks-notice">{navStorageError}</p>}
      {quarantineNotice && <p role="alert" className="tasks-quarantine">{quarantineNotice}</p>}
      {error && !draft && !viewDraft && !fieldsOpen && !collectionDialogOpen && <p role="alert" className="tasks-error">{error}</p>}
      <header className="tasks-page-heading">
        {sidebarCollapsed && <button ref={sidebarToggleRef} type="button" className="tasks-sidebar-toggle" aria-label="展开任务侧栏" title="展开任务侧栏" aria-expanded="false" aria-controls="tasks-sidebar" onClick={toggleSidebar}><TaskIcon name="sidebar" /></button>}
        <span className="tasks-heading-icon"><TaskIcon name={headingIcon} /></span><h1>{periodOptions ? <span className="tasks-period-switch" role="group" aria-label="任务时间范围">
          {periodOptions.map(period => <button key={period.id} type="button" data-task-period={period.id} aria-pressed={selection === period.id} onClick={() => setSelection(period.id)}>{period.label}</button>)}
        </span> : selectionTitle}</h1>
        <details className="tasks-tool-menu tasks-heading-menu">
          <summary aria-label="任务视图选项" title="任务视图选项"><TaskIcon name="more" /></summary>
          <div className="tasks-item-menu-popover">
            <button type="button" onClick={e => { setViewDraft({ ...emptyViewDraft }); e.currentTarget.closest('details')?.removeAttribute('open') }}>新建自定义视图</button>
            <button type="button" onClick={e => { setFieldsOpen(true); e.currentTarget.closest('details')?.removeAttribute('open') }}>管理字段</button>
            <button type="button" onClick={e => { setTrashOpen(true); e.currentTarget.closest('details')?.removeAttribute('open') }}>回收站</button>
            <button type="button" onClick={e => { setBackupOpen(true); e.currentTarget.closest('details')?.removeAttribute('open') }}>备份与恢复</button>
          </div>
        </details>
        <span className="tasks-loading-status" role="status" data-loading={loading || undefined}>{loading ? '正在加载任务…' : ''}</span>
      </header>
      {selection in SMART_DESCRIPTIONS && <p className="tasks-view-description">{periodBounds && <span className="tasks-period-date">{periodDate(periodBounds[0])}{navigationSelection === 'week' ? ` — ${periodDate(periodBounds[1] - 1)}` : ''} · </span>}{SMART_DESCRIPTIONS[selection as SmartView]}</p>}
      {selection !== 'done' && <div className="tasks-tabs" role="group" aria-label="展示方式">
        <button type="button" className="tasks-tab" aria-pressed={mode === 'list'} onClick={() => setMode('list')}><TaskIcon name="list" />列表</button>
        <button type="button" className="tasks-tab" aria-pressed={mode === 'board'} onClick={() => setMode('board')}><TaskIcon name="board" />看板</button>
      </div>}
      <div className="tasks-toolbar">
        <div className="tasks-toolbar-group">
          <div className="tasks-create-split">
            <button type="button" className="tasks-create" onClick={startCreate}><TaskIcon name="plus" />新建任务</button>
            {canCreateDisplayGroup && <details className="tasks-tool-menu tasks-create-options">
              <summary aria-label="新建任务选项" title="新建任务选项"><TaskIcon name="chevron" /></summary>
              <div className="tasks-item-menu-popover">
                <button type="button" onClick={startCreate}><TaskIcon name="task" />新建任务</button>
                <button type="button" onClick={startDisplayGroup}><TaskIcon name="group" />新建分组</button>
              </div>
            </details>}
          </div>
          {selection !== 'done' && <details className="tasks-tool-menu">
            <summary aria-label="任务完成状态" title={`状态：${effectiveStatus === 'open' ? '未完成' : effectiveStatus === 'done' ? '已完成' : '全部任务'}`} data-active={effectiveStatus !== 'open' || undefined}><TaskIcon name="done" /><span>{effectiveStatus === 'open' ? '未完成' : effectiveStatus === 'done' ? '已完成' : '全部任务'}</span></summary>
            <div className="tasks-item-menu-popover tasks-tool-popover">{(['open', 'done', 'all'] as const).map(status => <button type="button" key={status} aria-current={effectiveStatus === status || undefined} onClick={() => setStatusFilter(status)}>{status === 'open' ? '未完成' : status === 'done' ? '已完成' : '全部任务'}</button>)}</div>
          </details>}
          <details className="tasks-tool-menu tasks-filter-menu">
            <summary aria-label="筛选任务" title="筛选任务" data-active={filterCount > 0 || undefined}><TaskIcon name="filter" /><span>筛选</span>{filterCount > 0 && <span className="tasks-tool-badge">{filterCount}</span>}</summary>
            <div className="tasks-item-menu-popover tasks-tool-popover tasks-filter-popover" role="group" aria-label="筛选优先级">
              <p className="tasks-tool-title">筛选 · 同时满足以下条件</p><p className="tasks-tool-title">优先级（可多选）</p>
              {(['high', 'medium', 'low'] as TaskPriority[]).map(priority => (
                <label key={priority} className="tasks-view-check">
                  <input type="checkbox" disabled={viewFilterSaving} checked={filterPriorities.includes(priority)}
                    onChange={e => setFilterPriorities(e.target.checked ? [...filterPriorities, priority] : filterPriorities.filter(item => item !== priority))} />
                  {PRIORITY_LABELS[priority]}
                </label>
              ))}
              <label className="tasks-filter-row">清单<select aria-label="筛选清单" disabled={viewFilterSaving} value={filterProjects[0] ?? ''} onChange={e => setFilterProjects(e.target.value ? [e.target.value] : [])}><option value="">不限</option>{projects.filter(project => !activeView?.groupId || project.groupId === activeView.groupId).map(project => <option key={project.id} value={project.id}>{project.name}{project.archivedAt ? '（已归档）' : ''}</option>)}</select></label>
              <label className="tasks-filter-row">截止范围<select aria-label="筛选截止范围" disabled={viewFilterSaving} value={filterDue} onChange={e => setFilterDue(e.target.value as TaskDueRange)}>{(Object.keys(DUE_RANGE_LABELS) as TaskDueRange[]).map(id => <option key={id} value={id}>{DUE_RANGE_LABELS[id]}</option>)}</select></label>
              {viewFilterSaving && <p className="tasks-tool-title" role="status">正在保存筛选…</p>}
              <p className="tasks-tool-title">此处只筛选截止日期；「今天／明天／本周／下周」按任务执行区间筛选。</p>
              {filterCount > 0 && <button type="button" onClick={clearCurrentFilters} disabled={viewFilterSaving}>清除筛选</button>}
              {(filterCount > 0 || activeView || sortMode !== 'smart') && <button type="button" disabled={viewFilterSaving} onClick={() => setViewDraft({ ...emptyViewDraft, sortMode, statusFilter: effectiveStatus, groupId: activeView?.groupId ?? null, projectIds: filterProjects, priorities: filterPriorities, dueRange: filterDue })}>保存为新视图</button>}
            </div>
          </details>
          {selection !== 'done' && <details className="tasks-tool-menu">
            <summary aria-label="排序方式" title={`排序：${TASK_SORT_LABELS[sortMode]}`} data-active={sortMode !== 'smart' || undefined}><TaskIcon name="sort" /><span>排序：{TASK_SORT_LABELS[sortMode]}</span></summary>
            <div className="tasks-item-menu-popover tasks-tool-popover" role="group" aria-label="排序方式">
              {(Object.keys(TASK_SORT_LABELS) as TaskSortMode[]).map(id => (
                <button key={id} type="button" aria-current={sortMode === id || undefined}
                  onClick={e => { setSortMode(id); e.currentTarget.closest('details')?.removeAttribute('open') }}>
                  {TASK_SORT_LABELS[id]}
                </button>
              ))}
            </div>
          </details>}
          <details className="tasks-tool-menu tasks-grouping-menu"><summary aria-label="任务分组" title="任务展示分组"><TaskIcon name="group" /><span>分组：{(mode === 'list' || selection === 'done') && !listGrouped ? '不分组' : boardGroupMode === 'field' ? fields.find(field => field.id === groupFieldId)?.name : boardGroupMode === 'week' && selection === 'nextWeek' ? '下周日期' : GROUP_LABELS[boardGroupMode]}</span></summary><div className="tasks-item-menu-popover tasks-tool-popover" role="group" aria-label="看板分组方式">
            {[
              ...((mode === 'list' || selection === 'done') ? [{ value: 'none', label: '不分组' }] : []),
              { value: 'custom', label: '自定义分组' },
              { value: 'priority', label: '按优先级' },
              { value: 'due', label: '按截止时间' },
              { value: 'project', label: '按清单' },
              { value: 'status', label: '按完成状态' },
              ...(navigationSelection === 'week' ? [{ value: 'week', label: selection === 'nextWeek' ? '按下周日期' : '按本周日期' }] : []),
              ...(selection === 'overdue' ? [{ value: 'overdue', label: '按逾期时长' }] : []),
              { value: 'completed', label: '按完成日期' },
              ...fields.map(field => ({ value: `field:${field.id}`, label: `按${field.name}` }))
            ].map(option => <button type="button" key={option.value} data-grouping-value={option.value} aria-pressed={groupingValue === option.value} onClick={() => applyGrouping(option.value)}>{option.label}</button>)}
            {selection in SMART_DESCRIPTIONS && <button type="button" onClick={restoreRecommendedGrouping}>恢复推荐分组与排序</button>}
          </div></details>
          <details className="tasks-tool-menu tasks-field-menu">
            <summary aria-label="字段配置" title="字段配置"><TaskIcon name="fields" /><span>字段配置</span></summary>
            <div className="tasks-item-menu-popover tasks-tool-popover tasks-field-popover">
              <p className="tasks-tool-title">字段配置</p>
              <label className="tasks-checklist-default"><input type="checkbox" checked={preferences.value.expandChecklist} onChange={event => preferences.set('expandChecklist', event.target.checked)} />子任务默认展开</label>
              <button type="button" className="tasks-fields-toggle" onClick={event => { setFieldsOpen(true); event.currentTarget.closest('details')?.removeAttribute('open') }}><TaskIcon name="plus" />管理自定义字段</button>
              <div className="tasks-field-visibility-list" role="group" aria-label="字段显示与隐藏">
                <div className="tasks-field-visibility-row"><span>任务名称</span><button type="button" disabled aria-label="任务名称始终显示" title="任务名称始终显示"><TaskIcon name="eye" /></button></div>
                {[{ id: 'start', name: '开始时间' }, { id: 'due', name: '截止时间' }, { id: 'priority', name: '优先级' }, { id: 'project', name: '所属清单' }, { id: 'note', name: '备注' }, ...fields].map(field => {
                  const visible = !hiddenFields.includes(field.id)
                  return <div className="tasks-field-visibility-row" key={field.id} data-hidden={!visible || undefined}>
                    <span>{field.name}</span>
                    <button type="button" data-menu-keep-open role="switch" aria-checked={visible} aria-label={`显示${field.name}`} title={`${visible ? '隐藏' : '显示'}${field.name}`}
                      onClick={() => setHiddenFields(current => current.includes(field.id) ? current.filter(id => id !== field.id) : [...current, field.id])}>
                      <TaskIcon name={visible ? 'eye' : 'eyeOff'} />
                    </button>
                  </div>
                })}
              </div>
            </div>
          </details>
        </div>

      </div>

      {query && <div className="tasks-search-context">搜索结果：{query}<button type="button" aria-label="清除任务搜索条件" onClick={() => setQuery('')}>清除</button></div>}
      {listIsEmpty && !isBoardMode && !draft && hasLoaded && <div className="tasks-empty">
        <span className="tasks-empty-icon"><TaskIcon name={selection === 'unplanned' ? 'unplanned' : 'task'} /></span>
        {filterCount > 0
          ? <><h2>当前条件下没有匹配的任务</h2><p>{query.trim() ? '可以调整筛选条件或搜索关键词。' : '可以在工具栏中调整筛选条件。'}</p><div className="tasks-empty-actions"><button type="button" className="tasks-empty-action" disabled={viewFilterSaving} onClick={clearCurrentFilters}>清除筛选</button>{query.trim() && <button type="button" className="tasks-empty-action" onClick={() => setQuery('')}>清空搜索</button>}</div></>
          : effectiveStatus === 'done'
          ? <><h2>{query.trim() ? '没有匹配的已完成任务' : '还没有已完成的任务'}</h2><p>{query.trim() ? '试试其他关键词，或清空搜索。' : '完成的任务会保留在这里，可随时恢复。'}</p>{query.trim() && <div className="tasks-empty-actions"><button type="button" className="tasks-empty-action" onClick={() => setQuery('')}>清空搜索</button></div>}</>
          : <><h2>{query.trim() ? '没有匹配的任务' : periodOptions ? `${selectionTitle}没有匹配的任务` : selection === 'unplanned' ? '没有待规划的任务' : selection.startsWith('project:') ? '这个清单还没有任务' : selection.startsWith('view:') ? '这个视图还没有匹配的任务' : '这里没有待办任务'}</h2><p>{query.trim() ? '试试其他关键词，或清空搜索。' : selection === 'unplanned' ? '未设置开始时间和截止时间的任务会显示在这里。' : '点击「新建任务」，记录下一件要做的事。'}</p><div className="tasks-empty-actions">{query.trim() ? <button type="button" className="tasks-empty-action" onClick={() => setQuery('')}>清空搜索</button> : <button type="button" className="tasks-empty-action tasks-empty-action-primary" onClick={startCreate}><TaskIcon name="plus" />新建任务</button>}</div></>}
      </div>}

      {collectionDialogOpen && <TaskCollectionDialog
        title={groupRenaming ? '重命名分组' : newProject !== null ? '新建清单' : '新建清单分组'}
        name={groupRenaming?.name ?? newProject ?? newGroup ?? ''}
        onNameChange={name => { if (groupRenaming) setGroupRenaming({ ...groupRenaming, name }); else if (newProject !== null) setNewProject(name); else setNewGroup(name) }}
        groups={newProject !== null ? groups : undefined} groupId={projectGroupId} onGroupChange={setProjectGroupId}
        busy={projectBusy} error={error} editing={Boolean(groupRenaming)}
        onSubmit={groupRenaming ? submitGroupRename : newProject !== null ? submitProject : submitGroup}
        onClose={closeCollectionDialog} />}

      {fieldEdit && <TaskFieldEditor task={fieldEdit.task} field={fieldEdit.field} onClose={() => setFieldEdit(null)} onSaved={saved => {
        setTasks(current => current.map(task => task.id === saved.id ? saved : task))
        setDoneTasks(current => current.map(task => task.id === saved.id ? saved : task))
        setNotice(matchesKeywordAndFilter(saved) && matchesSelection(saved, selection) ? '修改已保存。' : '修改已保存，该任务已移出当前视图。')
      }} />}
      {draft && <TaskEditorDialog active={active} draft={draft} projects={projects} groups={groups} displayGroups={customGroups} fields={fields} busy={busy || projectBusy} error={error} dialogRef={taskDialogRef} onChange={setDraft} onCreateProject={createDraftProject} onClose={() => { if (!busy && !projectBusy) setDraft(null) }} onSubmit={submitDraft} />}

      {viewDraft && <div className="tasks-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setViewDraft(null) }}>
        <div className="tasks-dialog tasks-view-dialog" role="dialog" aria-modal="true" aria-labelledby="tasks-view-dialog-title" onMouseDown={event => event.stopPropagation()}>
          <header className="tasks-dialog-header">
            <h2 id="tasks-view-dialog-title">{viewDraft.id ? '编辑视图' : '新建视图'}</h2>
            <button type="button" aria-label="关闭视图弹窗" onClick={() => setViewDraft(null)}>×</button>
          </header>
          <form className="tasks-form" onSubmit={submitViewDraft} aria-label={viewDraft.id ? '编辑视图' : '新建视图'}>
            {error && <p role="alert" className="tasks-error">{error}</p>}
            <label className="tasks-view-property">
              <span className="tasks-view-property-name">名称：</span>
              <input value={viewDraft.name} onChange={e => setViewDraft({ ...viewDraft, name: e.target.value })}
                autoFocus aria-label="视图名称" placeholder="例如：高优跟进" />
            </label>
            <fieldset className="tasks-view-filters">
              <legend>视图范围</legend>
              <label className="tasks-view-property">
                <span className="tasks-view-property-name">分组：</span>
                <select aria-label="视图分组" value={viewDraft.groupId ?? ''} onChange={e => {
                  const groupId = e.target.value || null
                  setViewDraft({ ...viewDraft, groupId, projectIds: viewDraft.projectIds.filter(id => projects.some(project => project.id === id && !project.archivedAt && (!groupId || project.groupId === groupId))) })
                }}>
                  <option value="">不限</option>
                  {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                  {viewDraft.groupId && !groups.some(group => group.id === viewDraft.groupId) && <option value={viewDraft.groupId}>已删除分组</option>}
                </select>
              </label>
              <label className="tasks-view-property">
                <span className="tasks-view-property-name">清单：</span>
                <select aria-label="视图清单" value={viewDraft.projectIds.length > 1 ? '__existing_multiple__' : viewDraft.projectIds[0] ?? ''} onChange={e => {
                  if (e.target.value !== '__existing_multiple__') setViewDraft({ ...viewDraft, projectIds: e.target.value ? [e.target.value] : [] })
                }}>
                  <option value="">不限</option>
                  {viewDraft.projectIds.length > 1 && <option value="__existing_multiple__">已选 {viewDraft.projectIds.length} 个清单（保留原筛选）</option>}
                  {projects.filter(project => !project.archivedAt && (!viewDraft.groupId || project.groupId === viewDraft.groupId)).map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                  {viewDraft.projectIds.length === 1 && !projects.some(project => project.id === viewDraft.projectIds[0] && !project.archivedAt && (!viewDraft.groupId || project.groupId === viewDraft.groupId)) && <option value={viewDraft.projectIds[0]}>原清单（当前不可用）</option>}
                </select>
              </label>
            </fieldset>
            <p className="tasks-tool-title">筛选和排序在视图工具栏中调整，会自动保存到当前视图。</p>
            <div className="tasks-form-actions">
              <button type="button" onClick={() => setViewDraft(null)}>取消</button>
              <button type="submit" disabled={busy}>{viewDraft.id ? '保存' : '创建'}</button>
            </div>
          </form>
        </div>
      </div>}

      {fieldsOpen && <TaskFieldsDialog fields={fields} busy={busy} error={error} onSave={saveField} onDelete={removeField} onClose={() => setFieldsOpen(false)} />}
      {trashOpen && <TaskTrashDialog onClose={() => setTrashOpen(false)} onChanged={() => reloadRef.current()} />}
      {backupOpen && <TaskBackupDialog onClose={() => setBackupOpen(false)} />}
      {manageViewsOpen && <TaskViewManageDialog
        entries={navEntries.map(({ key, label, icon, custom }) => ({ key: key as string, label, icon, custom }))}
        hidden={nav.hidden}
        onClose={() => setManageViewsOpen(false)}
        onToggle={key => setNavConfig(current => {
          const base = normalizeTaskNavConfig(current, views)
          return { ...base, hidden: base.hidden.includes(key) ? base.hidden.filter(item => item !== key) : [...base.hidden, key] }
        })}
        onReorder={next => setNavConfig(current => normalizeTaskNavConfig({ ...current, order: next }, views))}
        onEditView={view => { setManageViewsOpen(false); setViewDraft({ id: view.id, groupId: view.groupId ?? null, name: view.name, projectIds: [...view.projectIds], priorities: [...view.priorities], dueRange: view.dueRange }) }}
        onDeleteView={view => { void removeView(view) }}
      />}
      {detailMembers && detailMembers.length >= 2 && <OverdueDetails onCompleteAll={() => void performAction(() => window.electronAPI.tasks.completeOverdue(detailSeries!, detailMembers.map(task => task.id)))} onDeleteAll={() => void deleteOverdueSeries(detailSeries!, detailMembers)} members={detailMembers} busy={actionPending} error={error} onClose={() => setDetailSeries(null)} onComplete={complete} onDelete={id => void remove(id)} onEdit={task => setDraft(draftFromTask(task))} />}
      {sourcePreview && <TaskSourceDialog source={sourcePreview} onClose={() => setSourcePreview(null)} onChat={onOpenChat} />}

      {(mode === 'board' || listGrouped) && boardGroupMode === 'week' && <p className="tasks-view-description">跨天任务单独展示；单日任务可拖到其他日期改期，跨天任务请编辑起止时间。</p>}
      {(mode === 'board' || listGrouped) && (boardGroupMode === 'overdue' || boardGroupMode === 'completed') && <p className="tasks-view-description">分组由实际日期自动计算，可在组内拖动排序。</p>}
      {displayGroupDraft && <TaskDisplayGroupDialog key={displayGroupDraft.id} initialName={displayGroupDraft.name} editing={Boolean(displayGroupDraft.id)} onSave={saveDisplayGroup} onCancel={() => setDisplayGroupDraft(null)} />}
      {!hasLoaded ? <p className="tasks-initial-loading" role="status">正在加载任务…</p> : isBoardMode
        ? <TasksBoard renderOverdueCount={renderOverdueCount} active={active} weekPeriod={weekPeriod} orderScope={selection} tasks={listTasks} projects={groupingProjects} fields={displayFields} sortMode={sortMode} doneCounts={doneCounts} groupingFields={fields} customGroups={customGroups} renderGroupActions={renderDisplayGroupActions} onRenameGroup={renameDisplayGroup} onNewGroup={startDisplayGroup} savedOrder={layoutOrder.orders[columnOrderScope] ?? []} onOrder={keys => layoutOrder.save(columnOrderScope, keys)} hideNote={hiddenFields.includes('note')} groupMode={boardGroupMode} groupFieldId={groupFieldId}
            onOpenProject={openProject}
            onSource={setSourcePreview}
            onRemove={remove}
            onEdit={task => setDraft(draftFromTask(task))}
            onComplete={complete}
            onReopen={reopen}
            onCreate={(patch, groupId) => { setError(''); setDraft({ ...createDraft(patch), displayGroupId: boardGroupMode === 'custom' ? groupId : '' }) }}
            onEditField={editField} onMove={persistTaskMove} />
        : (!listIsEmpty || (listGrouped && boardGroupMode === 'custom' && customGroups.length > 0 && draft !== null)) && <TaskList model={{ renderOverdueCount, listGrouped, listColumns, listTasks, selection, columnOrderScope, columnIds, layoutOrder, boardGroupMode, groupFieldId, collapsedGroups, setCollapsedGroups, focusTaskId, taskRefs, actionPending, complete, reopen, remove, hiddenFields, projects, displayFields, editField, openProject, setSourcePreview, canMoveToColumn, canReorderListTask, moveListTask, taskGroupKey, renameDisplayGroup, renderDisplayGroupActions, onEdit: task => setDraft(draftFromTask(task)) }} />}
      {effectiveStatus !== 'open' && doneTasks.length < matchedDone && <button className="tasks-load-more" type="button" disabled={loading} onClick={() => setDoneLimit(limit => limit + 50)}>加载更多（已加载 {doneTasks.length} / {matchedDone}）</button>}
    </section>
    {notice && <p role="status" className="tasks-toast">{notice}<button type="button" aria-label="关闭提示" onClick={() => setNotice('')}>×</button></p>}
  </div></ChecklistDisplayContext.Provider>
}
