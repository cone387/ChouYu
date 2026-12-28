import type { AppConfig } from '../../shared/config'
import type { SkillSnapshot } from '../../shared/skills'
import type { HarnessEngine } from '../../shared/harness'
import type { HarnessInput, HarnessEvent, HarnessResult } from '../harness/contracts'

export interface ContactIdentity {
  recovery?: import('../../shared/contact-recovery').ContactRecoveryIdentity
  /** Authoritative application module state carried into worker reconstruction. */
  workLoopEnabled?: boolean
  backgroundHarnessEngine?: HarnessEngine
  configurationVersions?: { profile?: string; skills?: number; credential?: number }
  sessionIds?: string[]
  skillToolsEnabled?: boolean
  disabledSkillTools?: string[]
  visibleNoticeIds?: string[]
  id: string
  name?: string
  soul: string
  conversation: string
  searchKey?: string
  skills?: SkillSnapshot
  config: Pick<AppConfig, 'provider' | 'baseUrl' | 'apiKey' | 'model' | 'thinkingDisabledModels'> | null
}
export interface ContactModule {
  readonly id: string
  readonly chat?: ContactChatPort
  readonly work?: ContactWorkPort
  prepare?(): void
  advance?(): boolean
  close(): Promise<void>
}
export interface ContactChatPort {
  run(input: HarnessInput, output: (event: HarnessEvent) => void, engine?: HarnessEngine): Promise<HarnessResult>
  cancel(requestId: string): Promise<void>
}
export interface ContactWorkPort { request<M extends import('../../shared/contact-commands').ContactCommandName>(method: M, args: import('../../shared/contact-commands').ContactArgs<M>): Promise<import('../../shared/contact-commands').ContactResult<M>> }
export interface RecoveryBudgetPort {
  reserve(input: import('../../shared/contact-recovery').RecoveryRequest): Promise<void>
  settle(restoreId: string, requestId: string, tokens?: number): Promise<void>
}
export interface StorageLease {
  /** Call only after the graph invocation and all its checkpoint writes settled. */
  boundary(): Promise<void>
  onDrain(callback?: () => void): void
}
export interface ContactSpacePort {
  dispatchUnknown(method: string, owner: string, args?: unknown[]): Promise<unknown>
  request<M extends import('../../shared/contact-commands').ContactCommandName>(
    method: M,
    owner: string,
    args?: import('../../shared/contact-commands').ContactArgs<M>
  ): Promise<import('../../shared/contact-commands').ContactResult<M>>
}
export interface RunKey { id: string; characterId: string; topicId: string | null }
export interface ActiveRun extends RunKey { controller: AbortController; promise: Promise<void> }
export interface RunSchedulerPort {
  readonly capacity: number
  readonly size: number
  get(id: string): ActiveRun | undefined
  activeFor(characterId: string, topicId?: string): ActiveRun[]
  canStart(run: RunKey, limit: number): boolean
  launch(run: RunKey, limit: number, execute: (signal: AbortSignal) => Promise<void>): boolean
  abort(characterId: string, topicId?: string): void
  drain(characterId?: string): Promise<void>
}
export interface ContactModuleOwner { readonly id: string; readonly identity: ContactIdentity }
export type ContactModuleFactory = (owner: ContactModuleOwner) => ContactModule
