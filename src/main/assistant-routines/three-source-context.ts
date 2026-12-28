import type { JournalBriefingSnapshot } from '../journal'
import type { TasksBriefingSnapshot } from '../tasks'

export interface ThreeSourceBriefingContext {
  todos: TasksBriefingSnapshot
  journal: JournalBriefingSnapshot
  boundaryNote: string
}

export interface ThreeSourcePorts {
  readTodos(now: number): TasksBriefingSnapshot
  readJournal(now: number): Promise<JournalBriefingSnapshot>
}

export async function collectThreeSourceContext(ports: ThreeSourcePorts, now = Date.now()): Promise<ThreeSourceBriefingContext> {
  let todos: TasksBriefingSnapshot
  try {
    todos = ports.readTodos(now)
  } catch (error) {
    todos = { available: false, reason: error instanceof Error ? error.message : '用户待办读取失败。' }
  }

  let journal: JournalBriefingSnapshot
  try {
    journal = await ports.readJournal(now)
  } catch (error) {
    journal = { available: false, reason: error instanceof Error ? error.message : '工作日志读取失败。' }
  }

  return {
    todos,
    journal,
    boundaryNote: '个人待办与工作日志均为只读背景参考，禁止替用户修改待办，也禁止提议把日志内容一键转为待办或联系人任务。'
  }
}
