// The programs every app's backend carries: one bundled ESM file each. Kept apart from
// bundle-backend.mjs so the HarmonyOS packager bundles the same table.
export const BACKEND_ENTRIES = [
  ['daemon', 'packages/daemon/src/main.ts'],
  ['core', 'packages/core/src/main.ts'],
  ['usage-scan-worker', 'packages/core/src/usage-scan-worker.ts'],
  ['mcp', 'packages/core/src/mcp-main.ts'],
  // The phone gateway, which core forks beside itself (mobile-service.ts).
  ['gateway', 'packages/core/src/gateway-main.ts'],
  // The channel gateway, likewise (channel-service.ts): the chat platforms' connections.
  ['channel-gateway', 'packages/core/src/channel-gateway-main.ts'],
  ['wechat-ilink', 'packages/core/src/wechat-ilink-main.ts'],
  // CodeArts' bridge, which an agent stage runs (codearts-bridge-command.ts).
  ['codearts-bridge', 'packages/core/src/codearts-bridge-main.ts'],
  // SenseTime Raccoon's bridge to box-agent-acp, likewise (raccoon-bridge-command.ts).
  ['raccoon-bridge', 'packages/core/src/raccoon-bridge-main.ts'],
  // Antigravity's local Gemini compatibility relay, which a provider stage runs (gemini-relay-command.ts).
  ['gemini-relay', 'packages/core/src/gemini-relay-main.ts']
]
