import {afterEach,expect,it} from 'vitest'
import {ContactTaskStore} from '../task-center/contact-store'
import {runResultDesign} from './workflow'
import {sourceSnapshot,type PreviewAction} from '../../shared/result-design'
import {defaultResultLayout} from '../../shared/result-a2ui'
const layoutCode=(source:ReturnType<typeof sourceSnapshot>)=>({title:source.title,a2ui:defaultResultLayout(source)})
const stores:ContactTaskStore[]=[]
afterEach(()=>stores.splice(0).forEach(s=>s.close()))
it('rejects newly generated executable HTML before previewing or publishing it', async () => {
  const store = new ContactTaskStore(':memory:'); stores.push(store)
  const source = sourceSnapshot({domain:'contact',ownerId:'a',taskId:'no-code'},'1','正文',[{id:'s',title:'节',body:'保留正文',sources:[]}],[])
  const job = store.designs.claim(store.designs.accept(source,'result-ui-v1').requestId,'run')
  let previews = 0
  await expect(runResultDesign(job,{store:store.designs,source:{read:async()=>source,latest:async()=>source,assertCurrent:async()=>{}},
    model:async()=>({requestId:'bad-model',text:JSON.stringify({title:'正文',html:'<h1>替代展示</h1>',css:'',script:''})}),
    preview:{open:async input=>{previews++;const inspect=async()=>({...input.environment,screenshotId:'actual',imageUrl:'data:image/png;base64,real',contentComplete:true,interactionsPassed:true,errors:[],controls:[]});return {inspect,act:inspect,close:async()=>{}}}}
  },new AbortController().signal)).rejects.toThrow(/A2UI/)
  expect(previews).toBe(1)
  expect(store.designs.view(source.ref).active).toBeUndefined()
})
it('saves and publishes the designer A2UI composition bound to its complete source', async () => {
  const store = new ContactTaskStore(':memory:'); stores.push(store)
  const source = sourceSnapshot({domain:'contact',ownerId:'a',taskId:'composition'},'1','报告',[
    {id:'evidence',title:'依据',body:'原始依据',sources:[]},{id:'conclusion',title:'结论',body:'原始结论',sources:[]}
  ],[])
  const a2ui = {kind:'report',sections:[{id:'conclusion',treatment:'emphasis'},{id:'evidence',treatment:'body'}]}
  const job = store.designs.claim(store.designs.accept(source,'result-ui-v1').requestId,'run')
  let calls = 0
  await runResultDesign(job,{store:store.designs,source:{read:async()=>source,latest:async()=>source,assertCurrent:async()=>{}},
    model:async(_messages,system)=>{if(++calls===1)expect(system).toContain('a2ui');return {requestId:'layout',text:JSON.stringify(calls===1?{title:'报告',a2ui}:{accepted:true,feedback:'实际布局可读'})}},
    preview:{open:async input=>{const inspect=async()=>({...input.environment,screenshotId:'actual',imageUrl:'data:image/png;base64,real',contentComplete:true,interactionsPassed:true,errors:[],controls:[]});return {inspect,act:inspect,close:async()=>{}}}}
  },new AbortController().signal)
  expect(store.designs.view(source.ref).active?.code.a2ui).toEqual(a2ui)
  expect(store.designs.readSource(source.ref).sections.map(s=>s.body)).toEqual(['原始依据','原始结论'])
})
it('generates pending explicit layout changes even when new prose has the same section IDs',async()=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const task={domain:'contact' as const,ownerId:'a',taskId:'updates'}
  let source=sourceSnapshot(task,'1','Book',[{id:'one',title:'Chapter',body:'Original',sources:[]}],[]),calls=0
  const ports={store:store.designs,source:{read:async()=>source,latest:async()=>source,assertCurrent:async()=>{}},
    model:async()=>({requestId:`call-${++calls}`,text:calls%2?JSON.stringify(layoutCode(source)):JSON.stringify({accepted:true,feedback:'Readable'})}),
    preview:{open:async(input:{environment:{width:number;height:number;theme:'light'|'dark'}})=>{const inspect=async()=>({...input.environment,screenshotId:'image',imageUrl:'data:image/png;base64,real',contentComplete:true,interactionsPassed:true,errors:[],controls:[]});return {inspect,act:inspect,close:async()=>{}}}}
  }
  await runResultDesign(store.designs.claim(store.designs.accept(source,'result-ui-v1').requestId,'first'),ports,new AbortController().signal)
  store.designs.request(task,'Move the directory to the left','explicit-edit')
  source=sourceSnapshot(task,'2','Book',[{id:'one',title:'Chapter',body:'New prose',sources:[]}],[])
  const job=store.designs.claim(store.designs.accept(source,'result-ui-v1').requestId,'second')
  await runResultDesign(job,{...ports,model:async(messages,system)=>{if(calls===2){expect(system).not.toContain('视觉验收员');expect(messages.some(m=>m.content.includes('Move the directory'))).toBe(true)}return ports.model()}},new AbortController().signal)
  expect(calls).toBe(4);expect(job.explicit).toBe(true)
  store.designs.accept(sourceSnapshot(task,'3','Book',[{id:'one',title:'Chapter',body:'Later prose',sources:[]}],[]),'result-ui-v1')
  expect(store.designs.pending()[0].explicit).toBe(false)
})
it.each([false,true,'stuck'] as const)('reviews long-page middle and end and rejects errors there: %s',async(broken)=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const source=sourceSnapshot({domain:'contact',ownerId:'a',taskId:'long'},'1','Long',[{id:'one',title:'Prose',body:'paragraph\n'.repeat(800),sources:[]}],[])
  const job=store.designs.claim(store.designs.accept(source,'result-ui-v1').requestId,'run')
  let calls=0;const reviewed:string[]=[]
  const result=runResultDesign(job,{store:store.designs,source:{read:async()=>source,latest:async()=>source,assertCurrent:async()=>{}},
    model:async messages=>{calls++;if(calls%2===0)reviewed.push(...messages.filter(m=>m.imageUrl).map(m=>m.imageUrl!));return {requestId:'call',text:calls%2?JSON.stringify(layoutCode(source)):JSON.stringify({accepted:true,feedback:'Readable'})}},
    preview:{open:async input=>{
      let y=0;const inspect=async()=>({...input.environment,screenshotId:`at-${y}`,imageUrl:`data:image/png;base64,at-${y}`,scroll:{y,maxY:240000},contentComplete:true,contentIntact:true,reachedSections:['one'],interactionsPassed:true,errors:broken&&y===240000?['Footer covers prose']:[],controls:[]})
      return {inspect,act:async(action:PreviewAction)=>{if(action.kind==='scroll'&&broken!=='stuck')y='fraction' in action?action.fraction*240000:action.y;return inspect()},close:async()=>{}}
    }}},new AbortController().signal)
  if(broken){await expect(result).rejects.toThrow(/三轮/);expect(store.designs.view(source.ref).active).toBeUndefined()}
  else {await result;expect(store.designs.view(source.ref).active).toBeDefined()}
  if(broken!=='stuck'){expect(reviewed).toContain('data:image/png;base64,at-120000');expect(reviewed).toContain('data:image/png;base64,at-240000')}
})
it('requires actual image messages and four checked environments before publishing',async()=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const source=sourceSnapshot({domain:'contact',ownerId:'a',taskId:'t'},'1','结果',[{id:'s',title:'章节',body:'正式正文',sources:[]}],[])
  const receipt=store.designs.accept(source,'result-ui-v1'),job=store.designs.claim(receipt.requestId,'run')
  let rounds=0,images=0,closed=0
  await runResultDesign(job,{store:store.designs,source:{read:async()=>source,latest:async()=>source,assertCurrent:async()=>{}},
    model:async(messages)=>{rounds++;images+=messages.filter(m=>m.imageUrl).length;return {requestId:`call-${rounds}`,text:rounds===1?JSON.stringify(layoutCode(source)):JSON.stringify({accepted:true,feedback:'四个视口均能完整阅读，导航清晰。'})}},
    preview:{open:async input=>({inspect:async()=>({...input.environment,screenshotId:'actual',imageUrl:'data:image/png;base64,real',contentComplete:true,interactionsPassed:true,errors:[],controls:[]}),act:async()=>({...input.environment,screenshotId:'actual',imageUrl:'data:image/png;base64,real',contentComplete:true,interactionsPassed:true,errors:[],controls:[]}),close:async()=>{closed++}})}},new AbortController().signal)
  expect(images).toBe(5);expect(closed).toBe(5);expect(store.designs.view(source.ref).active?.evidence?.visualReview.requestId).toBe('call-2')
})
it('never publishes a page with missing prose even when the model says accepted',async()=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const source=sourceSnapshot({domain:'contact',ownerId:'a',taskId:'t'},'1','结果',[{id:'s',title:'节',body:'正文',sources:[]}],[])
  const job=store.designs.claim(store.designs.accept(source,'result-ui-v1').requestId,'run')
  let rounds=0
  await expect(runResultDesign(job,{store:store.designs,source:{read:async()=>source,latest:async()=>source,assertCurrent:async()=>{}},
    model:async()=>({requestId:'call',text:++rounds%2?JSON.stringify(layoutCode(source)):JSON.stringify({accepted:true,feedback:'通过'})}),
    preview:{open:async input=>({inspect:async()=>({...input.environment,screenshotId:'actual',imageUrl:'data:image/png;base64,real',contentComplete:false,interactionsPassed:true,errors:[],controls:[]}),act:async()=>({...input.environment,screenshotId:'actual',imageUrl:'data:image/png;base64,real',contentComplete:true,interactionsPassed:true,errors:[],controls:[]}),close:async()=>{}})}},new AbortController().signal)).rejects.toThrow(/三轮/)
  expect(rounds).toBe(6);expect(store.designs.view(source.ref).active).toBeUndefined()
})
it('accepts intact chapter tabs only after actual navigation reaches every section',async()=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const source=sourceSnapshot({domain:'contact',ownerId:'a',taskId:'tabs'},'1','Book',['one','two'].map(id=>({id,title:id,body:id,sources:[]})),[])
  const job=store.designs.claim(store.designs.accept(source,'result-ui-v1').requestId,'run');let calls=0,images=0
  await runResultDesign(job,{store:store.designs,source:{read:async()=>source,latest:async()=>source,assertCurrent:async()=>{}},model:async messages=>{
    images+=messages.filter(m=>m.imageUrl).length;return {requestId:`call-${++calls}`,text:calls===1?JSON.stringify(layoutCode(source)):JSON.stringify({accepted:true,feedback:'Both chapter tabs are readable'})}
  },preview:{open:async input=>{
    let chapter='one';const inspect=async()=>({...input.environment,screenshotId:chapter,imageUrl:'data:image/png;base64,image',contentComplete:false,contentIntact:true,reachedSections:[chapter],interactionsPassed:true,errors:[],controls:[{id:'0',label:'Next'}]})
    return {inspect,act:async action=>{if(action.kind==='click')chapter=chapter==='one'?'two':'one';return inspect()},close:async()=>{}}
  }}},new AbortController().signal)
  expect(store.designs.view(source.ref).active).toBeDefined();expect(images).toBe(9)
  expect(store.db.prepare('SELECT * FROM result_design_reads').all()).toHaveLength(2)
})
it('prioritizes controls targeting unreached sections when publishing composable A2UI groups', async () => {
  const store = new ContactTaskStore(':memory:'); stores.push(store)
  const source = sourceSnapshot({ domain: 'contact', ownerId: 'a', taskId: 'composed' }, '1', '组合报告', [
    { id: 'verdict', title: '结论', body: '结论正文', sources: [] },
    { id: 'tab1', title: '方案一', body: '方案一正文', sources: [] },
    { id: 'tab2', title: '方案二', body: '方案二正文', sources: [] },
    { id: 'appendix', title: '依据', body: '依据正文', sources: [] }
  ], [])
  const a2ui = {
    kind: 'report' as const,
    sections: [
      { id: 'verdict', treatment: 'emphasis' as const },
      { id: 'tab1', treatment: 'body' as const },
      { id: 'tab2', treatment: 'body' as const },
      { id: 'appendix', treatment: 'body' as const }
    ],
    groups: [
      { layout: 'stack' as const, sections: ['verdict'] },
      { layout: 'tabs' as const, title: '备选方案', sections: ['tab1', 'tab2'] },
      { layout: 'disclosure' as const, title: '支撑依据', sections: ['appendix'] }
    ]
  }
  const job = store.designs.claim(store.designs.accept(source, 'result-ui-v1').requestId, 'run')
  const clicked: string[] = []
  let calls = 0
  await runResultDesign(job, {
    store: store.designs,
    source: { read: async () => source, latest: async () => source, assertCurrent: async () => {} },
    model: async () => ({ requestId: `call-${++calls}`, text: calls === 1 ? JSON.stringify({ title: '组合报告', a2ui }) : JSON.stringify({ accepted: true, feedback: '组合布局完整可读' }) }),
    preview: {
      open: async input => {
        let tab = 'tab1', disclosed = false
        const inspect = async () => {
          const reached = ['verdict', tab, ...(disclosed ? ['appendix'] : [])]
          return {
            ...input.environment, screenshotId: `${tab}-${disclosed}`, imageUrl: 'data:image/png;base64,image',
            contentComplete: reached.length === 4, contentIntact: true, reachedSections: reached, interactionsPassed: true, errors: [],
            controls: [
              { id: '0', label: '目录' },
              { id: '1', label: '方案一', targets: ['tab1'] },
              { id: '2', label: '方案二', targets: ['tab2'] },
              { id: '3', label: '支撑依据', targets: ['appendix'] }
            ]
          }
        }
        return {
          inspect,
          act: async action => {
            if (action.kind === 'click') {
              clicked.push(action.target)
              if (action.target === '2') tab = 'tab2'
              if (action.target === '3') disclosed = true
            }
            return inspect()
          },
          close: async () => {}
        }
      }
    }
  }, new AbortController().signal)
  expect(store.designs.view(source.ref).active?.code.a2ui).toEqual(a2ui)
  // Must click only the controls targeting unreached sections ('2' and '3'), skipping redundant '0'/'1'.
  expect(clicked).toEqual(['2', '3', '2', '3', '2', '3', '2', '3'])
})
