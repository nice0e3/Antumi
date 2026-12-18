import { z } from 'zod'
import { MobileAccess, MobileHello } from '@antumi/protocol'
import { BRIDGE_NODES_MAX, OFFLINE_BATCH_MAX } from './bridge-protocol'

// What core and its gateway child say to each other over the IPC channel (gateway-main.ts). The
// gateway is core's own code, but its messages are parsed all the same.

export const GatewayDevice = z.object({ id: z.string(), publicKey: z.string(), access: MobileAccess })
export const GatewayPairing = z.object({ id: z.string(), psk: z.string(), expiresAt: z.number() })
export const PairingAnswer = z.union([z.object({ deviceId: z.string(), access: MobileAccess }), z.object({ rejected: z.string() })])

// A grant from the home bridge (bridge-nodes.ts): a pass and the nodes to use it at.
export const GatewayGrant = z.object({
  pass: z.string(), exp: z.number(), nodes: z.array(z.object({ address: z.string(), name: z.string().optional() })).max(BRIDGE_NODES_MAX)
})

export const GatewayConfig = z.object({
  port: z.number().int(),
  privateKey: z.string(),
  coreUrl: z.string(),
  computerName: z.string()
})
export type GatewayConfig = z.infer<typeof GatewayConfig>

export const CoreToGateway = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), config: GatewayConfig }),
  z.object({ type: z.literal('devices'), devices: z.array(GatewayDevice) }),
  z.object({ type: z.literal('pairing'), pairing: GatewayPairing.nullable() }),
  z.object({ type: z.literal('answer'), pairingId: z.string(), answer: PairingAnswer }),
  z.object({ type: z.literal('revoke'), deviceId: z.string() }),
  z.object({ type: z.literal('hosts'), hosts: z.array(z.string()).max(16) }),
  z.object({ type: z.literal('bridge'), bridge: z.object({
    address: z.string(), id: z.string(), secret: z.string(), key: z.string(), token: z.string().optional(), code: z.string().optional()
  }).nullable() }),
  z.object({ type: z.literal('bridgeArm'), session: z.string(), round: z.number().int().positive(), letters: z.array(z.object({
    ticket: z.string(), endpoint: z.string(), authorization: z.string(), body: z.string(), expiresAt: z.number()
  })).max(OFFLINE_BATCH_MAX) }),
  z.object({ type: z.literal('bridgeGrant'), grant: GatewayGrant.nullable() }),
  z.object({ type: z.literal('bridgeNodes'), enabled: z.boolean() })
])
export type CoreToGateway = z.infer<typeof CoreToGateway>

export const GatewayToCore = z.discriminatedUnion('type', [
  z.object({ type: z.literal('listening'), port: z.number().int() }),
  z.object({ type: z.literal('failed'), reason: z.enum(['port-in-use', 'error']), message: z.string() }),
  z.object({ type: z.literal('paired'), pairingId: z.string(), publicKey: z.string(), hello: MobileHello, code: z.string() }),
  z.object({ type: z.literal('bridge'), state: z.enum(['connecting', 'connected', 'failed']), error: z.string().nullable(),
    offline: z.object({ session: z.string(),
      outage: z.array(z.object({ round: z.number().int().positive(), ticket: z.string() })).max(OFFLINE_BATCH_MAX) }).optional(),
    draining: z.boolean().optional(), label: z.string().optional(),
    used: z.object({ token: z.string().optional(), code: z.string().optional() }).optional() }),
  z.object({ type: z.literal('bridgeGrant'), grant: GatewayGrant.nullable() }),
  z.object({ type: z.literal('bridgeNodes'), nodes: z.array(z.object({
    address: z.string(), name: z.string().optional(), state: z.enum(['connecting', 'connected', 'failed']), error: z.string().nullable(),
    draining: z.boolean().optional()
  })).max(BRIDGE_NODES_MAX) })
])
export type GatewayToCore = z.infer<typeof GatewayToCore>
