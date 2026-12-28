import { afterEach, expect, it, vi } from 'vitest'
import { ContactTaskStore } from '../task-center/contact-store'
import { RunScheduler } from '../agent-space/scheduler'
import { ResultDesignerModule } from './module'
import { sourceSnapshot, RESULT_DESIGNER_CHARACTER_ID as id } from '../../shared/result-design'
const stores:ContactTaskStore[]=[]
afterEach(()=>stores.splice(0).forEach(s=>s.close()))
it('shares capacity and retains its slot until cancellation settles',async()=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const scheduler=new RunScheduler(1)
  store.designs.accept(sourceSnapshot({domain:'contact',ownerId:'author',taskId:'t'},'1','标题',[{id:'s',title:'正文',body:'正文',sources:[]}],[]),'result-ui-v1')
  let finish!:()=>void, started=false
  const owner={id,identity:{id,soul:'',conversation:'',config:{provider:'openai' as const,baseUrl:'http://localhost',apiKey:'fixture',model:'test',thinkingDisabledModels:[]}}}
  const module=new ResultDesignerModule(owner,store,scheduler,async()=>{started=true;await new Promise<void>(r=>{finish=r})},()=>{})
  expect(module.advance()).toBe(true);await Promise.resolve()
  expect(started).toBe(true);expect(scheduler.size).toBe(1)
  expect(module.advance()).toBe(false)
  const closing=module.close();expect(scheduler.size).toBe(1)
  finish();await closing;expect(scheduler.size).toBe(0)
  expect(store.db.prepare('SELECT topic_id FROM runs').get()).toEqual({topic_id:null})
  expect(store.topics.list(id)).toEqual([])
})
it('holds paused sources, drains a cancelled model, and resumes saved work',async()=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const scheduler=new RunScheduler(1),task={domain:'contact' as const,ownerId:'author',taskId:'t'}
  store.designs.accept(sourceSnapshot(task,'1','Title',[{id:'s',title:'Body',body:'Body',sources:[]}],[]),'result-ui-v1')
  let sourceAvailable=false,calls=0
  const owner={id,identity:{id,soul:'',conversation:'',config:{provider:'openai' as const,baseUrl:'http://localhost',apiKey:'fixture',model:'test',thinkingDisabledModels:[]}}}
  const module=new ResultDesignerModule(owner,store,scheduler,async(_job,signal)=>{calls++;await new Promise<void>((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}))},()=>{},async()=>{if(!sourceAvailable)throw Error('paused')})
  module.prepare();await Promise.resolve();expect(module.advance()).toBe(false)
  sourceAvailable=true;await vi.waitFor(()=>{module.prepare();expect(module.advance()).toBe(true)})
  await vi.waitFor(()=>expect(calls).toBe(1))
  store.db.prepare("UPDATE profiles SET settings=json_set(settings,'$.enabled',0) WHERE character_id=?").run(id)
  module.prepare();await scheduler.drain(id);expect(store.designs.pending()).toHaveLength(1)
  expect(module.advance()).toBe(false)
  store.db.prepare("UPDATE profiles SET settings=json_set(settings,'$.enabled',1) WHERE character_id=?").run(id)
  await vi.waitFor(()=>{module.prepare();expect(module.advance()).toBe(true)})
  await vi.waitFor(()=>expect(calls).toBe(2));await module.close()
})

it('supports tiered and manual design triggering while honoring explicit user requests',async()=>{
  const store=new ContactTaskStore(':memory:');stores.push(store)
  const scheduler=new RunScheduler(1)
  const task={domain:'contact' as const,ownerId:'author',taskId:'tiered-doc'}
  const owner={id,identity:{id,soul:'',conversation:'',config:{provider:'openai' as const,baseUrl:'http://localhost',apiKey:'fixture',model:'test',thinkingDisabledModels:[]}}}
  let calls=0
  const module=new ResultDesignerModule(owner,store,scheduler,async(job)=>{calls++;store.designs.fail(job.id,'cancelled','mock done')},()=>{})
  store.db.prepare("UPDATE profiles SET settings=json_set(settings,'$.designTriggerMode','tiered') WHERE character_id=?").run(id)

  // Routine short single-section update -> standby without calling model
  const small=sourceSnapshot(task,'1','短稿',[{id:'s1',title:'节1',body:'简短更新正文。',sources:[]}], [])
  store.designs.accept(small,'result-ui-v1')
  expect(module.advance()).toBe(false)
  expect(calls).toBe(0)
  expect(store.designs.view(small.ref).receipt?.state).toBe('standby')

  // Explicit user request bypasses tiering immediately
  store.designs.request(task,'立即精排','explicit-1')
  expect(module.advance()).toBe(true)
  await vi.waitFor(()=>expect(calls).toBe(1))
  await scheduler.drain(id)

  // Large/multi-section milestone auto-triggers in tiered mode
  const milestoneTask={domain:'contact' as const,ownerId:'author',taskId:'tiered-milestone'}
  const milestone=sourceSnapshot(milestoneTask,'1','长稿',[
    {id:'s1',title:'第一章',body:'内容一',sources:[]},
    {id:'s2',title:'第二章',body:'内容二',sources:[]},
    {id:'s3',title:'第三章',body:'内容三',sources:[]}
  ], [])
  store.designs.accept(milestone,'result-ui-v1')
  expect(module.advance()).toBe(true)
  await vi.waitFor(()=>expect(calls).toBe(2))
  await scheduler.drain(id)

  // Manual mode holds even large deliverables in standby until requested
  store.db.prepare("UPDATE profiles SET settings=json_set(settings,'$.designTriggerMode','manual') WHERE character_id=?").run(id)
  const manualTask={domain:'contact' as const,ownerId:'author',taskId:'manual-doc'}
  const manualBig=sourceSnapshot(manualTask,'1','手动长稿',[{id:'s1',title:'完整报告',body:'长'.repeat(2500),sources:[]}], [])
  store.designs.accept(manualBig,'result-ui-v1')
  expect(module.advance()).toBe(false)
  expect(store.designs.view(manualBig.ref).receipt?.state).toBe('standby')
  await module.close()
})
