import type { ReactElement } from 'react'
import type { AgentKind, ChannelPlatform } from '@antumi/protocol'
import deepseekMark from '../assets/deepseek.svg'
import antigravityMark from '../assets/antigravity.svg'
import geminiMark from '../assets/gemini-cli.svg'
import codebuddyMark from '../assets/codebuddy.svg'
import workbuddyMark from '../assets/workbuddy.svg'
import codeartsMark from '../assets/codearts.svg'
import doubaoMark from '../assets/doubao.png'
import raccoonMark from '../assets/raccoon.png'

// Line icons on a 20px grid; they take the button's text color.
const stroked = {
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
} as const

// Solar Linear artwork by 480 Design. See public/licenses/solar-icons.txt.
const solarStroked = { ...stroked, viewBox: '0 0 24 24', strokeWidth: 1.5 } as const

export function HeartIcon() {
  return <svg {...solarStroked}><path d="M8.96173 18.9108C6.01943 16.5913 2 14 2 9.13704C2 4.2741 7.50016 0.825403 12 5.50057C16.4998 0.825403 22 4.2741 22 9.13704C22 14 17.9806 16.5913 15.0383 18.9108C14 19.7293 13 20.4999 12 20.4999C11 20.4999 10 19.7293 8.96173 18.9108Z" /></svg>
}

export function HelpIcon() {
  return (
    <svg {...solarStroked}>
      <circle cx="12" cy="12" r="10" />
      <path d="M10.125 8.875C10.125 7.83947 10.9645 7 12 7C13.0355 7 13.875 7.83947 13.875 8.875C13.875 9.56245 13.505 10.1635 12.9534 10.4899C12.478 10.7711 12 11.1977 12 11.75V13" />
      <path d="M12 16H12.0001" />
    </svg>
  )
}

export function StarIcon() {
  return <svg {...stroked}><path d="m10 2.5 2.3 4.7 5.2.8-3.7 3.7.9 5.2-4.7-2.5-4.7 2.5.9-5.2L2.5 8l5.2-.8L10 2.5Z" /></svg>
}

export function PlayIcon() {
  return (
    <svg {...stroked}>
      <path d="M6.5 4.9v10.2a.7.7 0 0 0 1.05.6l8.1-5.1a.7.7 0 0 0 0-1.2l-8.1-5.1a.7.7 0 0 0-1.05.6z" />
    </svg>
  )
}

export function PauseIcon() {
  return (
    <svg {...stroked}>
      <rect x="5.5" y="4.5" width="3" height="11" rx="0.8" />
      <rect x="11.5" y="4.5" width="3" height="11" rx="0.8" />
    </svg>
  )
}

export function CheckIcon() {
  return (
    <svg {...stroked}>
      <path d="M4.5 10.5l3.5 3.5 7.5-8" />
    </svg>
  )
}

// Handing work in for review: a checked clipboard. An arrow into a tray read as a download.
export function SubmitIcon() {
  return (
    <svg {...stroked}>
      <path d="M7 4H5.8A1.3 1.3 0 0 0 4.5 5.3v10.4A1.3 1.3 0 0 0 5.8 17h8.4a1.3 1.3 0 0 0 1.3-1.3V5.3A1.3 1.3 0 0 0 14.2 4H13" />
      <rect x="7" y="2.8" width="6" height="2.6" rx=".8" />
      <path d="M7.3 11.2l1.9 1.9 3.6-3.8" />
    </svg>
  )
}

export function ReopenIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 10a6.5 6.5 0 1 0 6.5-6.5 7 7 0 0 0-4.9 2L3.5 7" />
      <path d="M3.5 3.5V7H7" />
    </svg>
  )
}

export function MoreIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="10" r="1.4" />
      <circle cx="10" cy="10" r="1.4" />
      <circle cx="15" cy="10" r="1.4" />
    </svg>
  )
}

export function CloseIcon() {
  return (
    <svg {...stroked}>
      <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />
    </svg>
  )
}

export function PlusIcon() {
  return (
    <svg {...stroked}>
      <path d="M10 4.5v11M4.5 10h11" />
    </svg>
  )
}

export function MaximizeIcon() {
  return (
    <svg {...stroked}>
      <path d="M11.5 4h4.5v4.5M8.5 16H4v-4.5M16 4l-5 5M4 16l5-5" />
    </svg>
  )
}

export function RestoreIcon() {
  return (
    <svg {...stroked}>
      <path d="M15.5 9H11V4.5M4.5 11H9v4.5M11 9l5-5M9 11l-5 5" />
    </svg>
  )
}

export function ExpandAllIcon() {
  return <svg {...stroked}><path d="m6 6 4-4 4 4M6 14l4 4 4-4M4 10h12" /></svg>
}

export function CollapseAllIcon() {
  return <svg {...stroked}><path d="m6 3 4 4 4-4M6 17l4-4 4 4M4 10h12" /></svg>
}

export function ChevronDownIcon() {
  return (
    <svg {...stroked}>
      <path d="M6 8l4 4 4-4" />
    </svg>
  )
}

// Claude's own mark, from Simple Icons 16.32.0 (the drawing is CC0; the logo is Anthropic's trademark).
function ClaudeMark() {
  return (
    <svg className="agent-mark agent-mark-claude" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" />
    </svg>
  )
}

// OpenAI's blossom from openai.com/brand, used under its logo terms: the path unaltered, black or
// white only. The viewBox trims the file's wide margin so it matches Claude's size; some clear space stays.
function CodexMark() {
  return (
    <svg className="agent-mark agent-mark-codex" viewBox="138 138 440 440" fill="currentColor" aria-hidden="true">
      <path d="M508.749 317.399C516.777 287.314 508.991 253.884 485.389 230.282C461.788 206.681 428.36 198.895 398.273 206.923C376.231 184.928 343.39 174.956 311.148 183.596C278.906 192.234 255.45 217.292 247.36 247.361C217.291 255.451 192.233 278.91 183.595 311.149C174.957 343.391 184.927 376.232 206.924 398.274C198.896 428.359 206.683 461.789 230.284 485.391C253.885 508.992 287.313 516.779 317.401 508.75C339.442 530.745 372.286 540.717 404.525 532.079C436.767 523.441 460.223 498.384 468.313 468.315C498.383 460.224 523.44 436.766 532.078 404.526C540.716 372.285 530.747 339.443 508.749 317.402V317.399ZM470.899 244.776C486.892 260.77 493.488 282.601 490.687 303.412L415.577 260.046C412.411 258.218 408.509 258.218 405.345 260.046L317.401 310.82V277.526C317.401 275.191 318.652 273.005 320.676 271.837L387.644 233.174C414.178 218.353 448.346 222.223 470.901 244.776H470.899ZM357.837 311.144L398.275 334.491V381.185L357.837 404.532L317.398 381.185V334.491L357.837 311.144ZM264.776 269.693C265.207 239.305 285.644 211.649 316.453 203.393C338.3 197.54 360.505 202.744 377.127 215.573L302.014 258.937C298.848 260.764 296.898 264.144 296.898 267.798V369.346L268.065 352.699C266.043 351.531 264.776 349.353 264.776 347.017V269.691V269.693ZM203.391 316.454C209.244 294.608 224.854 277.978 244.276 269.999V356.73C244.276 360.384 246.226 363.763 249.392 365.591L337.337 416.365L308.503 433.013C306.481 434.181 303.961 434.188 301.939 433.02L234.971 394.357C208.868 378.789 195.138 347.261 203.391 316.454ZM244.775 470.9C228.781 454.906 222.186 433.075 224.986 412.264L300.096 455.63C303.263 457.457 307.164 457.457 310.328 455.63L398.273 404.856V438.149C398.273 440.485 397.022 442.671 394.997 443.839L328.029 482.502C301.495 497.322 267.327 493.452 244.772 470.9H244.775ZM450.897 445.982C450.466 476.371 430.029 504.027 399.22 512.283C377.373 518.136 355.168 512.932 338.547 500.102L413.659 456.738C416.826 454.911 418.775 451.532 418.775 447.877V346.329L447.609 362.977C449.631 364.145 450.897 366.323 450.897 368.659V445.985V445.982ZM512.282 399.221C506.429 421.068 490.819 437.697 471.397 445.676V358.946C471.397 355.292 469.448 351.912 466.281 350.085L378.336 299.311L407.17 282.663C409.192 281.495 411.712 281.487 413.734 282.655L480.702 321.318C506.805 336.887 520.536 368.415 512.282 399.221Z" />
    </svg>
  )
}

// Magpie uses this standalone Cursor mark as a mask; keep it following the theme here too.
function CursorMark() {
  return (
    <svg className="agent-mark agent-mark-cursor" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
      <path d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z" />
    </svg>
  )
}

// OpenCode's mark, the two paths of its brand logo (sst/opencode,
// packages/console/app/src/asset/brand) unaltered, in one colour like Codex's: the frame, and the block it holds
// shown lighter as the logo does. The viewBox centres the 240-wide drawing in a square.
function OpenCodeMark() {
  return (
    <svg className="agent-mark agent-mark-opencode" viewBox="-30 0 300 300" fill="currentColor" aria-hidden="true">
      <path d="M180 240H60V120H180V240Z" opacity="0.45" />
      <path fillRule="evenodd" d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z" />
    </svg>
  )
}

// Pi's mark, the three paths of pi.dev/favicon.svg unaltered, in one colour as its own two themes
// draw it (near black, near white).
function PiMark() {
  return (
    <svg className="agent-mark agent-mark-pi" viewBox="0 0 560 560" fill="currentColor" aria-hidden="true">
      <path d="M420 280H280V140H0V0H420V280Z" />
      <path d="M560 560H420V280H560V560Z" />
      <path d="M140 560H0V140H140V280H280V420H140V560Z" />
    </svg>
  )
}

function NoAgentMark() {
  return (
    <svg className="agent-mark agent-mark-none" {...stroked} strokeDasharray="2.4 2.2">
      <rect x="3" y="3" width="14" height="14" rx="4" />
    </svg>
  )
}

// Magpie's coloured assets keep their gradients local to each SVG document.
function DeepSeekMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" aria-hidden="true">
      <image href={deepseekMark} width="24" height="24" />
    </svg>
  )
}

function AntigravityMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" aria-hidden="true">
      <image href={antigravityMark} width="24" height="24" />
    </svg>
  )
}

