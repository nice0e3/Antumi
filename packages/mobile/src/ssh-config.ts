import { z } from 'zod'

export const DEFAULT_GATEWAY_PORT = 7820

export const SshAuth = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('key'), keyId: z.string().min(1).max(200) }),
  // The password itself is held by the native module, encrypted; only the choice to keep it is here.
  z.object({ kind: z.literal('password'), save: z.boolean().catch(false) })
])

export const SshEndpoint = z.object({
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535).catch(22),
  username: z.string().trim().min(1).max(200),
  auth: SshAuth
})

export const SshConfig = z.object({
  enabled: z.boolean().catch(true),
  mode: z.enum(['auto', 'ssh']).catch('auto'),
  endpoint: SshEndpoint,
  jump: SshEndpoint.optional(),
  gatewayPort: z.number().int().min(1).max(65535).catch(DEFAULT_GATEWAY_PORT)
})
export type SshAuth = z.infer<typeof SshAuth>
export type SshEndpoint = z.infer<typeof SshEndpoint>
export type SshConfig = z.infer<typeof SshConfig>

export function validateSshConfig(raw: unknown): SshConfig | null {
  const parsed = SshConfig.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function sshSummary(config: SshConfig | undefined, label: (key: 'sshDirect' | 'sshJump') => string): string | null {
  if (!config?.enabled) return null
  const target = `${config.endpoint.username}@${config.endpoint.host}:${config.endpoint.port}`
  return config.jump ? `${label('sshJump')} ${config.jump.host} · ${target}` : `${label('sshDirect')} ${target}`
}
