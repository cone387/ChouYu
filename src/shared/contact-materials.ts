import type { ContactReadContext, ContactScope } from './contact-content'
export const MATERIAL_TOOL_NAMES = ['list_contact_materials', 'read_contact_material'] as const
export type MaterialInput = { name: string; scope: Exclude<ContactScope, { kind: 'session' }>; content: string; source: { kind: 'text' | 'file' | 'attachment' | 'web'; label: string; url?: string } }
export type MaterialRef = { id: string; version: number }
export type MaterialVersion = MaterialInput & MaterialRef & { owner: string; hash: string; createdAt: number; status: 'ready' | 'withdrawn' | 'removed' }
export type MaterialSummary = Omit<MaterialVersion, 'content'>
export type MaterialRead = { text: string; nextOffset?: number; ref: MaterialRef }
export type MaterialImport = Omit<MaterialInput, 'content'> & { content?: string; id?: string; expectedVersion?: number; requestId?: string }
export type MaterialReadRef = MaterialRef & { start: number; end: number; topicId?: string }
export interface AuthorizedMaterialDirectory {
  id: string
  owner: string
  name: string
  path: string
  addedAt: number
  fileCount: number
  lastScannedAt?: number
}
export interface MaterialDirectoryEntry {
  relativePath: string
  size: number
  modifiedAt: number
  hash: string
}
export interface MaterialDirectoryFileRead {
  directoryId: string
  relativePath: string
  hash: string
  text: string
  nextOffset?: number
}
export interface ContactMaterialAPI {
  materialList(owner: string, context: Omit<ContactReadContext, 'characterId'>): Promise<MaterialSummary[]>
  saveMaterial(owner: string, input: MaterialInput, id?: string, expectedVersion?: number): Promise<MaterialVersion>
  importMaterial(owner: string, input: MaterialImport): Promise<MaterialVersion | null>
  cancelMaterialImport(owner: string, requestId: string): Promise<void>
  readMaterial(owner: string, context: Omit<ContactReadContext, 'characterId'>, ref: MaterialRef, offset?: number): Promise<MaterialRead>
  materialHistory(owner: string, id: string): Promise<MaterialSummary[]>
  withdrawMaterial(owner: string, id: string, version: number): Promise<void>
  materialInventory(owner: string): Promise<MaterialSummary[]>
  purgeMaterial(owner: string, id: string, version: number): Promise<void>
  materialDirectories(owner: string): Promise<AuthorizedMaterialDirectory[]>
  authorizeMaterialDirectory(owner: string): Promise<AuthorizedMaterialDirectory | null>
  revokeMaterialDirectory(owner: string, directoryId: string): Promise<void>
  listMaterialDirectoryFiles(owner: string, directoryId: string): Promise<MaterialDirectoryEntry[]>
  readMaterialDirectoryFile(owner: string, directoryId: string, relativePath: string, offset?: number): Promise<MaterialDirectoryFileRead>
}