// ZCode's mark: the three paths of the Z in Z.ai's logo (zai-org/ZCode,
// packages/ui/src/assets/provider-icons/logo-zai.svg) unaltered, without the tile behind them, in
// one colour. The viewBox centres the letter in a square.
function ZCodeMark() {
  return (
    <svg className="agent-mark agent-mark-zcode" viewBox="2.45 2.47 12.6 12.6" fill="currentColor" aria-hidden="true">
      <path d="M9.03854 3.86902L8.2306 5.01755C8.1036 5.19645 7.89598 5.306 7.67092 5.306H3.26767V3.86328C3.26767 3.86902 9.03854 3.86902 9.03854 3.86902Z" />
      <path d="M14.5209 3.86328L7.59573 13.6741H2.97913L9.90426 3.86328H14.5209Z" />
      <path d="M8.46146 13.6732L9.27514 12.5189C9.40214 12.34 9.60975 12.2305 9.83482 12.2305H14.2323V13.6732H8.46146Z" />
    </svg>
  )
}

function KimiMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" />
      <path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" />
    </svg>
  )
}

function GeminiMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" aria-hidden="true">
      <image href={geminiMark} width="24" height="24" />
    </svg>
  )
}

// Multica's CodeBuddy artwork stays in its own SVG document so clip ids never collide.
function CodeBuddyMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" aria-hidden="true">
      <image href={codebuddyMark} width="24" height="24" />
    </svg>
  )
}

// WorkBuddy's own logo (assets.workbuddy.cn/.../logo.svg, the site's favicon), kept unaltered but for its ids, which carry a
// prefix so they do not collide with another mark's on the page; in its own SVG document, as CodeBuddy's is.
function WorkBuddyMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 40 40" aria-hidden="true">
      <image href={workbuddyMark} width="40" height="40" />
    </svg>
  )
}

// CodeArts' logo from Huawei Cloud's CodeArts web console (codearts-logo.svg), kept unaltered; the
// viewBox keeps its drawing and leaves out the empty tile around it.
function CodeArtsMark() {
  return (
    <svg className="agent-mark agent-mark-codearts" viewBox="12 12 48 48" aria-hidden="true">
      <image href={codeartsMark} width="72" height="72" />
    </svg>
  )
}

// TRAE's mark, from Simple Icons 16.39.0 (the drawing is CC0; the logo is ByteDance's trademark).
function TraeMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M24 20.5H3.5V17H0V3.5h24ZM3.5 17h17V7h-17Zm8.5-5-2.5 2.5L7 12l2.5-2.5Zm7 0-2.5 2.5L14 12l2.5-2.5z" />
    </svg>
  )
}

// omp's Pi with its plugin connector, from assets/icon.svg in can1357/oh-my-pi, in one colour.
function OmpMark() {
  return (
    <svg className="agent-mark" viewBox="10 -5 100 100" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M10 8h100v12H10zM25 20h12v62H25zM75 20h12v35h4v16H71V55h4zM76 59v8h3v-8zm6 0v8h3v-8z" />
    </svg>
  )
}

// A monogram "H" for Hermes Agent (official marks are colour assets; this is the monochrome stand-in).
function HermesMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 3h4v6h8V3h4v18h-4v-6H8v6H4z" />
    </svg>
  )
}

// MiniMax Code's mark in the Agent Client Protocol registry (minimax-code.svg).
function MiniMaxMark() {
  return <svg className="agent-mark" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M2 3h3l3 5 3-5h3v10h-2V6.5l-4 6-4-6V13H2V3Z" /></svg>
}

// Qoder's mark in the Agent Client Protocol registry (agentclientprotocol/registry, qoder/icon.svg),
// shared by Qoder (Global) and Qoder CN in monochrome currentColor.
function QoderMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 1024 1024" fill="currentColor" aria-hidden="true">
      <path d="M376.91904 130.12992c-66.9696 17.45408-106.24 40.54528-153.5744 89.41056-49.21856 51.01568-80.41984 111.69792-91.17696 176.9472-5.376 33.82784-5.64736 179.35872-0.26624 209.16224 9.41056 51.28192 36.57728 97.46944 73.69216 124.31872 19.6352 14.49984 297.99936 159.75936 320.59392 167.54688 16.13824 5.63712 26.624 7.24992 53.79072 8.32 29.58336 1.0752 37.11488 0.27136 62.39744-5.90336 28.50816-6.71232 62.1312-18.52928 79.88224-28.19584l9.14432-4.83328 25.81504 12.0832c22.3232 10.4704 28.77952 12.34944 47.87712 13.42464 20.1728 1.0752 23.3984 0.5376 39.26528-6.97856 20.1728-9.40032 36.57728-24.704 45.45536-42.96192L896 829.8496V427.09504l-6.18496-21.4784c-12.91264-45.1072-36.31104-80.55296-67.77856-104.18176-21.7856-16.37888-301.76768-163.7888-325.43232-171.5712-13.45024-4.3008-26.09152-5.90848-53.79072-6.71744-33.35168-0.80384-38.7328-0.26624-65.8944 6.98368z m99.51232 69.00736c11.29472 3.75808 142.54592 71.69024 147.38432 75.9808 1.08032 1.0752-3.2256 3.49184-9.41056 5.376-22.3232 6.7072-69.12 33.024-93.06112 52.62336-64.54784 53.16608-110.26944 132.9152-121.2928 211.85024-3.23072 23.6288-3.76832 176.4096-0.54272 195.47136 1.0752 7.24992 1.6128 12.88704 1.0752 12.88704-0.80384 0-33.88416-17.18272-73.9584-38.39488-80.41984-42.15296-94.94528-52.62848-109.19936-79.2064-15.05792-27.92448-16.67584-41.08288-16.67584-133.9904 0-92.89728 1.34656-104.71424 16.13824-142.30528 34.42688-89.41056 110.27456-151.16288 203.0592-165.66272 13.184-1.87904 43.30496 0.80384 56.48384 5.37088z m260.88448 139.35104c45.45536 11.81184 75.84768 45.37856 84.992 93.70624 2.95936 15.3088 3.2256 377.51808 0.26624 381.81376-1.0752 1.6128-4.57216 4.29568-7.79776 6.17472-5.10976 2.41664-11.02848 0.5376-41.4208-13.15328-20.43904-9.40032-39.26528-16.11264-44.37504-16.11264-5.64736 0-19.0976 5.37088-36.57728 14.49984-28.24192 14.76608-64.8192 26.58304-93.59872 29.80352-33.88928 4.02944-73.15456-10.20416-96.55296-34.90304-15.06304-15.8464-21.7856-28.73344-28.50816-53.70368-7.26528-28.72832-6.72768-30.06976 18.0224-48.32768 49.4848-36.52096 94.6688-98.81088 115.10784-159.49312 11.83232-35.1744 13.71648-50.74944 15.32928-118.94784l1.34656-66.31936 16.94208-5.64224c40.3456-13.42464 69.92896-16.37376 96.82432-9.3952z m-187.72992 110.08512c-1.6128 40.00768-6.99392 62.29504-23.3984 96.6656-10.75712 22.5536-36.31104 59.06944-49.75616 71.15264l-7.26016 6.71232 1.0752-40.27904c1.34144-34.36544 2.41664-43.4944 8.87296-63.09376 12.6464-38.66624 32.54272-74.37824 58.09664-103.10656 9.50272-10.74176 13.62432-0.09216 12.36992 31.9488z" />
    </svg>
  )
}

// Kiro CLI's mark in the Agent Client Protocol registry (agentclientprotocol/registry, kiro/icon.svg),
// in monochrome currentColor.
function KiroMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M17.383 5.422a7.556 7.556 0 0 1 6.008 3.805c.148.257.406.796.52 1.085.394 1 .632 2.157.769 3.75.035.38.05 1.965.023 2.407-.125 2.168-.625 4.183-1.515 6.078a9.77 9.77 0 0 1-.801 1.437c-.93 1.305-2.320 2.332-3.480 2.570-.895.184-1.602-.1-2.048-.827a3.420 3.420 0 0 1-.25-.528c-.035-.097-.062-.129-.086-.09-.003.008-.09.075-.191.153-.95.722-2.02 1.175-3.059 1.293-.273.03-.859.023-1.085-.016-.715-.121-1.286-.441-1.649-.93a2.563 2.563 0 0 1-.328-.632c-.117-.36-.156-.813-.117-1.227.054-.55.226-1.184.484-1.766a.48.48 0 0 0 .043-.117 2.11 2.11 0 0 0-.137.055c-.363.16-.898.305-1.308.351-.844.098-1.426-.14-1.715-.699-.106-.203-.149-.39-.16-.676-.008-.261.008-.43.066-.656.059-.23.121-.367.403-.89.382-.72.492-.946.636-1.348.328-.899.48-1.723.688-3.754.148-1.469.254-2.14.433-2.766.028-.09.078-.277.114-.414.796-3.074 3.113-5.183 6.148-5.601.129-.016.309-.04.399-.047.238-.016.96-.02 1.195 0ZM16.754 11.336a.815.815 0 0 0-.375.219c-.176.18-.293.441-.356.804-.039.235-.058.602-.039.868.028.406.082.64.204.894.128.262.304.426.546.496.106.031.383.031.5 0 .422-.113.703-.531.801-1.191a4.822 4.822 0 0 0-.012-.95c-.062-.378-.183-.675-.359-.863a.808.808 0 0 0-.648-.293.804.804 0 0 0-.262.016ZM20.375 11.328a1.01 1.01 0 0 0-.363.188c-.164.144-.293.402-.364.718-.05.23-.07.426-.07.743 0 .32.02.511.07.742.11.496.352.808.688.898.121.031.379.031.5 0 .402-.105.68-.5.781-1.11.035-.198.047-.648.024-.87-.063-.63-.293-1.059-.649-1.23a1.513 1.513 0 0 0-.219-.079 1.362 1.362 0 0 0-.398 0Z" />
    </svg>
  )
}

// Doubao's app icon (doubao.com), downscaled to 64px; a picture rather than a mark, as WorkBuddy's is.
function DoubaoMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" aria-hidden="true">
      <image href={doubaoMark} width="24" height="24" />
    </svg>
  )
}

