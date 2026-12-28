import { safeStorage } from 'electron'
import { getState, setState } from '../database'
import { McpService } from './service'

const STORAGE_KEY = 'mcp_servers_v1'
const ENCRYPTED_PREFIX = 'enc:'

function readEncryptedState(): string | null {
  const raw = getState(STORAGE_KEY)
  if (!raw) return null
  if (raw.startsWith(ENCRYPTED_PREFIX)) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(raw.slice(ENCRYPTED_PREFIX.length), 'base64'))
      }
    } catch {
      return null
    }
  }
  return raw
}

function writeEncryptedState(value: string): void {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      setState(STORAGE_KEY, ENCRYPTED_PREFIX + safeStorage.encryptString(value).toString('base64'))
      return
    }
  } catch {
    /* Fall back to database state if OS keystore is unavailable in headless/CI tests. */
  }
  setState(STORAGE_KEY, value)
}

export const mcpService = new McpService({
  read: readEncryptedState,
  write: writeEncryptedState
})

export async function closeMcpService(): Promise<void> {
  await mcpService.dispose()
}
