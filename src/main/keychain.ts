import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
/** 历史服务名：改名成 yyds短剧工厂以后也**不要**动它，否则用户已存的 Key 全部读不到 */
const SERVICE = 'ai.shortdrama.studio'

export type KeySlot = 'llm' | 'image' | 'video' | 'tts'

/**
 * API keys live in the macOS keychain, never in the SQLite file or the renderer.
 * Everything here runs in the main process; the renderer only ever learns
 * `hasKey`.
 */
export async function setKey(slot: KeySlot, secret: string): Promise<void> {
  const value = secret.trim()
  if (!value) return deleteKey(slot)
  await run('security', [
    'add-generic-password',
    '-a', slot,
    '-s', SERVICE,
    '-w', value,
    '-U'
  ])
}

export async function getKey(slot: KeySlot): Promise<string | null> {
  try {
    const { stdout } = await run('security', ['find-generic-password', '-a', slot, '-s', SERVICE, '-w'])
    const v = stdout.trim()
    return v || null
  } catch {
    return null
  }
}

export async function deleteKey(slot: KeySlot): Promise<void> {
  try {
    await run('security', ['delete-generic-password', '-a', slot, '-s', SERVICE])
  } catch {
    /* nothing stored */
  }
}

export async function hasKey(slot: KeySlot): Promise<boolean> {
  return (await getKey(slot)) !== null
}