// SenseTime Raccoon's app icon (xiaohuanxiong.com), downscaled to 64px, as Doubao's is.
function RaccoonMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 24 24" aria-hidden="true">
      <image href={raccoonMark} width="24" height="24" />
    </svg>
  )
}

// OpenClaw's ui/public/favicon.svg, in one colour with the eyes cut out.
function OpenClawMark() {
  return (
    <svg className="agent-mark" viewBox="0 0 120 120" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M60 10 C30 10 15 35 15 55 C15 75 30 95 45 100 L45 110 L55 110 L55 100 C55 100 60 102 65 100 L65 110 L75 110 L75 100 C90 95 105 75 105 55 C105 35 90 10 60 10ZM39 35a6 6 0 1 0 12 0a6 6 0 1 0-12 0M69 35a6 6 0 1 0 12 0a6 6 0 1 0-12 0" />
      <path d="M20 45 C5 40 0 50 5 60 C10 70 20 65 25 55 C28 48 25 45 20 45ZM100 45 C115 40 120 50 115 60 C110 70 100 65 95 55 C92 48 95 45 100 45ZM46 14Q35 3 29 7L31 10Q36 8 44 17ZM74 14Q85 3 91 7L89 10Q84 8 76 17Z" />
    </svg>
  )
}

const AGENT_MARKS = { claude: ClaudeMark, codex: CodexMark, cursor: CursorMark, opencode: OpenCodeMark, pi: PiMark, dsh: DeepSeekMark, antigravity: AntigravityMark, zcode: ZCodeMark, kimi: KimiMark, gemini: GeminiMark, codebuddy: CodeBuddyMark, codearts: CodeArtsMark, trae: TraeMark, omp: OmpMark, hermes: HermesMark, workbuddy: WorkBuddyMark, mcode: MiniMaxMark, qoder: QoderMark, qodercn: QoderMark, kiro: KiroMark, doubao: DoubaoMark, raccoon: RaccoonMark, openclaw: OpenClawMark } satisfies Record<AgentKind, () => ReactElement>

export function AgentIcon({ agent }: { agent: AgentKind | null }) {
  if (agent === null) return <NoAgentMark />
  const Mark = AGENT_MARKS[agent]
  return <Mark />
}

// Slack's mark in its own four colours, from gilbarbara/logos (CC0) via Iconify; the logo is Slack's trademark.
function SlackMark() {
  return (
    <svg className="channel-mark" viewBox="0 0 256 256" aria-hidden="true">
      <path fill="#e01e5a" d="M53.841 161.32c0 14.832-11.987 26.82-26.819 26.82S.203 176.152.203 161.32c0-14.831 11.987-26.818 26.82-26.818H53.84zm13.41 0c0-14.831 11.987-26.818 26.819-26.818s26.819 11.987 26.819 26.819v67.047c0 14.832-11.987 26.82-26.82 26.82c-14.83 0-26.818-11.988-26.818-26.82z" />
      <path fill="#36c5f0" d="M94.07 53.638c-14.832 0-26.82-11.987-26.82-26.819S79.239 0 94.07 0s26.819 11.987 26.819 26.819v26.82zm0 13.613c14.832 0 26.819 11.987 26.819 26.819s-11.987 26.819-26.82 26.819H26.82C11.987 120.889 0 108.902 0 94.069c0-14.83 11.987-26.818 26.819-26.818z" />
      <path fill="#2eb67d" d="M201.55 94.07c0-14.832 11.987-26.82 26.818-26.82s26.82 11.988 26.82 26.82s-11.988 26.819-26.82 26.819H201.55zm-13.41 0c0 14.832-11.988 26.819-26.82 26.819c-14.831 0-26.818-11.987-26.818-26.82V26.82C134.502 11.987 146.489 0 161.32 0s26.819 11.987 26.819 26.819z" />
      <path fill="#ecb22e" d="M161.32 201.55c14.832 0 26.82 11.987 26.82 26.818s-11.988 26.82-26.82 26.82c-14.831 0-26.818-11.988-26.818-26.82V201.55zm0-13.41c-14.831 0-26.818-11.988-26.818-26.82c0-14.831 11.987-26.818 26.819-26.818h67.25c14.832 0 26.82 11.987 26.82 26.819s-11.988 26.819-26.82 26.819z" />
    </svg>
  )
}

// Feishu's mark, the three paths of the open platform's own favicon (lf-package-cn.feishucdn.com,
// lark/open/website/favicon-logo.svg) without its white tile, Lark's too; the logo is ByteDance's trademark.
function FeishuMark() {
  return (
    <svg className="channel-mark" viewBox="1.05 0.75 14.5 14.5" aria-hidden="true">
      <path fill="#00D6B9" d="M8.5611 8.26287L8.59322 8.23075C8.6141 8.20988 8.63658 8.18739 8.65906 8.16652L8.70402 8.12316L8.8373 7.99148L9.02037 7.81324L9.17613 7.65908L9.32226 7.51456L9.47481 7.36361L9.61452 7.22551L9.81043 7.03281C9.84737 6.99588 9.8859 6.96055 9.92444 6.92522C9.9951 6.86099 10.069 6.79836 10.1428 6.73734C10.2119 6.68274 10.2825 6.62975 10.3548 6.57836C10.456 6.5061 10.5603 6.44026 10.6663 6.37603C10.7707 6.31501 10.8783 6.2572 10.9875 6.2026C11.0903 6.15282 11.1963 6.10625 11.3038 6.0645C11.3633 6.04041 11.4243 6.01954 11.4853 5.99866C11.5158 5.98903 11.5463 5.97779 11.5784 5.96815C11.3071 4.90028 10.8109 3.90468 10.122 3.04556C9.98868 2.88016 9.78634 2.78381 9.57438 2.78381H3.94598C3.88817 2.78381 3.84 2.83038 3.84 2.8898C3.84 2.92352 3.85605 2.95403 3.88335 2.97491C5.80391 4.38321 7.39689 6.19297 8.54826 8.27732L8.5611 8.26287Z" />
      <path fill="#3370FF" d="M6.32424 13.2168C9.23077 13.2168 11.7631 11.6126 13.0831 9.24238C13.1297 9.15887 13.1747 9.07537 13.218 8.99026C13.1522 9.11712 13.0783 9.23917 12.9964 9.35478C12.9675 9.39493 12.9386 9.43508 12.9081 9.47522C12.8696 9.525 12.831 9.57157 12.7909 9.61814C12.7588 9.65507 12.7266 9.6904 12.6929 9.72573C12.6255 9.79638 12.5548 9.86383 12.4809 9.92646C12.4392 9.96178 12.3991 9.99551 12.3557 10.0276C12.3059 10.0662 12.2545 10.1031 12.2031 10.1368C12.171 10.1593 12.1373 10.1802 12.1036 10.2011C12.0699 10.2219 12.0345 10.2428 11.9976 10.2637C11.9253 10.3038 11.8499 10.3424 11.7744 10.3761C11.7085 10.405 11.6411 10.4323 11.5737 10.458C11.4998 10.4853 11.4259 10.5094 11.3488 10.5302C11.2348 10.5624 11.1208 10.5864 11.0036 10.6041C10.9201 10.617 10.8334 10.6266 10.7483 10.633C10.6583 10.6394 10.5668 10.641 10.4753 10.641C10.3741 10.6394 10.2729 10.633 10.1702 10.6218C10.0947 10.6137 10.0192 10.6025 9.94375 10.5897C9.87791 10.5784 9.81208 10.564 9.74624 10.5479C9.71091 10.5399 9.67719 10.5302 9.64186 10.5206C9.54551 10.4949 9.44916 10.4676 9.35281 10.4403C9.30464 10.4259 9.25646 10.413 9.20989 10.3986C9.13763 10.3777 9.06698 10.3552 8.99632 10.3327C8.93851 10.3151 8.8807 10.2958 8.82289 10.2765C8.76829 10.2589 8.71209 10.2412 8.65749 10.2219L8.54508 10.1834C8.50012 10.1673 8.45355 10.1513 8.40859 10.1352L8.31224 10.0999C8.24801 10.0774 8.18378 10.0533 8.12115 10.0292C8.08421 10.0148 8.04728 10.0019 8.01035 9.98748C7.96057 9.96821 7.91239 9.94894 7.86261 9.92967C7.81123 9.90879 7.75823 9.88792 7.70685 9.86704L7.60568 9.82529L7.48043 9.7739L7.38408 9.73376L7.28452 9.6904L7.1978 9.65186L7.11912 9.61653L7.03883 9.5796L6.95693 9.54106L6.85255 9.49288L6.74336 9.4415C6.70482 9.42223 6.66628 9.40456 6.62774 9.38529L6.52978 9.33712C4.80192 8.4748 3.24267 7.31218 1.92269 5.90227C1.88254 5.86052 1.8167 5.85731 1.77335 5.89746C1.75247 5.91673 1.73962 5.94563 1.73962 5.97454L1.74284 10.9413V11.3444C1.74284 11.5788 1.85845 11.7972 2.05276 11.9273C3.31654 12.772 4.80353 13.22 6.32424 13.2168Z" />
      <path fill="#133C9A" d="M14.8656 6.21539C13.8844 5.73525 12.7619 5.63248 11.7101 5.92795C11.6652 5.94079 11.6218 5.95364 11.5784 5.96649C11.5479 5.97612 11.5174 5.98576 11.4853 5.997C11.4243 6.01787 11.3633 6.04036 11.3039 6.06284C11.1963 6.10459 11.0919 6.15116 10.9875 6.20094C10.8783 6.25393 10.7707 6.31174 10.6663 6.37276C10.5588 6.43539 10.456 6.50283 10.3548 6.57509C10.2825 6.62648 10.2119 6.67947 10.1428 6.73407C10.0674 6.79509 9.99511 6.85611 9.92445 6.92195C9.88591 6.95728 9.84898 6.99261 9.81044 7.02954L9.61453 7.22224L9.47482 7.36034L9.32227 7.51129L9.17614 7.65581L9.02038 7.80997L8.83892 7.98982L8.70564 8.1215L8.66067 8.16485C8.6398 8.18573 8.61732 8.20821 8.59483 8.22909L8.56272 8.2612L8.51294 8.30777C8.49367 8.32544 8.476 8.34149 8.45673 8.35916C7.97338 8.80397 7.43383 9.18455 6.85413 9.49447L6.9585 9.54265L7.0404 9.58119L7.12069 9.61812L7.19938 9.65345L7.28609 9.69199L7.38565 9.73534L7.482 9.77549L7.60725 9.82688L7.70842 9.86863C7.75981 9.8895 7.8128 9.91038 7.86419 9.93125C7.91236 9.95052 7.96214 9.9698 8.01192 9.98907C8.04886 10.0035 8.08579 10.0164 8.12272 10.0308C8.18696 10.0549 8.25119 10.0774 8.31382 10.1015L8.41016 10.1368C8.45513 10.1529 8.50009 10.1689 8.54666 10.185L8.65907 10.2235C8.71366 10.2412 8.76826 10.2604 8.82447 10.2781C8.88228 10.2974 8.94008 10.315 8.99789 10.3343C9.06855 10.3568 9.14081 10.3777 9.21147 10.4002C9.25964 10.4146 9.30782 10.4291 9.35439 10.4419C9.45073 10.4692 9.54708 10.4965 9.64343 10.5222C9.67876 10.5318 9.71248 10.5399 9.74781 10.5495C9.81365 10.5656 9.87949 10.5784 9.94533 10.5912C10.0208 10.6041 10.0963 10.6153 10.1717 10.6234C10.2745 10.6346 10.3757 10.641 10.4769 10.6426C10.5684 10.6442 10.6599 10.641 10.7498 10.6346C10.8366 10.6282 10.9217 10.6185 11.0052 10.6057C11.1208 10.588 11.2364 10.5623 11.3504 10.5318C11.4259 10.511 11.5014 10.4869 11.5752 10.4596C11.6427 10.4355 11.7101 10.4082 11.776 10.3777C11.8514 10.344 11.9269 10.3054 11.9992 10.2653C12.0345 10.246 12.0698 10.2251 12.1052 10.2026C12.1405 10.1818 12.1726 10.1593 12.2047 10.1384C12.2561 10.1031 12.3075 10.0677 12.3573 10.0292C12.4006 9.99709 12.4424 9.96337 12.4825 9.92804C12.5548 9.86542 12.6254 9.79797 12.6929 9.72732C12.7266 9.69199 12.7587 9.65666 12.7908 9.61973C12.831 9.57316 12.8711 9.52498 12.9081 9.47681C12.9386 9.43827 12.9675 9.39812 12.9964 9.35637C13.0767 9.24075 13.1505 9.12032 13.2164 8.99506L13.2919 8.84572L13.9631 7.50807L13.9711 7.49202C14.1927 7.01348 14.4946 6.58312 14.8656 6.21539Z" />
    </svg>
  )
}

