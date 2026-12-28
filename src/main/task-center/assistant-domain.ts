import { DEFAULT_CHARACTER_ID } from '../../shared/characters'
import type { AssistantRoutine, AssistantRoutineHistoryPage } from '../../shared/assistant-routines'
import { bindOperations, type TaskDomain } from './contracts'

const operations = ['list', 'history', 'save', 'remove', 'tick'] as const

export type AssistantTaskCommands = {
  list(): AssistantRoutine[]
  history(id: string, before?: number): AssistantRoutineHistoryPage
  save(raw: unknown, id?: string, revision?: number, now?: number, requestLog?: string): AssistantRoutine[]
  remove(id: string, revision: number): AssistantRoutine[]
  tick(now?: number): Promise<void>
}

export function createAssistantDomain(service: AssistantTaskCommands): TaskDomain<'assistant'> {
  const commands = bindOperations(service, operations)
  return {
    id: 'assistant',
    operations,
    assertOwner: owner => { if (owner !== DEFAULT_CHARACTER_ID) throw new Error('助手安排归属不匹配。') },
    commands: () => commands,
    list: () => service.list(),
    read: ref => service.list().find(item => item.id === ref.id) ?? null
  }
}
