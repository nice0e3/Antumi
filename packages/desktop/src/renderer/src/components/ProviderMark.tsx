import type { ReactElement } from 'react'
import type { ModelProviderPreset } from '@antumi/protocol'
import { PRESET_VENDOR, type ProviderLogo } from '../provider-vendors'
import bailianLogo from '../assets/providers/bailian.svg'
import deepseekLogo from '../assets/deepseek.svg'
import minimaxLogo from '../assets/providers/minimax.svg'
import volcengineLogo from '../assets/providers/volcengine.svg'
import zhipuLogo from '../assets/providers/zhipu.svg'

// The vendors' logos from LobeHub's icon set (lobehub/lobe-icons, @lobehub/icons-static-svg, MIT);
// each logo is its vendor's trademark. Multicolour ones are files, so each keeps its gradient ids to
// itself; ones drawn partly in currentColor are inline, so they follow the theme.
const image = (src: string) => () => <img className="provider-logo" src={src} alt="" draggable={false} />

function KimiLogo() {
  return (
    <svg className="provider-logo" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#1783ff" d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" />
      <path fill="currentColor" d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" />
    </svg>
  )
}

function ZaiLogo() {
  return (
    <svg className="provider-logo" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
      <path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z" />
    </svg>
  )
}

const LOGOS = {
  volcengine: image(volcengineLogo),
  zhipu: image(zhipuLogo),
  zai: ZaiLogo,
  kimi: KimiLogo,
  minimax: image(minimaxLogo),
  bailian: image(bailianLogo),
  deepseek: image(deepseekLogo)
} satisfies Record<ProviderLogo, () => ReactElement>

// A preset's mark is its vendor's logo. A custom provider has a + and a local proxy its initial, as
// there is no vendor to show.
export function ProviderMark({ preset }: { preset: ModelProviderPreset | 'local' }) {
  if (preset === 'custom') return <span className="provider-mark" data-vendor="custom" aria-hidden="true">+</span>
  if (preset === 'local') return <span className="provider-mark" data-vendor="local" aria-hidden="true">C</span>
  const { vendor, logo } = PRESET_VENDOR[preset]
  const Logo = LOGOS[logo]
  return <span className="provider-mark" data-vendor={vendor} aria-hidden="true"><Logo /></span>
}