// DingTalk's wing, the path of its open platform's own favicon (img.alicdn.com, O1CN01WMvMRG1ks3Ixc9x1v),
// centred; the logo is Alibaba's trademark.
function DingtalkMark() {
  return (
    <svg className="channel-mark" viewBox="-5.5 0 31 31" aria-hidden="true">
      <path fill="#007FFF" d="M18.975 14.517C13.963 10.704 8.313 5.654 2.118.24 1.63-.187 1.197-.02.98.548-.416 4.18.936 7.405 3.123 9.265c2.195 1.867 5.459 3.586 7.458 4.498.078.035.01.148-.069.114C6.84 12.283 4.285 11.132.82 8.5c-.373-.284-.75-.174-.796.38-.283 3.472 1.972 6.198 4.489 7.12 1.557.571 3.261.887 4.842 1.075.082.01.064.13-.02.13-2.036.007-4.497-.474-6.626-1.28-.45-.17-.605.183-.535.463.363 1.467 2.205 3.71 5.136 4.18.548.089 1.133.1 1.653.085.124-.003.154.064.114.158 0 0-1.992 3.362-2.079 3.505-.068.112-.026.202.115.202h2.628c.121 0 .196.077.134.179-.062.101-3.509 5.733-3.672 6.002-.142.234.026.413.292.22l11.597-8.365c.144-.104.11-.245-.093-.245h-2.357c-.153 0-.188-.101-.083-.205.105-.103 2.675-2.627 3.587-3.57.952-.986 1.438-2.792-.171-4.016" />
    </svg>
  )
}

const CHANNEL_MARKS = { slack: SlackMark, feishu: FeishuMark, lark: FeishuMark, dingtalk: DingtalkMark, wecom: ChatIcon } satisfies Record<ChannelPlatform, () => ReactElement>

// A chat platform an agent answers on, by its own logo.
export function ChannelPlatformIcon({ platform }: { platform: ChannelPlatform }) {
  const Mark = CHANNEL_MARKS[platform]
  return <Mark />
}

// Two columns side by side.
export function SplitIcon() {
  return (
    <svg {...stroked}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
      <path d="M10 3.5v13" />
    </svg>
  )
}

export function InspectorIcon() {
  return (
    <svg {...stroked}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
      <path d="M11.5 3.5v13M13.8 7.5h1.7M13.8 10h1.7" />
    </svg>
  )
}

// Something stands in the way: a triangle with a mark in it.
export function WarningIcon() {
  return (
    <svg {...stroked}>
      <path d="M8.6 3.6 2.9 13.4a1.6 1.6 0 0 0 1.4 2.4h11.4a1.6 1.6 0 0 0 1.4-2.4L11.4 3.6a1.6 1.6 0 0 0-2.8 0z" />
      <path d="M10 8v3M10 13.6v.1" />
    </svg>
  )
}

// A commit on its line, as git tools draw one.
export function CommitIcon() {
  return (
    <svg {...stroked}>
      <circle cx="10" cy="10" r="3" />
      <path d="M2.5 10H7M13 10h4.5" />
    </svg>
  )
}

// A window with its left column marked off: the sidebar.
export function SidebarIcon() {
  return (
    <svg {...stroked}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
      <path d="M8 3.5v13" />
    </svg>
  )
}

// The sidebar's switch: the window with its menu marked off, and an arrow the way a click moves its
// edge, in to collapse it to icons or out to expand it.
export function MenuLayoutIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg {...stroked}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
      <path d="M8 3.5v13" />
      <path d={collapsed ? 'M11.5 7.5 14 10l-2.5 2.5' : 'M14 7.5 11.5 10l2.5 2.5'} />
    </svg>
  )
}

// Beside the icons, the conversation list's switch: the list's rows in the left column, and an
// arrow the way a click moves its edge.
export function ConversationListIcon({ shown }: { shown: boolean }) {
  return (
    <svg {...stroked}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
      <path d="M8 3.5v13M4.8 7.5h1M4.8 10h1M4.8 12.5h1" />
      <path className={shown ? 'nav-motion-fold-in' : 'nav-motion-fold-out'} d={shown ? 'M14 7.5 11.5 10l2.5 2.5' : 'M11.5 7.5 14 10l-2.5 2.5'} />
    </svg>
  )
}

export function TerminalIcon() {
  return (
    <svg {...stroked}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
      <path d="M6 8l2.5 2L6 12M10.5 12.5H14" />
    </svg>
  )
}

// Solar Linear Server Path.
export function PortsIcon() {
  return (
    <svg {...solarStroked}>
      <path d="M22 19H14M10 19H2M12 17V14" />
      <circle cx="12" cy="19" r="2" />
      <path d="M5 14H19C20.6569 14 22 12.6569 22 11C22 9.34315 20.6569 8 19 8H5C3.34315 8 2 9.34315 2 11C2 12.6569 3.34315 14 5 14Z" />
      <path d="M5 8H19C20.6569 8 22 6.65685 22 5C22 3.34315 20.6569 2 19 2H5C3.34315 2 2 3.34315 2 5C2 6.65685 3.34315 8 5 8Z" />
      <path d="M13 5H19M13 11H19M6 5H6.0001M6 11H6.0001" />
    </svg>
  )
}

// An open book, for reading. Its last page lies on the right one and turns over the spine while a
// read runs (see .book-page in the stylesheet); otherwise it is hidden.
export function BookIcon() {
  const right = 'M10 5.15C10 3.85 11.1 2.95 12.4 2.95h4.3a.8.8 0 0 1 .8.8v10a.8.8 0 0 1-.8.8h-4.2a2.5 2.5 0 0 0-2.5 2.5'
  return (
    <svg {...stroked}>
      <path d="M10 5.15C10 3.85 8.9 2.95 7.6 2.95H3.3a.8.8 0 0 0-.8.8v10a.8.8 0 0 0 .8.8h4.2a2.5 2.5 0 0 1 2.5 2.5" />
      <path d={right} />
      <path d="M10 5.15v11.9" />
      <path className="book-page" d={right} />
    </svg>
  )
}

export function DocumentIcon() {
  return (
    <svg {...stroked}>
      <path d="M5.5 2.5h6l3.5 3.5v11a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-14a.5.5 0 0 1 .5-.5z" />
      <path d="M11 2.5V6h3.5M7.5 10h5M7.5 13h5" />
    </svg>
  )
}

export function FileChangesIcon() {
  return (
    <svg {...stroked}>
      <rect x="4" y="2.5" width="12" height="15" rx="2" />
      <path d="M7.5 7h5M10 4.5v5M7.5 13h5" />
    </svg>
  )
}

