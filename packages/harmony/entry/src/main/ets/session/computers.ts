import { isRecord, numberOf, numberOrNull, parseJson, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'

// A computer this phone paired with, as it keeps it: what the QR code said, refreshed by each
// welcome. The same fields as the Android app's (packages/mobile/src/storage.ts).
export interface Computer {
  // The computer's public key, base64url: who it is.
  key: string
  name: string
  port: number
  hosts: string[]
  // Full ws:// addresses through the computer's bridge.
  bridges: string[]
  deviceId: string | null
  // 'view' or 'operate', as the computer last said.
  access: string | null
  pairedAt: number
  lastOnlineAt: number | null
}

function computerOf(value: JsonValue): Computer | null {
  if (!isRecord(value)) return null
  const key = textOrNull(value['key'])
  const port = numberOrNull(value['port'])
  if (key === null || port === null) return null
  return {
    key: key,
    name: textOf(value['name'], ''),
    port: port,
    hosts: textsOf(value['hosts']),
    bridges: textsOf(value['bridges']),
    deviceId: textOrNull(value['deviceId']),
    access: textOrNull(value['access']),
    pairedAt: numberOf(value['pairedAt'], 0),
    lastOnlineAt: numberOrNull(value['lastOnlineAt'])
  }
}

// What was saved, or none when it cannot be read: the phone then pairs again.
export function parseComputers(saved: string | null): Computer[] {
  if (saved === null) return []
  const json = parseJson(saved)
  const out: Computer[] = []
  if (!Array.isArray(json)) return out
  for (const each of json) {
    const computer = computerOf(each)
    if (computer !== null) out.push(computer)
  }
  return out
}

export function computersJson(computers: Computer[]): string {
  return JSON.stringify(computers)
}
