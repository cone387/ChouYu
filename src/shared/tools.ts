export type ToolRisk = 'safe' | 'read' | 'write'
export type ToolPermissionMode = 'confirm' | 'auto' | 'full'
export type ContactToolPermissionMode = 'inherit' | ToolPermissionMode
export type ToolSource = 'builtin' | 'plugin' | 'mcp'
export type ToolExecutionStatus = 'requested' | 'running' | 'completed' | 'denied' | 'expired' | 'cancelled' | 'error'

export interface ToolTaskReference { id: string; title: string; detail?: string }

type ToolPropertySchema = {
  type: 'string' | 'number' | 'boolean'
  description?: string
  maxLength?: number
  enum?: string[]
} | {
  type: 'array'
  description?: string
  items: { type: 'string'; maxLength?: number }
  maxItems: number
}

export interface ToolJsonSchema {
  type: 'object'
  properties: Record<string, ToolPropertySchema>
  required?: string[]
  additionalProperties?: boolean
}

export interface AIToolDefinition {
  name: string
  displayName: string
  description: string
  inputSchema: ToolJsonSchema
  risk: ToolRisk
  requiresConfirmation: boolean
  alwaysConfirm?: boolean
  source: ToolSource
}

export interface ToolCatalogItem extends AIToolDefinition {
  enabled: boolean
}

export interface AIToolCall {
  id: string
  name: string
  arguments: string
}

export interface ToolApprovalRequest {
  preview?: string
  requestId: string
  approvalId: string
  callId: string
  name: string
  displayName: string
  description: string
  risk: ToolRisk
  arguments: Record<string, unknown>
}

export interface ToolExecutionEvent {
  /** The tool returned a confirmation card; the business action has not executed. */
  pendingInteraction?: boolean
  taskRefs?: ToolTaskReference[]
  taskId?: string
  requestId: string
  callId: string
  name: string
  displayName: string
  risk: ToolRisk
  status: ToolExecutionStatus
  summary?: string
}

export interface ToolApprovalResolution {
  approvalId: string
  approved: boolean
}

export interface ToolActivityData {
  taskRefs?: ToolTaskReference[]
  taskId?: string
  callId: string
  name: string
  displayName: string
  risk: ToolRisk
  status: ToolExecutionStatus
  summary?: string
}

export function parseToolArguments(value: string): Record<string, unknown> {
  if (!value.trim()) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function getToolRiskLabel(risk: ToolRisk): string {
  if (risk === 'write') return '将修改本机内容'
  if (risk === 'read') return '将读取本机内容'
  return '无副作用操作'
}

export function shouldConfirmTool(
  definition: Pick<AIToolDefinition, 'risk' | 'requiresConfirmation' | 'alwaysConfirm'>,
  mode: ToolPermissionMode,
  contactMode: ContactToolPermissionMode = 'inherit'
): boolean {
  if (contactMode === 'full') return false
  if (contactMode === 'auto') return definition.risk === 'write'
  if (contactMode === 'confirm') return definition.alwaysConfirm === true || definition.requiresConfirmation || definition.risk === 'write'
  if (definition.alwaysConfirm) return true
  if (mode === 'full') return false
  if (mode === 'auto') return definition.risk === 'write'
  return definition.requiresConfirmation
}

export function validateToolArguments(
  schema: ToolJsonSchema,
  arguments_: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const required of schema.required || []) {
    if (!(required in arguments_)) throw new Error(`缺少工具参数：${required}`)
  }
  for (const [key, value] of Object.entries(arguments_)) {
    const property = schema.properties[key]
    if (!property) {
      if (schema.additionalProperties === false) continue
      result[key] = value
      continue
    }
    if (property.type === 'array') {
      if (!Array.isArray(value) || value.length > property.maxItems || value.some(item => typeof item !== 'string' || property.items.maxLength !== undefined && item.length > property.items.maxLength)) throw new Error(`工具参数 ${key} 类型或长度无效`)
      result[key] = [...value]
      continue
    }
    if (typeof value !== property.type) throw new Error(`工具参数 ${key} 类型无效`)
    result[key] = typeof value === 'string' && property.maxLength ? value.slice(0, property.maxLength) : value
  }
  return result
}