export function GearIcon() {
  return (
    <svg {...solarStroked}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12.0005 2C12.9324 2 13.3983 2 13.7658 2.15224C14.2559 2.35523 14.6452 2.74458 14.8482 3.23463C14.9409 3.45833 14.9772 3.71848 14.9914 4.09794C15.0122 4.65566 15.2982 5.17191 15.7816 5.45096C16.2649 5.73002 16.855 5.71959 17.3484 5.4588C17.6841 5.28136 17.9276 5.18269 18.1676 5.15109C18.6935 5.08185 19.2254 5.22436 19.6462 5.54727C19.9618 5.78945 20.1948 6.19297 20.6607 7C21.1267 7.80703 21.3596 8.21055 21.4116 8.60497C21.4808 9.13087 21.3383 9.66273 21.0154 10.0835C20.868 10.2757 20.6608 10.4371 20.3392 10.6392C19.8667 10.9361 19.5626 11.4418 19.5626 11.9999C19.5626 12.558 19.8666 13.0639 20.3392 13.3608C20.6607 13.5628 20.8679 13.7243 21.0153 13.9164C21.3382 14.3372 21.4807 14.8691 21.4115 15.395C21.3595 15.7894 21.1266 16.1929 20.6606 16.9999C20.1947 17.807 19.9617 18.2105 19.6461 18.4527C19.2253 18.7756 18.6934 18.9181 18.1675 18.8488C17.9275 18.8172 17.6841 18.7186 17.3484 18.5412C16.8549 18.2804 16.2648 18.2699 15.7815 18.549C15.2982 18.8281 15.0122 19.3443 14.9914 19.902C14.9772 20.2815 14.9409 20.5417 14.8482 20.7654C14.6452 21.2554 14.2559 21.6448 13.7658 21.8478C13.3983 22 12.9324 22 12.0005 22C11.0686 22 10.6027 22 10.2351 21.8478C9.74505 21.6448 9.35571 21.2554 9.15272 20.7654C9.06006 20.5417 9.0238 20.2815 9.0096 19.9021C8.98874 19.3443 8.70273 18.8281 8.21939 18.549C7.73605 18.27 7.14596 18.2804 6.65253 18.5412C6.31681 18.7186 6.07338 18.8173 5.83333 18.8489C5.30743 18.9181 4.77557 18.7756 4.35475 18.4527C4.03913 18.2106 3.80616 17.807 3.34022 17C2.87428 16.193 2.64131 15.7894 2.58938 15.395C2.52015 14.8691 2.66266 14.3373 2.98557 13.9165C3.13297 13.7244 3.34013 13.5629 3.66167 13.3608C4.13424 13.0639 4.43832 12.5581 4.43835 12C4.43838 11.4419 4.13429 10.936 3.66167 10.639C3.34019 10.437 3.13305 10.2756 2.98566 10.0835C2.66276 9.66266 2.52025 9.1308 2.58948 8.60491C2.64141 8.21048 2.87438 7.80697 3.34032 6.99993C3.80626 6.1929 4.03923 5.78938 4.35485 5.5472C4.77567 5.22429 5.30753 5.08178 5.83342 5.15102C6.07349 5.18262 6.31693 5.2813 6.65268 5.45876C7.14608 5.71954 7.73612 5.72996 8.21943 5.45093C8.70274 5.17189 8.98875 4.65568 9.0096 4.09799C9.02379 3.7185 9.06005 3.45834 9.15272 3.23463C9.35571 2.74458 9.74505 2.35523 10.2351 2.15224C10.6027 2 11.0686 2 12.0005 2Z" />
    </svg>
  )
}

export function ArrowLeftIcon() {
  return (
    <svg {...stroked}>
      <path d="M16 10H4M9 5l-5 5 5 5" />
    </svg>
  )
}

export function ArrowRightIcon() {
  return (
    <svg {...stroked}>
      <path d="M4 10h12M11 5l5 5-5 5" />
    </svg>
  )
}

export function CameraIcon() {
  return (
    <svg {...stroked}>
      <path d="M3 7h3l1.5-2h5L14 7h3v9H3z" />
      <circle cx="10" cy="11.5" r="2.5" />
    </svg>
  )
}

// A character and a letter, for putting words into another language.
export function TranslateIcon() {
  return (
    <svg {...stroked}>
      <path d="M3 5h8M7 3v2M5 5c.7 2.4 2.3 4.3 4.6 5.4M9.2 5c-.7 2.5-2.4 4.5-5 5.6M10.5 17l3.3-8 3.2 8M11.6 14.5h4.6" />
    </svg>
  )
}

export function GlobeIcon() {
  return (
    <svg {...stroked}>
      <circle cx="10" cy="10" r="7" />
      <path d="M3 10h14M10 3c2.5 2.5 2.5 11.5 0 14M10 3c-2.5 2.5-2.5 11.5 0 14" />
    </svg>
  )
}

export function CoffeeIcon() {
  return (
    <svg {...stroked}>
      <path d="M4 7h10v4.5a5 5 0 0 1-5 5 5 5 0 0 1-5-5z" />
      <path d="M14 8.5h1a2.5 2.5 0 0 1 0 5h-1.5M6.5 3.5c-1 1 .8 1.7 0 2.5M10 3.5c-1 1 .8 1.7 0 2.5" />
    </svg>
  )
}

// Three columns of cards, the task board.
export function BoardIcon() {
  return (
    <svg {...solarStroked}>
      <path className="nav-motion-col-b" d="M12 12C11.0572 12 10.5858 12 10.2929 11.7071C10 11.4142 10 10.9428 10 10V4C10 3.05719 10 2.58579 10.2929 2.29289C10.5858 2 11.0572 2 12 2C12.9428 2 13.4142 2 13.7071 2.29289C14 2.58579 14 3.05719 14 4V10C14 10.9428 14 11.4142 13.7071 11.7071C13.4142 12 12.9428 12 12 12Z" />
      <path className="nav-motion-col-a" d="M5 16C4.05719 16 3.58579 16 3.29289 15.7071C3 15.4142 3 14.9428 3 14V4C3 3.05719 3 2.58579 3.29289 2.29289C3.58579 2 4.05719 2 5 2C5.94281 2 6.41421 2 6.70711 2.29289C7 2.58579 7 3.05719 7 4V14C7 14.9428 7 15.4142 6.70711 15.7071C6.41421 16 5.94281 16 5 16Z" />
      <path className="nav-motion-col-c" d="M19 19C18.0572 19 17.5858 19 17.2929 18.7071C17 18.4142 17 17.9428 17 17V4C17 3.05719 17 2.58579 17.2929 2.29289C17.5858 2 18.0572 2 19 2C19.9428 2 20.4142 2 20.7071 2.29289C21 2.58579 21 3.05719 21 4V17C21 17.9428 21 18.4142 20.7071 18.7071C20.4142 19 19.9428 19 19 19Z" />
    </svg>
  )
}

// A list of lines, each with a mark in front.
// Four panes of unequal height, a tall and a short side by side: the overview's dashboard.
export function DashboardIcon() {
  return (
    <svg {...stroked}>
      <rect className="nav-motion-tile" x="2.5" y="2.5" width="6" height="8" rx="1" />
      <rect className="nav-motion-tile" x="11.5" y="2.5" width="6" height="5" rx="1" />
      <rect className="nav-motion-tile" x="11.5" y="9.5" width="6" height="8" rx="1" />
      <rect className="nav-motion-tile" x="2.5" y="12.5" width="6" height="5" rx="1" />
    </svg>
  )
}

export function ListIcon() {
  return (
    <svg {...stroked}>
      <path d="M8 5.5h8.5M8 10h8.5M8 14.5h8.5" />
      <path d="M3.8 5.5h.4M3.8 10h.4M3.8 14.5h.4" />
    </svg>
  )
}

// Lines hung off a stem, deeper ones further in: a folder tree.
export function TreeIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 4.5h7M7.5 10h9M7.5 15.5h9" />
      <path d="M5 4.5v11h2.5M5 10h2.5" />
    </svg>
  )
}

export function ArrowDownIcon() {
  return (
    <svg {...stroked}>
      <path d="M10 4v12M5 11l5 5 5-5" />
    </svg>
  )
}

export function ArrowUpIcon() {
  return (
    <svg {...stroked}>
      <path d="M10 16V4M5 9l5-5 5 5" />
    </svg>
  )
}

// The return key: what sends a message.
export function EnterIcon() {
  return (
    <svg {...stroked}>
      <path d="M15.5 4.5v5a2.5 2.5 0 0 1-2.5 2.5H4.5M8 8.5 4.5 12 8 15.5" />
    </svg>
  )
}

export function SearchIcon() {
  return (
    <svg {...stroked}>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13.2 13.2L17 17" />
    </svg>
  )
}

export function ZoomInIcon() {
  return (
    <svg {...stroked}>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13.2 13.2L17 17M6.8 9h4.4M9 6.8v4.4" />
    </svg>
  )
}

export function ZoomOutIcon() {
  return (
    <svg {...stroked}>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13.2 13.2L17 17M6.8 9h4.4" />
    </svg>
  )
}

// Most of a circle, its arrow pointing the way it turns.
export function RotateRightIcon() {
  return (
    <svg {...stroked}>
      <path d="M15.5 10.5A5.5 5.5 0 1 1 12.75 5.74" />
      <path d="M11.98 2.84L12.75 5.74L9.85 6.51" />
    </svg>
  )
}

export function RotateLeftIcon() {
  return (
    <svg {...stroked}>
      <path d="M4.5 10.5A5.5 5.5 0 1 0 7.25 5.74" />
      <path d="M8.02 2.84L7.25 5.74L10.15 6.51" />
    </svg>
  )
}

export function ContrastIcon() {
  return (
    <svg {...stroked}>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 3a7 7 0 0 1 0 14z" fill="currentColor" />
    </svg>
  )
}

export function GaugeIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 14.5a6.5 6.5 0 1 1 13 0" />
      <path d="M10 14.5l3.2-4.2" />
    </svg>
  )
}

export function SparkIcon() {
  return (
    <svg {...stroked}>
      <path d="M10 3.8l1.7 4.5 4.5 1.7-4.5 1.7L10 16.2l-1.7-4.5L3.8 10l4.5-1.7z" />
    </svg>
  )
}

// A robot: the agents installed on this computer.
export function RobotIcon() {
  return (
    <svg {...stroked}>
      <rect x="4" y="7" width="12" height="9" rx="2.5" />
      <path d="M10 7V4.6M2.5 10.5v2.5M17.5 10.5v2.5M8.4 13.4h3.2" />
      <circle cx="10" cy="3.6" r="1" />
      <circle cx="7.6" cy="10.6" r="0.6" fill="currentColor" />
      <circle cx="12.4" cy="10.6" r="0.6" fill="currentColor" />
    </svg>
  )
}

// A round-headed robot: the user's saved agents (智能体), set apart from the installed agents' square one.
export function AgentsIcon() {
  return (
    <svg {...stroked}>
      <rect x="3.6" y="6.4" width="12.8" height="10" rx="5" />
      <path d="M10 6.4V4.2M2.2 11v1.6M17.8 11v1.6" />
      <circle className="nav-motion-antenna" cx="10" cy="3.4" r="1" />
      <circle className="nav-motion-eye" cx="7.7" cy="11" r="0.8" fill="currentColor" />
      <circle className="nav-motion-eye" cx="12.3" cy="11" r="0.8" fill="currentColor" />
    </svg>
  )
}

