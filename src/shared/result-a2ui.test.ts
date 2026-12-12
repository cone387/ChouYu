import { describe, expect, it } from 'vitest'
import { sourceSnapshot } from './result-design'
import { createResultReadingSurface, defaultResultLayout, validateResultLayout } from './result-a2ui'

const task = { domain: 'contact' as const, ownerId: 'author', taskId: 'task' }
const snapshot = (body = '**原文**\n\n第二段<script>不执行</script>') => sourceSnapshot(task, 'saved', '正式成果', [
  { id: 'first', title: '同名章节', body, sources: [{ title: '来源', url: 'https://example.com' }] },
  { id: 'last', title: '同名章节', body: '末尾正文', sources: [] }
], [])

describe('A2UI result reading projection', () => {
  it('chooses distinct layouts from saved content without inventing summaries', () => {
    const make = (title: string, body: string) => sourceSnapshot(task, '1', title, [{ id: 'a', title, body, sources: [] }], [])
    expect(defaultResultLayout(make('雨停之前', '第一章 雨夜\n\n她推开门。')).kind).toBe('story')
    expect(defaultResultLayout(make('接口评审', '结论：建议修改后采用。\n依据：缺少超时。')).kind).toBe('report')
    expect(defaultResultLayout(make('三个产品想法', '- 阅读书签\n- 资料对照')).kind).toBe('ideas')
    expect(defaultResultLayout(make('部署操作步骤', '1. 构建\n2. 检查\n3. 发布')).kind).toBe('steps')
    expect(defaultResultLayout(make('普通正文', '完整正文')).kind).toBe('document')
  })

  it('accepts a designer composition only when every saved section appears once', () => {
    const input = snapshot()
    const layout = { kind: 'report', sections: [{ id: 'last', treatment: 'emphasis' }, { id: 'first', treatment: 'body' }] }
    const result = createResultReadingSurface(input, layout)
    expect(result.layout.sections.map(s => s.id)).toEqual(['last', 'first'])
    expect(result.messages[1].updateComponents.components.filter(c => 'sectionIndex' in c).map(c => c.sectionIndex)).toEqual([1, 0])
    expect(result.sections[0].body).toBe(input.sections[0].body)
    for (const invalid of [
      { ...layout, sections: [layout.sections[0]] },
      { ...layout, sections: [layout.sections[0], layout.sections[0]] },
      { ...layout, sections: [{ id: 'foreign', treatment: 'body' }, layout.sections[0]] },
      { ...layout, script: 'doSomething()' },
      { ...layout, kind: 'unknown' },
      { ...layout, sections: [{ id: 'first', treatment: 'hidden' }, layout.sections[0]] }
    ]) expect(() => validateResultLayout(invalid, input)).toThrow()
  })
  it('references every saved section in order without putting prose into UI instructions', () => {
    const input = snapshot()
    const result = createResultReadingSurface(input)
    expect(result.sections.map(section => section.id)).toEqual(['first', 'last'])
    expect(result.sections[0].body).toBe('**原文**\n\n第二段<script>不执行</script>')
    expect(result.sections[0].sources).toEqual([{ title: '来源', url: 'https://example.com' }])
    expect(JSON.stringify(result.messages)).not.toContain('第二段')
    expect(result.messages[1].updateComponents.components.filter(c => 'sectionIndex' in c).map(c => c.sectionIndex)).toEqual([0, 1])
  })

  it('pins an independent snapshot and retains the end of long text', () => {
    const input = snapshot('正文'.repeat(10000) + '末尾不能截断')
    const result = createResultReadingSurface(input)
    input.sections[0].body = '后来修改'
    input.sections[0].sources[0].title = '后来来源'
    expect(result.sections[0].body).toBe('正文'.repeat(10000) + '末尾不能截断')
    expect(result.sections[0].sources[0].title).toBe('来源')
  })

  it('isolates same-named results by owner, task and content version', () => {
    const input = snapshot()
    const a = createResultReadingSurface(input)
    const b = createResultReadingSurface(sourceSnapshot({ ...task, ownerId: 'other' }, 'saved', input.title, input.sections, []))
    const c = createResultReadingSurface(snapshot('新版本正文'))
    expect(a.surfaceId).not.toBe(b.surfaceId)
    expect(a.surfaceId).not.toBe(c.surfaceId)
  })

  it('rejects an empty or mismatched source instead of displaying invented content', () => {
    const empty = snapshot(); empty.sections = []
    expect(() => createResultReadingSurface(empty)).toThrow()
    const changed = snapshot(); changed.sections[0].body = '无对应版本的正文'
    expect(() => createResultReadingSurface(changed)).toThrow()
  })

  it('projects composable reading groups and enforces coverage, uniqueness and capacity limits', () => {
    const multi = sourceSnapshot(task, 'saved-groups', '调研方案', [
      { id: 's1', title: '核心结论', body: '结论正文', sources: [] },
      { id: 's2', title: '方案甲', body: '甲正文', sources: [] },
      { id: 's3', title: '方案乙', body: '乙正文', sources: [] },
      { id: 's4', title: '详细依据', body: '依据正文', sources: [] }
    ], [])
    const layout = {
      kind: 'report' as const,
      sections: [
        { id: 's1', treatment: 'emphasis' as const },
        { id: 's2', treatment: 'body' as const },
        { id: 's3', treatment: 'body' as const },
        { id: 's4', treatment: 'body' as const }
      ],
      groups: [
        { layout: 'stack' as const, sections: ['s1'] },
        { layout: 'tabs' as const, title: '备选方案', sections: ['s2', 's3'] },
        { layout: 'disclosure' as const, title: '支撑依据', sections: ['s4'] }
      ]
    }
    const surface = createResultReadingSurface(multi, layout)
    const components = surface.messages[1].updateComponents.components
    expect(components.find(c => c.id === 'sections')).toEqual({ id: 'sections', component: 'ReadingSections', children: ['group_0', 'group_1', 'group_2'] })
    expect(components.filter(c => c.component === 'ReadingGroup')).toEqual([
      { id: 'group_0', component: 'ReadingGroup', groupIndex: 0, layout: 'stack', title: '', children: ['section_0'] },
      { id: 'group_1', component: 'ReadingGroup', groupIndex: 1, layout: 'tabs', title: '备选方案', children: ['section_1', 'section_2'] },
      { id: 'group_2', component: 'ReadingGroup', groupIndex: 2, layout: 'disclosure', title: '支撑依据', children: ['section_3'] }
    ])
    expect(JSON.stringify(surface.messages)).not.toContain('结论正文')
    expect(JSON.stringify(surface.messages)).not.toContain('依据正文')
    for (const invalid of [
      { ...layout, groups: [] },
      { ...layout, groups: [{ layout: 'stack', sections: ['s1', 's2'] }] },
      { ...layout, groups: [{ layout: 'stack', sections: ['s1', 's1', 's2', 's3', 's4'] }] },
      { ...layout, groups: [{ layout: 'columns', sections: ['s1', 's2', 's3', 's4'] }] },
      { ...layout, groups: [{ layout: 'unknown', sections: ['s1', 's2', 's3', 's4'] }] },
      { ...layout, groups: [{ layout: 'stack', title: '   ', sections: ['s1', 's2', 's3', 's4'] }] },
      { ...layout, groups: [{ layout: 'stack', title: '长'.repeat(61), sections: ['s1', 's2', 's3', 's4'] }] },
      { ...layout, groups: [{ layout: 'stack', extra: true, sections: ['s1', 's2', 's3', 's4'] }] }
    ]) expect(() => validateResultLayout(invalid, multi)).toThrow()

    const thirteen = sourceSnapshot(task, 'saved-13', '多节', Array.from({ length: 13 }, (_, i) => ({ id: `sec_${i}`, title: `节${i}`, body: `正文${i}`, sources: [] })), [])
    const baseSections = thirteen.sections.map(s => ({ id: s.id, treatment: 'body' as const }))
    expect(() => validateResultLayout({ kind: 'document', sections: baseSections, groups: [{ layout: 'tabs', sections: thirteen.sections.map(s => s.id) }] }, thirteen)).toThrow()
    expect(() => validateResultLayout({ kind: 'document', sections: baseSections, groups: [{ layout: 'tabs', sections: thirteen.sections.slice(0, 12).map(s => s.id) }, { layout: 'stack', sections: ['sec_12'] }] }, thirteen)).not.toThrow()

    const sixtyOne = sourceSnapshot(task, 'saved-61', '超组', Array.from({ length: 61 }, (_, i) => ({ id: `g_${i}`, title: `节${i}`, body: `正文${i}`, sources: [] })), [])
    expect(() => validateResultLayout({ kind: 'document', sections: sixtyOne.sections.map(s => ({ id: s.id, treatment: 'body' as const })), groups: sixtyOne.sections.map(s => ({ layout: 'stack' as const, sections: [s.id] })) }, sixtyOne)).toThrow()
  })
})
