/** A designer may compose saved sections, never supply replacement prose or executable UI. */
export type ResultReadingKind = 'document' | 'story' | 'report' | 'ideas' | 'steps'
export type ResultReadingGroupLayout = 'stack' | 'columns' | 'tabs' | 'disclosure'
export type ResultReadingGroup = {
  layout: ResultReadingGroupLayout
  title?: string
  sections: string[]
}
export type ResultReadingLayout = {
  kind: ResultReadingKind
  sections: { id: string; treatment: 'body' | 'emphasis' }[]
  groups?: ResultReadingGroup[]
}
export const resultReadingLabels: Record<ResultReadingKind, string> = {
  document: '正文阅读', story: '章节阅读', report: '报告阅读', ideas: '想法浏览', steps: '步骤阅读'
}
const GROUP_LAYOUTS: readonly ResultReadingGroupLayout[] = ['stack', 'columns', 'tabs', 'disclosure']
const SECTION_ID = /^[a-zA-Z0-9_:-]{1,160}$/

export function orderedLayoutSectionIds(layout: ResultReadingLayout): string[] {
  return layout.groups ? layout.groups.flatMap(group => group.sections) : layout.sections.map(section => section.id)
}

export function validateReadingLayout(value: unknown): ResultReadingLayout {
  const v = value as ResultReadingLayout
  if (!v || typeof v !== 'object' || Object.keys(v).some(key => !['kind', 'sections', 'groups'].includes(key))
    || !Object.hasOwn(resultReadingLabels, v.kind) || !Array.isArray(v.sections) || !v.sections.length || v.sections.length > 300
    || v.sections.some(s => !s || typeof s !== 'object' || Object.keys(s).some(key => !['id', 'treatment'].includes(key))
      || typeof s.id !== 'string' || !SECTION_ID.test(s.id) || !['body', 'emphasis'].includes(s.treatment))
    || new Set(v.sections.map(s => s.id)).size !== v.sections.length) throw new Error('成果布局无效，请保留全部分节且每节仅出现一次。')
  const sections = v.sections.map(s => ({ id: s.id, treatment: s.treatment }))
  if (v.groups === undefined) return { kind: v.kind, sections }
  if (!Array.isArray(v.groups) || !v.groups.length || v.groups.length > 60) throw new Error('成果分组无效，分组数量需在 1 至 60 之间。')
  const known = new Set(sections.map(s => s.id)), seen = new Set<string>()
  const groups: ResultReadingGroup[] = v.groups.map(group => {
    if (!group || typeof group !== 'object' || Object.keys(group).some(key => !['layout', 'title', 'sections'].includes(key))
      || !GROUP_LAYOUTS.includes(group.layout)
      || (group.title !== undefined && (typeof group.title !== 'string' || !group.title.trim() || group.title.trim().length > 60))
      || !Array.isArray(group.sections) || !group.sections.length
      || (group.layout === 'tabs' && group.sections.length > 12)
      || (group.layout === 'columns' && group.sections.length > 3)) {
      throw new Error('成果分组配置无效，请检查分组类型、标签长度与分节容量。')
    }
    for (const id of group.sections) {
      if (typeof id !== 'string' || !known.has(id) || seen.has(id)) throw new Error('成果分组必须覆盖全部分节且每节仅出现一次。')
      seen.add(id)
    }
    const title = group.title?.trim()
    return title ? { layout: group.layout, title, sections: [...group.sections] } : { layout: group.layout, sections: [...group.sections] }
  })
  if (seen.size !== known.size) throw new Error('成果分组必须覆盖全部分节且每节仅出现一次。')
  return { kind: v.kind, sections, groups }
}