// A bolt: the skills an agent picks up.
export function BoltIcon() {
  return (
    <svg {...stroked}>
      <path d="M11.2 2.5L4.8 11h4.6l-0.8 6.5L15.2 9h-4.6z" />
    </svg>
  )
}

// An open folder: a project, or a folder to show in the file manager.
export function FolderIcon() {
  return (
    <svg {...stroked}>
      <path d="M2.8 14.4V5.6A1.6 1.6 0 0 1 4.4 4h3l1.7 1.9h5.3a1.6 1.6 0 0 1 1.6 1.6V9" />
      <path d="M2.9 15 5 10a1.6 1.6 0 0 1 1.5-1h10a.9.9 0 0 1 .8 1.3l-2 4.8a1.6 1.6 0 0 1-1.5.9H4.4A1.5 1.5 0 0 1 2.9 15z" />
    </svg>
  )
}

// The files panel: a project's tree to browse and edit.
export function FilesIcon() {
  return <FolderIcon />
}

export function InfoIcon() {
  return (
    <svg {...stroked}>
      <circle cx="10" cy="10" r="7.2" />
      <path d="M10 9.2v4.6" />
      <circle cx="10" cy="6.4" r="0.6" fill="currentColor" />
    </svg>
  )
}

// A group chat: two speech bubbles, one behind the other.
// A small team: one in front, two behind.
export function SquadIcon() {
  return (
    <svg {...stroked}>
      <g className="nav-motion-lead">
        <circle cx="10" cy="7.2" r="2.4" />
        <path d="M5.6 16.2c.4-2.6 2.2-4.1 4.4-4.1s4 1.5 4.4 4.1" />
      </g>
      <g className="nav-motion-left">
        <circle cx="4.6" cy="8.6" r="1.7" />
        <path d="M2.3 14.6c.3-1.6 1.2-2.6 2.5-2.9" />
      </g>
      <g className="nav-motion-right">
        <circle cx="15.4" cy="8.6" r="1.7" />
        <path d="M17.7 14.6c-.3-1.6-1.2-2.6-2.5-2.9" />
      </g>
    </svg>
  )
}

export function GroupChatIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.7 3.5h8.1a1.4 1.4 0 0 1 1.4 1.4v4.9a1.4 1.4 0 0 1-1.4 1.4H7.6l-2.6 2.2v-2.2H3.7a1.4 1.4 0 0 1-1.4-1.4V4.9a1.4 1.4 0 0 1 1.4-1.4z" />
      <path d="M15.4 7.2h.9a1.4 1.4 0 0 1 1.4 1.4v4.9a1.4 1.4 0 0 1-1.4 1.4H15v2.2l-2.6-2.2H9.6a1.4 1.4 0 0 1-1.4-1.3" />
    </svg>
  )
}

export function ChatIcon() {
  return (
    <svg {...solarStroked}>
      <path className="nav-motion-dot" d="M8 11H8.009" />
      <path className="nav-motion-dot" d="M11.991 11H12" />
      <path className="nav-motion-dot" d="M15.991 11H16" />
      <path d="M13.6288 20.4718C14.0492 19.7614 14.2595 19.4062 14.5972 19.2098C14.9349 19.0134 15.36 19.0061 16.2104 18.9915C17.4658 18.9698 18.2531 18.8929 18.9134 18.6194C20.1386 18.1119 21.1119 17.1386 21.6194 15.9134C22 14.9946 22 13.8297 22 11.5V10.5C22 7.22657 22 5.58985 21.2632 4.38751C20.8509 3.71473 20.2853 3.14908 19.6125 2.7368C18.4101 2 16.7734 2 13.5 2H10.5C7.22657 2 5.58985 2 4.38751 2.7368C3.71473 3.14908 3.14908 3.71473 2.7368 4.38751C2 5.58985 2 7.22657 2 10.5V11.5C2 13.8297 2 14.9946 2.3806 15.9134C2.88807 17.1386 3.86144 18.1119 5.08658 18.6194C5.74689 18.8929 6.53422 18.9698 7.78958 18.9915C8.63992 19.0061 9.06509 19.0134 9.40279 19.2098C9.74049 19.4063 9.95073 19.7614 10.3712 20.4718L10.9133 21.3877C11.3965 22.204 12.6035 22.204 13.0867 21.3877L13.6288 20.4718Z" />
    </svg>
  )
}

export function InboxIcon() {
  return (
    <svg {...stroked}>
      <path d="M3 11.5l2-6.4A1.5 1.5 0 0 1 6.4 4h7.2a1.5 1.5 0 0 1 1.4 1.1l2 6.4v3.8a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 15.3z" />
      <path className="nav-motion-tray" d="M3 11.5h3.8l1 1.8h4.4l1-1.8H17" />
    </svg>
  )
}

export function ChartIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 16.5h13" />
      <path d="M5.5 13.5v-3M9 13.5v-7M12.5 13.5V9M16 13.5V4.5" />
    </svg>
  )
}

export function RefreshIcon() {
  return (
    <svg {...stroked}>
      <path d="M16 9.5A6 6 0 0 0 5.2 6.2L4 7.5" />
      <path d="M4 4.2v3.3h3.3" />
      <path d="M4 10.5a6 6 0 0 0 10.8 3.3l1.2-1.3" />
      <path d="M16 15.8v-3.3h-3.3" />
    </svg>
  )
}

export function ChevronRightIcon() {
  return (
    <svg {...stroked}>
      <path d="M8 6l4 4-4 4" />
    </svg>
  )
}

export function SlidersIcon() {
  return (
    <svg {...stroked}>
      <path d="M6.5 3v7.5M6.5 14.5V17M13.5 3v2.5M13.5 9.5V17" />
      <circle cx="6.5" cy="12.5" r="2" />
      <circle cx="13.5" cy="7.5" r="2" />
    </svg>
  )
}

// Solar Linear Tuning 2: general settings, apart from the gear of Settings itself.
export function TuningIcon() {
  return (
    <svg {...solarStroked}>
      <circle cx="9.5" cy="17" r="3" />
      <circle cx="14.5" cy="7" r="3" />
      <path d="M15 17h7M9 7H2M2 17h2M22 7h-2" />
    </svg>
  )
}

export function FilterIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 4.5h13l-5 6v5l-3 1.5v-6.5z" />
    </svg>
  )
}

// Copying: one sheet over another.
export function CopyIcon() {
  return (
    <svg {...stroked}>
      <rect x="7" y="7" width="9.5" height="9.5" rx="2" />
      <path d="M13 7V5.2A1.7 1.7 0 0 0 11.3 3.5H5.2A1.7 1.7 0 0 0 3.5 5.2v6.1A1.7 1.7 0 0 0 5.2 13H7" />
    </svg>
  )
}

// Saving a copy: an arrow down into a tray.
export function DownloadIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 13.2v2a1.3 1.3 0 0 0 1.3 1.3h10.4a1.3 1.3 0 0 0 1.3-1.3v-2" />
      <path d="M10 3.2v8.2M6.6 8 10 11.4 13.4 8" />
    </svg>
  )
}

export function PencilIcon() {
  return (
    <svg {...stroked}>
      <path d="M13.5 3.8l2.7 2.7-8.9 8.9-3.6.9.9-3.6z" />
      <path d="M11.8 5.5l2.7 2.7" />
    </svg>
  )
}

export function HandoffIcon() {
  return (
    <svg {...stroked}>
      <path d="M11.5 4.5L16 9l-4.5 4.5" />
      <path d="M16 9H9a5 5 0 0 0-5 5v1.5" />
    </svg>
  )
}

export function StopIcon() {
  return (
    <svg {...stroked}>
      <rect x="5" y="5" width="10" height="10" rx="2" />
    </svg>
  )
}

export function PopOutIcon() {
  return (
    <svg {...stroked}>
      <rect x="3.5" y="7" width="8.5" height="8.5" rx="1.4" />
      <path d="M10.5 3.5H16.5V9.5M16.5 3.5l-6 6" />
    </svg>
  )
}

// PopOutIcon's box, open at the corner the arrow comes into: an arrowhead across its edges reads
// as clutter at this size.
export function PopInIcon() {
  return (
    <svg {...stroked}>
      <path d="M12 12.5v1.6a1.4 1.4 0 0 1-1.4 1.4H4.9a1.4 1.4 0 0 1-1.4-1.4V8.4a1.4 1.4 0 0 1 1.4-1.4H7.5" />
      <path d="M10 7.5V11h3M10 11l6.5-6.5" />
    </svg>
  )
}

export function ExternalIcon() {
  return (
    <svg {...stroked}>
      <path d="M11.5 3.5h5v5M16.5 3.5l-7 7" />
      <path d="M14.5 11.5v3.8a1.2 1.2 0 0 1-1.2 1.2H4.7a1.2 1.2 0 0 1-1.2-1.2V6.7a1.2 1.2 0 0 1 1.2-1.2h3.8" />
    </svg>
  )
}

export function ImageIcon() {
  return (
    <svg {...stroked}>
      <rect x="3" y="4" width="14" height="12" rx="1.5" />
      <circle cx="7.5" cy="8.5" r="1.3" />
      <path d="M3.5 14.5l3.8-3.8 3 3 2.2-2.2 4 4" />
    </svg>
  )
}

// A plug: an MCP server plugged into the agents.
// A puzzle piece, for what plugins add: Lucide's "puzzle" (ISC), drawn on its own 24 grid with the
// stroke scaled to match the 20-grid icons here.
export function PuzzleIcon() {
  return (
    <svg {...stroked} viewBox="0 0 24 24" strokeWidth={1.9}>
      <path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z" />
    </svg>
  )
}

// GitHub's and Jira's marks, from Simple Icons 16.35.0 (the drawings are CC0; the marks are their
// owners' trademarks), in one colour like the icons around them rather than in brand colours.
function GitHubMark() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  )
}

function JiraMark() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z" />
    </svg>
  )
}

const SOURCE_MARKS: Partial<Record<string, () => ReactElement>> = { github: GitHubMark, jira: JiraMark }

// A task source by its provider's own mark where there is one; any other (a plugin's) by the inbox.
export function SourceIcon({ provider, fallback = InboxIcon }: { provider: string; fallback?: () => ReactElement }) {
  const Mark = SOURCE_MARKS[provider] ?? fallback
  return <Mark />
}

