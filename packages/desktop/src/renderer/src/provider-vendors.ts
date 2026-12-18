import type { ModelProviderPresetId } from '@antumi/protocol'

// Who sells each plan, and the logo its preset is marked with (ProviderMark). Zhipu sells the same
// plan as Z.ai abroad, under Z.ai's own logo.
export type ProviderVendor = 'volcengine' | 'zhipu' | 'kimi' | 'minimax' | 'bailian' | 'deepseek'
export type ProviderLogo = 'volcengine' | 'zhipu' | 'zai' | 'kimi' | 'minimax' | 'bailian' | 'deepseek'

export const PRESET_VENDOR: Record<ModelProviderPresetId, { vendor: ProviderVendor; logo: ProviderLogo }> = {
  'volcengine-agent-plan': { vendor: 'volcengine', logo: 'volcengine' },
  'volcengine-coding-plan': { vendor: 'volcengine', logo: 'volcengine' },
  'zhipu-glm-coding': { vendor: 'zhipu', logo: 'zhipu' },
  'zai-glm-coding': { vendor: 'zhipu', logo: 'zai' },
  'kimi-code': { vendor: 'kimi', logo: 'kimi' },
  'minimax-cn': { vendor: 'minimax', logo: 'minimax' },
  minimax: { vendor: 'minimax', logo: 'minimax' },
  'bailian-token-plan': { vendor: 'bailian', logo: 'bailian' },
  deepseek: { vendor: 'deepseek', logo: 'deepseek' }
}