export function PlugIcon() {
  return (
    <svg {...stroked}>
      <path d="M7.2 2.8v3.4M12.8 2.8v3.4M5 6.2h10v2.6a5 5 0 0 1-10 0zM10 13.8v3.4" />
    </svg>
  )
}

export function PersonIcon() {
  return (
    <svg {...stroked}>
      <circle cx="10" cy="6.8" r="3" />
      <path d="M4.5 16.5a5.5 5.5 0 0 1 11 0" />
    </svg>
  )
}

export function LockIcon() {
  return (
    <svg {...stroked}>
      <rect x="4.5" y="9" width="11" height="8" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </svg>
  )
}

export function CloudIcon() {
  return (
    <svg {...stroked}>
      <path d="M6 15.5h8.2a3.3 3.3 0 0 0 .4-6.6 4.8 4.8 0 0 0-9.2 1.2A2.7 2.7 0 0 0 6 15.5z" />
    </svg>
  )
}

export function TagIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 3.5h6.2l6.8 6.8-6.2 6.2-6.8-6.8z" />
      <circle cx="7.2" cy="7.2" r="1.2" />
    </svg>
  )
}

export function GitIcon() {
  return (
    <svg {...stroked}>
      <path d="M10 1.7 18.3 10 10 18.3 1.7 10Z" />
      <circle cx="8" cy="6.5" r="1.1" />
      <circle cx="8" cy="13.5" r="1.1" />
      <circle cx="12.5" cy="10" r="1.1" />
      <path d="M8 7.6v4.8M8.9 7.2l2.7 2.1" />
    </svg>
  )
}

export function WorktreeIcon() {
  return (
    <svg {...stroked}>
      <path d="M3 3.5V15a1 1 0 0 0 1 1h3.5M3 7h4.5" />
      <path d="M7.5 4h3l1.3 1.5h4.7V10h-9ZM7.5 12h3l1.3 1.5h4.7V18h-9Z" />
    </svg>
  )
}

export function BranchIcon() {
  return (
    <svg {...stroked}>
      <circle cx="6" cy="5" r="1.8" />
      <circle cx="6" cy="15" r="1.8" />
      <circle cx="14" cy="7" r="1.8" />
      <path d="M6 6.8v6.4M14 8.8c0 3.4-8 2.2-8 4.4" />
    </svg>
  )
}

// A folder with a minus, for taking a checkout away and keeping what it holds elsewhere.
export function FolderRemoveIcon() {
  return (
    <svg {...stroked}>
      <path d="M2.8 5.6A1.6 1.6 0 0 1 4.4 4h3l1.7 1.9h6.5a1.6 1.6 0 0 1 1.6 1.6v6.9a1.6 1.6 0 0 1-1.6 1.6H4.4a1.6 1.6 0 0 1-1.6-1.6zM7.5 11h5" />
    </svg>
  )
}

// A pushpin, for keeping something at the top.
export function PinIcon() {
  return (
    <svg {...stroked}>
      <path d="M11 3l6 6M12.2 4.2 8.4 7.4l-3.2.5 6.9 6.9.5-3.2 3.2-3.8M8.6 11.4 3.5 16.5" />
    </svg>
  )
}

// A box with its lid, for putting something away.
export function ArchiveIcon() {
  return (
    <svg {...stroked}>
      <rect x="3" y="4" width="14" height="3.5" rx="1" />
      <path d="M4.5 7.5v7.8a1.2 1.2 0 0 0 1.2 1.2h8.6a1.2 1.2 0 0 0 1.2-1.2V7.5M8 10.5h4" />
    </svg>
  )
}

export function CodeIcon() {
  return (
    <svg {...stroked}>
      <path d="M6.5 6 2.8 10l3.7 4M13.5 6l3.7 4-3.7 4M11.3 4.5l-2.6 11" />
    </svg>
  )
}

export function LinkIcon() {
  return (
    <svg {...stroked}>
      <path d="M8.6 11.4a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9M11.4 8.6a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9" />
    </svg>
  )
}

// Two ways, for comparing one side with the other.
// The Git actions draw as IntelliJ's do, so a page beside an IDE reads the same: two arrows passing
// for a diff, two lines joining for a merge, arrows out of and into the corner for push and update.
export function CompareIcon() {
  return (
    <svg {...stroked}>
      <path d="M18 5.6H9m3.5-3.5L9 5.6l3.5 3.5M2 14.4h9M7.5 10.9l3.5 3.5-3.5 3.5" />
    </svg>
  )
}

export function MergeIcon() {
  return (
    <svg {...stroked}>
      <path d="M7.5 5.1 10 2.6l2.5 2.5" />
      <path d="M10 3.2v4.5c0 .73-.32 1.43-.87 1.9l-2.63 2.26c-.55.47-.87 1.16-.87 1.9v3.84M10 7.7c0 .73.32 1.43.87 1.9l2.63 2.26c.55.47.87 1.16.87 1.9v3.84" />
    </svg>
  )
}

// Two commits and the branch asking to join them: the usual pull-request mark. MergeIcon, which
// stands for merging, reads as a person at the small size a list row draws it.
export function PullRequestIcon() {
  return (
    <svg {...stroked}>
      <circle cx="5.5" cy="4.8" r="1.8" />
      <circle cx="5.5" cy="15.2" r="1.8" />
      <circle cx="14.5" cy="15.2" r="1.8" />
      <path d="M5.5 6.6v6.8M14.5 13.4V8.6a2.6 2.6 0 0 0-2.6-2.6H9.6M11.2 4.4 9.6 6l1.6 1.6" />
    </svg>
  )
}

export function UpdateIcon() {
  return (
    <svg {...stroked}>
      <path d="M16 4 4.5 15.5M4.5 7v8.5H13" />
    </svg>
  )
}

// Update's arrow, dashed: what comes in is only looked at, not taken.
export function FetchIcon() {
  return (
    <svg {...stroked} strokeDasharray="2.2 2.4">
      <path d="M16 4 4.5 15.5M4.5 7v8.5H13" />
    </svg>
  )
}

export function PushIcon() {
  return (
    <svg {...stroked}>
      <path d="M4 16 15.5 4.5M7 4.5h8.5V13" />
    </svg>
  )
}

export function ContinueIcon() {
  return (
    <svg {...stroked}>
      <path d="m10.6 15.6 5.6-5.6-5.6-5.6M4.4 15.6 10 10 4.4 4.4" />
    </svg>
  )
}

export function CherryPickIcon() {
  return (
    <svg {...stroked}>
      <circle cx="5.6" cy="13.8" r="2.6" />
      <circle cx="14.4" cy="13.8" r="2.6" />
      <path d="M5.6 11.2c.4-3.6 3-7.5 8.8-9.2M14.4 11.2c-.6-3-.6-6.2 0-9.2" />
    </svg>
  )
}

export function RevertIcon() {
  return (
    <svg {...stroked}>
      <path d="M7 1.9 2.6 6.3 7 10.6" />
      <path d="M2.6 6.3h10.5a4.7 4.7 0 0 1 0 9.4H6.9" />
    </svg>
  )
}

// A branch's line taken off its base and set on another's: rebase, which IntelliJ draws no icon for.
export function RebaseIcon() {
  return (
    <svg {...stroked}>
      <circle cx="6" cy="4.8" r="1.8" />
      <circle cx="6" cy="15.2" r="1.8" />
      <circle cx="14" cy="11" r="1.8" />
      <path d="M6 6.6v6.8M6 6.6c0 2.6 3.2 4.4 6.2 4.4" />
    </svg>
  )
}

// Solar Linear Pen 2: renaming something in place.
export function PenLineIcon() {
  return (
    <svg {...solarStroked}>
      <path d="M4 22H20" />
      <path d="M13.8881 3.66293L14.6296 2.92142C15.8581 1.69286 17.85 1.69286 19.0786 2.92142C20.3071 4.14999 20.3071 6.14188 19.0786 7.37044L18.3371 8.11195M13.8881 3.66293C13.8881 3.66293 13.9807 5.23862 15.3711 6.62894C16.7614 8.01926 18.3371 8.11195 18.3371 8.11195M13.8881 3.66293L7.07106 10.4799C6.60933 10.9416 6.37846 11.1725 6.17992 11.4271C5.94571 11.7273 5.74491 12.0522 5.58107 12.396C5.44219 12.6874 5.33894 12.9972 5.13245 13.6167L4.25745 16.2417M4.25745 16.2417L4.04356 16.8833C3.94194 17.1882 4.02128 17.5243 4.2485 17.7515C4.47573 17.9787 4.81182 18.0581 5.11667 17.9564L5.75834 17.7426L8.38334 16.8675C9.00282 16.6611 9.31256 16.5578 9.60398 16.4189C9.94775 16.2551 10.2727 16.0543 10.5729 15.8201C10.8275 15.6215 11.0584 15.3907 11.5201 14.9289L18.3371 8.11195M5.75834 17.7426L4.25745 16.2417" />
    </svg>
  )
}

// Solar Linear Settings Minimalistic: one thing's own settings, apart from the gear of Settings itself.
export function NutIcon() {
  return (
    <svg {...solarStroked}>
      <path d="M3 11.5937V12.4063C3 14.8092 3 16.0106 3.55692 17C4.11384 17.9894 5.1282 18.5901 7.15692 19.7915L7.84308 20.1979C9.8718 21.3993 10.8862 22 12 22C13.1138 22 14.1282 21.3993 16.1569 20.1979L16.8431 19.7915C18.8718 18.5901 19.8862 17.9894 20.4431 17C21 16.0106 21 14.8092 21 12.4063V11.5937C21 9.19084 21 7.98943 20.4431 7C19.8862 6.01057 18.8718 5.40987 16.8431 4.20846L16.1569 3.80211C14.1282 2.6007 13.1138 2 12 2C10.8862 2 9.8718 2.6007 7.84308 3.80211L7.15692 4.20846C5.1282 5.40987 4.11384 6.01057 3.55692 7C3 7.98943 3 9.19084 3 11.5937Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

// Solar Linear Close Circle: taking something off a list, which deletes nothing.
export function CloseCircleIcon() {
  return (
    <svg {...solarStroked}>
      <circle cx="12" cy="12" r="10" />
      <path d="M14.5 9.50002L12 12M12 12L9.5 14.5M12 12L9.49998 9.5M12 12L14.5 14.5" />
    </svg>
  )
}

export function TrashIcon() {
  return (
    <svg {...stroked}>
      <path d="M4 6h12M8 6V4.3h4V6M5.6 6l.7 9.7a.9.9 0 0 0 .9.8h5.6a.9.9 0 0 0 .9-.8L14.4 6M8.6 9v4.6M11.4 9v4.6" />
    </svg>
  )
}

export function ForkIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 10H8m0 0 7.5-6.5m-4 0h4v4M8 10l7.5 6.5m-4 0h4v-4" />
    </svg>
  )
}

export function BookmarkIcon() {
  return (
    <svg {...stroked}>
      <path d="M6 3.5h8a1 1 0 0 1 1 1v12l-5-3.2-5 3.2v-12a1 1 0 0 1 1-1z" />
    </svg>
  )
}

export function PulseIcon() {
  return (
    <svg {...stroked}>
      <path d="M2.5 10h3.2l2-5 3.6 10 2.2-5h4" />
    </svg>
  )
}

// A bug: the debugging settings.
export function BugIcon() {
  return (
    <svg {...stroked}>
      <rect x="6" y="6.5" width="8" height="10" rx="4" />
      <path d="M7.5 6.8a2.5 2.5 0 0 1 5 0M10 9.5v7M6 10.5H3M14 10.5h3M6.2 14H3.5M13.8 14h2.7M6.5 7.5 4.5 5.5M13.5 7.5l2-2" />
    </svg>
  )
}

export function MegaphoneIcon() {
  return (
    <svg {...stroked}>
      <path d="M3.5 7.8h2.8l7.2-3.6v11.6l-7.2-3.6H3.5a1 1 0 0 1-1-1V8.8a1 1 0 0 1 1-1z" />
      <path d="M6.3 12.2l1 3.8h1.9l-.8-3" />
      <path d="M16 8a3 3 0 0 1 0 4" />
    </svg>
  )
}

export function BellIcon() {
  return (
    <svg {...stroked}>
      <path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 1.5h-13z" />
      <path d="M8.3 16.5a1.8 1.8 0 0 0 3.4 0" />
    </svg>
  )
}

export function ClockIcon() {
  return (
    <svg {...stroked}>
      <circle cx="10" cy="10" r="6.5" />
      <path className="nav-motion-hand" d="M10 6.5V10l2.5 1.5" />
    </svg>
  )
}

// A quotation mark: for quoting a passage into the next message.
export function QuoteIcon() {
  return (
    <svg {...stroked}>
      <path d="M4 14.5c2.6-.6 3.6-2.4 3.6-5V6H4v4h3.6M12 14.5c2.6-.6 3.6-2.4 3.6-5V6H12v4h3.6" />
    </svg>
  )
}

// A speech bubble with a plus: for adding a comment.
export function CommentAddIcon() {
  return (
    <svg {...stroked}>
      <path d="M10 16.5a6.5 6.5 0 1 0-5.6-3.2L3.5 16.5l3.3-.9A6.5 6.5 0 0 0 10 16.5z" />
      <path d="M10 7.2v5.6M7.2 10h5.6" />
    </svg>
  )
}

// The page sizes the browser can hold a tab at, each drawn as the device it stands for.
// Following the panel: corners only, the page taking whatever room there is.
export function FitPanelIcon() {
  return (
    <svg {...stroked}>
      <path d="M3 7V4.5A1.5 1.5 0 0 1 4.5 3H7M13 3h2.5A1.5 1.5 0 0 1 17 4.5V7M17 13v2.5a1.5 1.5 0 0 1-1.5 1.5H13M7 17H4.5A1.5 1.5 0 0 1 3 15.5V13" />
    </svg>
  )
}

export function PhoneIcon() {
  return (
    <svg {...stroked}>
      <rect x="6" y="2.5" width="8" height="15" rx="2" />
      <path d="M9.2 14.5h1.6" />
    </svg>
  )
}

export function TabletIcon() {
  return (
    <svg {...stroked}>
      <rect x="3.5" y="2.5" width="13" height="15" rx="2" />
      <path d="M9 14.5h2" />
    </svg>
  )
}

export function LaptopIcon() {
  return (
    <svg {...stroked}>
      <rect x="4" y="4" width="12" height="8.5" rx="1.2" />
      <path d="M2 15.5h16" />
    </svg>
  )
}

export function MonitorIcon() {
  return (
    <svg {...stroked}>
      <rect x="2" y="3.5" width="16" height="10" rx="1.5" />
      <path d="M10 13.5v3M7 16.5h6" />
    </svg>
  )
}

// A size of no preset, as an agent may set: the outline dashed.
export function CustomSizeIcon() {
  return (
    <svg {...stroked}>
      <rect x="3" y="4" width="14" height="12" rx="1.5" strokeDasharray="2.4 2.2" />
    </svg>
  )
}

export function ProxyIcon() {
  return (
    <svg {...stroked}>
      <circle cx="4.5" cy="10" r="2" />
      <circle cx="15.5" cy="5.5" r="2" />
      <circle cx="15.5" cy="14.5" r="2" />
      <path d="M6.4 9.2 13.6 6.3M6.4 10.8 13.6 13.7" />
    </svg>
  )
}

// Staggered streaming bullet-screen bars for danmaku controls and settings.
export function DanmakuIcon() {
  return (
    <svg {...stroked}>
      <rect x="2.5" y="4" width="15" height="12" rx="2" />
      <path d="M5.5 7.5h6M9.5 10h5M5.5 12.5h4.5" />
    </svg>
  )
}

// Linear microphone on the 20px toolbar grid, sized to sit beside Schedule and Send.
export function MicIcon() {
  return (
    <svg {...stroked}>
      <rect x="7.5" y="2.6" width="5" height="8.6" rx="2.5" />
      <path d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0" />
      <path d="M10 15v2.4M7.2 17.4h5.6" />
    </svg>
  )
}

// Shield with a check mark on the 20px grid for unified coding rules.
export function RulesIcon() {
  return (
    <svg {...stroked}>
      <path d="M10 2.7 4.2 5v4.6c0 3.7 2.4 6.5 5.8 7.7 3.4-1.2 5.8-4 5.8-7.7V5L10 2.7Z" />
      <path d="m7.5 10.1 1.7 1.7 3.5-3.6" />
    </svg>
  )
}

export function IssueIcon() {
  return (
    <svg {...stroked}>
      <circle cx="10" cy="10" r="7.2" />
      <circle cx="10" cy="10" r="1.2" fill="currentColor" />
    </svg>
  )
}

export function ShieldCheckIcon() {
  return (
    <svg {...solarStroked}>
      <path d="M21 11.9914c0-.568 0-1.0918 0-1.5747 0-3.19763 0-4.79642-.3775-5.33429-.3775-.53787-1.8808-1.05245-4.8874-2.08162l-.5728-.19607C13.595 2.26824 12.8114 2 12 2s-1.595.26824-3.16228.80472l-.57281.19607C5.25832 4.02996 3.75503 4.54454 3.37752 5.08241 3 5.62028 3 7.21907 3 10.4167v1.5747c0 5.638 4.23896 8.3741 6.89856 9.5359C10.62 21.8424 10.9807 22 12 22s1.38-.1576 2.1014-.4727C16.761 20.3655 21 17.6294 21 11.9914Z" />
      <path d="m9.5 12.4 1.4286 1.6L14.5 10" />
    </svg>
  )
}

// Solar Linear Bolt: a speed tier.
export function SpeedIcon() {
  return (
    <svg {...solarStroked}>
      <path d="M8.73167 5.77133L5.66953 9.91436C4.3848 11.6526 3.74244 12.5217 4.09639 13.205C4.10225 13.2164 4.10829 13.2276 4.1145 13.2387C4.48945 13.9117 5.59888 13.9117 7.81775 13.9117C9.05079 13.9117 9.6673 13.9117 10.054 14.2754L10.074 14.2946C10.4526 14.6662 10.4526 15.2585 10.4526 16.4433L10.4525 16.7528C10.4525 20.0375 10.4525 21.6798 11.3758 21.9628C12.2992 22.2458 13.2889 20.9067 15.2683 18.2287L18.3304 14.0857C19.6152 12.3475 20.2576 11.4784 19.9036 10.795C19.8977 10.7837 19.8917 10.7724 19.8855 10.7613C19.5106 10.0884 18.4011 10.0884 16.1822 10.0884C14.9492 10.0884 14.3327 10.0884 13.946 9.72466L13.926 9.70541C13.5474 9.33386 13.5474 8.74151 13.5474 7.55682V7.24712C13.5474 3.96249 13.5474 2.32018 12.6241 2.03721C11.7007 1.75425 10.711 3.09327 8.73167 5.77133Z" />
    </svg>
  )
}

// Solar Linear Brain: a model.
export function BrainIcon() {
  return (
    <svg {...solarStroked}>
      <path d="M11.7509 18.741C11.7509 19.1375 11.5995 22.0306 7.99889 21.9998C3.49813 21.9614 0.122706 16.1828 2.5739 12.1378C1.82374 10.7123 1.1512 7.46073 4.46233 5.85814C4.42387 3.65296 6.71718 2.04115 8.74963 2.00088C10.1826 1.97248 11.7509 3.2091 11.7509 4.60204V18.741Z" />
      <path d="M11.7511 18.741C11.7511 19.1375 11.9025 22.0306 15.5031 21.9998C20.0038 21.9614 23.3792 16.1828 20.928 12.1378C21.6782 10.7123 22.3507 7.46073 19.0396 5.85814C19.0781 3.65296 16.7848 2.04115 14.7523 2.00088C13.3194 1.97248 11.7511 3.2091 11.7511 4.60204V18.741Z" />
      <path d="M9.34699 10.1999C7.98371 10.7054 6.53659 10.0275 6.11475 8.68582M8.45587 17.2585C7.0926 17.764 5.64547 17.0861 5.22363 15.7444M14.1554 10.1999C15.5186 10.7054 16.9658 10.0275 17.3876 8.68582M15.0465 17.2585C16.4097 17.764 17.8569 17.0861 18.2787 15.7444" />
    </svg>
  )
}
