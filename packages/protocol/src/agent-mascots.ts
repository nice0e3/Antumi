import type { AgentProfileAvatar } from './agent-profile'

// Antumi's own agent faces: frameless soft-clay characters on a transparent ground, each a 64×64
// SVG whose palette colour is shaded by a radial gradient lit from the top left. Ids are stored in
// profiles (AgentProfileFields.avatar): never rename one, only append.
const INK = '#2b2433'
const CREAM = '#fff4e6'
const PINK = '#ff9fb8'
const BEAK = '#ffa23a'

export const PALETTE = [
  { id: 'coral', base: '#ff7f73' },
  { id: 'tangerine', base: '#ffa148' },
  { id: 'honey', base: '#ffc93c' },
  { id: 'mint', base: '#4fcf9c' },
  { id: 'aqua', base: '#3fbde3' },
  { id: 'sky', base: '#6a95ff' },
  { id: 'lilac', base: '#ac85ff' },
  { id: 'rose', base: '#ff7fb2' }
] as const

type Shades = { light: string; base: string; dark: string }
type Mascot = { id: string; name: string; draw: (c: Shades) => string }
type Colour = { id: string; base: string }

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
const mix = (hex: string, to: string, t: number) => {
  const target = channels(to)
  return '#' + channels(hex).map((v, i) => Math.round(v + ((target[i] ?? v) - v) * t).toString(16).padStart(2, '0')).join('')
}
const shades = (base: string): Shades => ({ light: mix(base, '#ffffff', 0.45), base, dark: mix(base, '#000000', 0.22) })

const F = 'url(#b)'
const eye = (x: number, y: number, rx = 3.6, ry = 4.6) =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${INK}"/><circle cx="${x - rx * 0.32}" cy="${y - ry * 0.4}" r="${rx * 0.42}" fill="#fff"/><circle cx="${x + rx * 0.35}" cy="${y + ry * 0.35}" r="${rx * 0.18}" fill="#fff" opacity=".8"/>`
const eyes = (x1: number, x2: number, y: number, rx?: number, ry?: number) => eye(x1, y, rx, ry) + eye(x2, y, rx, ry)
const blush = (x1: number, x2: number, y: number) => `<ellipse cx="${x1}" cy="${y}" rx="3.6" ry="2.2" fill="#ff5c86" opacity=".32"/><ellipse cx="${x2}" cy="${y}" rx="3.6" ry="2.2" fill="#ff5c86" opacity=".32"/>`
const smile = (x: number, y: number, w = 3.2, c = INK) => `<path d="M${x - w} ${y}Q${x} ${y + w} ${x + w} ${y}" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`
const cat = (x: number, y: number) => `<path d="M${x - 4} ${y}q2 2.4 4 0q2 2.4 4 0" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
const hl = (cx: number, cy: number, rx: number, ry: number) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="url(#h)"/>`

// Office workers: flat-vector busts on a round backdrop, drawn on a 200×200 sheet and scaled into
// the 64×64 face. The palette colour tints only the backdrop; the rest is the role's own.
// Written without destructuring or lookup tables so the HarmonyOS copy compiles as ArkTS.
const BLACK = '#1c1820'
const DARKBROWN = '#33241f'
const GREY = '#8d8f9a'

interface Person {
  id: string
  name: string
  skin: string // ivory | peach | fair | tan
  face: string // round | oval | square | heart | chubby
  eye: string // dot | soft | happy
  mouth: string // smile | grin | calm
  hair: string
  hairColour: string
  outfit: string // hoodie | shirt | blazer | sweater | vest | hivis
  a: string // the outfit's colour
  b: string // a hood's shade, a tie, the shirt under a blazer, a vest
  extra: string // drawn over the face, ';'-separated, each a name or name:colour
}

function personSkin(key: string): string[] {
  switch (key) {
    case 'ivory': return ['#f9dcc6', '#ebbc9f']
    case 'peach': return ['#f5d0b0', '#e2ac88']
    case 'tan': return ['#dca87c', '#c4875c']
    default: return ['#f1c4a0', '#dba17b']
  }
}

// Every jaw shares one top arc, so every hairstyle fits every face.
function personHead(face: string): string {
  const top = 'M62 90C62 66 80 48 100 48C120 48 138 66 138 90'
  switch (face) {
    case 'oval': return `${top}C138 118 120 138 100 138C80 138 62 118 62 90Z`
    case 'square': return `${top}L138 108C138 123 127 131 112 131L88 131C73 131 62 123 62 108Z`
    case 'heart': return `${top}C138 106 122 124 100 136C78 124 62 106 62 90Z`
    case 'chubby': return 'M60 90C60 66 80 48 100 48C120 48 140 66 140 90C144 114 124 131 100 131C76 131 56 114 60 90Z'
    default: return `${top}C138 112 122 130 100 130C78 130 62 112 62 90Z`
  }
}

const personBob = (c: string) => `<path d="M55 96C48 54 76 36 100 36C126 36 152 54 145 96C146 118 142 128 134 132L66 132C58 128 54 118 55 96Z" fill="${c}"/>`
const personBangs = (c: string) => `<path d="M59 96C52 52 78 38 100 38C122 38 148 52 141 96L139 76C122 70 78 70 61 76Z" fill="${c}"/>`

function personHairBack(style: string, c: string): string {
  switch (style) {
    case 'long': return `<path d="M56 92C50 52 76 34 100 34C126 34 150 52 144 92L150 150L50 150Z" fill="${c}"/>`
    case 'bob': return personBob(c)
    case 'bangsBob': return personBob(c)
    case 'bangsLong': return `<path d="M54 94C48 52 76 34 100 34C126 34 152 52 146 94L152 152L48 152Z" fill="${c}"/>`
    case 'bun': return `<circle cx="100" cy="34" r="15" fill="${c}"/>`
    case 'pony': return `<path d="M138 70C160 64 168 92 160 118C156 100 150 92 142 90Z" fill="${c}"/>`
    default: return ''
  }
}

function personHairFront(style: string, c: string): string {
  switch (style) {
    case 'side': return `<path d="M61 90C56 54 78 38 102 38C126 38 145 54 139 90C136 76 130 68 120 64C104 76 80 70 61 90Z" fill="${c}"/>`
    case 'buzz': return `<path d="M62 82C58 54 80 42 100 42C122 42 142 54 138 82C134 68 120 60 100 58C80 60 66 68 62 82Z" fill="${c}"/>`
    case 'part': return `<path d="M60 94C52 54 78 38 100 38C122 38 148 54 140 94C134 76 124 66 100 50C76 66 66 76 60 94Z" fill="${c}"/>`
    case 'slick': return `<path d="M61 86C58 54 80 40 102 40C126 40 143 54 139 86C132 68 118 60 98 60C82 62 68 72 61 86Z" fill="${c}"/>`
    case 'long': return `<path d="M61 90C60 58 78 44 100 44C122 44 140 58 139 90C130 74 118 64 100 62C82 64 70 74 61 90Z" fill="${c}"/>`
    case 'bob': return `<path d="M60 92C58 60 78 46 100 46C122 46 142 60 140 92C132 78 122 70 100 68C80 70 68 78 60 92Z" fill="${c}"/>`
    case 'bangsBob': return personBangs(c)
    case 'bangsLong': return personBangs(c)
    case 'bun': return `<path d="M61 90C56 56 78 42 100 42C124 42 144 56 139 90C132 74 120 64 100 62C80 64 68 74 61 90Z" fill="${c}"/>`
    case 'pony': return `<path d="M61 90C56 54 78 40 100 40C124 40 144 54 139 90C132 74 120 66 106 64C94 72 76 74 61 90Z" fill="${c}"/>`
    default: return `<path d="M61 88C57 54 78 40 100 40C124 40 144 54 139 88C133 74 124 66 108 64C96 72 76 74 61 88Z" fill="${c}"/>`
  }
}

function personFace(p: Person): string {
  let eyes = `<circle cx="85" cy="93" r="4.2" fill="${INK}"/><circle cx="115" cy="93" r="4.2" fill="${INK}"/><circle cx="86.4" cy="91.6" r="1.4" fill="#fff"/><circle cx="116.4" cy="91.6" r="1.4" fill="#fff"/>`
  if (p.eye === 'soft') eyes = `<ellipse cx="85" cy="94" rx="4.6" ry="3.5" fill="${INK}"/><ellipse cx="115" cy="94" rx="4.6" ry="3.5" fill="${INK}"/><circle cx="86.6" cy="92.8" r="1.2" fill="#fff"/><circle cx="116.6" cy="92.8" r="1.2" fill="#fff"/>`
  if (p.eye === 'happy') eyes = `<path d="M79 96Q85 88 91 96M109 96Q115 88 121 96" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linecap="round"/>`
  let mouth = `<path d="M90 108Q100 119 110 108" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linecap="round"/>`
  if (p.mouth === 'grin') mouth = `<path d="M88 108Q100 125 112 108Z" fill="${INK}"/><path d="M92 113Q100 119 108 113" fill="#ff8a9b"/>`
  if (p.mouth === 'calm') mouth = `<path d="M92 111Q100 116 108 111" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>`
  return eyes +
    `<path d="M77 82Q85 78 93 82M107 82Q115 78 123 82" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round" opacity=".7"/>` +
    `<ellipse cx="76" cy="105" rx="6" ry="3.6" fill="#ff7a8f" opacity=".3"/><ellipse cx="124" cy="105" rx="6" ry="3.6" fill="#ff7a8f" opacity=".3"/>` + mouth
}

const PERSON_BODY = 'M24 200C24 166 54 150 100 150C146 150 176 166 176 200Z'

function personOutfitUnder(p: Person): string {
  return p.outfit === 'hoodie' ? `<path d="M56 150C56 126 76 114 100 114C124 114 144 126 144 150Z" fill="${p.b}"/>` : ''
}

function personOutfitOver(p: Person): string {
  switch (p.outfit) {
    case 'hoodie': return `<path d="M80 150C84 164 116 164 120 150L114 140C108 150 92 150 86 140Z" fill="${p.b}"/><path d="M93 152V176M107 152V176" stroke="#fff" stroke-opacity=".85" stroke-width="3" stroke-linecap="round"/>`
    case 'shirt': return `<path d="M86 146L100 166L114 146L106 140H94Z" fill="#fff"/><path d="M80 148L100 172L86 142Z" fill="#e7ebf2"/><path d="M120 148L100 172L114 142Z" fill="#e7ebf2"/><path d="M95 160H105L108 190L100 198L92 190Z" fill="${p.b}"/><path d="M94 158H106L103 166H97Z" fill="${p.b}"/>`
    case 'blazer': return `<path d="M84 146L100 182L116 146L108 142H92Z" fill="${p.b}"/><path d="M78 148L98 196L72 200L40 200C44 176 60 160 78 148Z" fill="#000" fill-opacity=".14"/><path d="M122 148L102 196L128 200L160 200C156 176 140 160 122 148Z" fill="#000" fill-opacity=".14"/>`
    case 'sweater': return `<path d="M82 146C84 160 116 160 118 146L114 138H86Z" fill="${p.b}"/><path d="M30 186C60 176 140 176 170 186" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="4"/>`
    case 'vest': return `<path d="M64 158C72 152 84 150 90 150L100 190L110 150C116 150 128 152 136 158L146 200H54Z" fill="${p.b}"/><path d="M86 146L100 168L114 146L106 140H94Z" fill="#fff"/>`
    default: return `<path d="M86 146L100 164L114 146L106 140H94Z" fill="#fff" fill-opacity=".9"/><path d="M60 170H140M52 186H148" stroke="#e8edf5" stroke-width="7"/>`
  }
}

// A token is a name, or name:colour.
function personExtra(token: string): string {
  const at = token.indexOf(':')
  const name = at < 0 ? token : token.slice(0, at)
  const c = at < 0 ? '' : token.slice(at + 1)
  switch (name) {
    case 'specsR': return `<g fill="rgba(255,255,255,.18)" stroke="${INK}" stroke-width="3"><circle cx="85" cy="93" r="12"/><circle cx="115" cy="93" r="12"/></g><path d="M97 93H103M73 91L63 88M127 91L137 88" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>`
    case 'specsS': return `<g fill="rgba(255,255,255,.18)" stroke="${INK}" stroke-width="3"><rect x="72" y="83" width="26" height="20" rx="6"/><rect x="102" y="83" width="26" height="20" rx="6"/></g><path d="M98 92H102M72 89L63 87M128 89L137 87" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>`
    case 'phones': return `<path d="M59 94C54 40 146 40 141 94" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round"/><rect x="51" y="86" width="14" height="26" rx="7" fill="${c}"/><rect x="135" y="86" width="14" height="26" rx="7" fill="${c}"/>`
    case 'headset': return `<path d="M59 94C54 40 146 40 141 94" fill="none" stroke="${c}" stroke-width="6" stroke-linecap="round"/><rect x="51" y="86" width="14" height="24" rx="7" fill="${c}"/><rect x="135" y="86" width="14" height="24" rx="7" fill="${c}"/><path d="M141 106C142 124 128 126 112 118" fill="none" stroke="${c}" stroke-width="4" stroke-linecap="round"/><circle cx="110" cy="117" r="4.5" fill="${c}"/>`
    case 'hardHat': return `<path d="M56 74C56 38 144 38 144 74Z" fill="#ffc83c"/><rect x="48" y="70" width="104" height="11" rx="5.5" fill="#f2ad12"/><rect x="92" y="38" width="16" height="32" fill="#f2ad12"/><path d="M70 56C76 50 84 46 94 44" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="3" stroke-linecap="round"/>`
    case 'beret': return `<ellipse cx="104" cy="52" rx="42" ry="17" transform="rotate(-8 104 52)" fill="${c}"/><circle cx="100" cy="34" r="4.5" fill="${c}"/>`
    case 'cap': return `<path d="M60 72C58 36 142 36 140 72Z" fill="${c}"/><path d="M56 72C80 62 120 62 144 72C130 82 70 82 56 72Z" fill="${c}"/><path d="M56 72C80 62 120 62 144 72" fill="none" stroke="#000" stroke-opacity=".15" stroke-width="3"/><circle cx="100" cy="42" r="3.6" fill="#000" fill-opacity=".2"/>`
    case 'scarf': return `<path d="M64 146C84 160 116 160 136 146L140 160C116 178 84 178 60 160Z" fill="${c}"/><path d="M118 158L128 196L110 192Z" fill="${c}"/>`
    case 'bow': return `<path d="M100 150L84 142V158ZM100 150L116 142V158Z" fill="${c}"/><circle cx="100" cy="150" r="4" fill="${c}"/>`
    case 'pen': return `<rect x="136" y="148" width="5" height="22" rx="2" transform="rotate(20 136 148)" fill="#4a7cff"/>`
    case 'lanyard': return `<path d="M90 148L100 190M110 148L100 190" stroke="${c}" stroke-width="4" stroke-linecap="round"/><rect x="88" y="186" width="24" height="16" rx="3" fill="#fff"/><rect x="92" y="190" width="9" height="3" rx="1.5" fill="${c}"/>`
    case 'temples': return `<path d="M62 84C62 92 62 96 64 100M138 84C138 92 138 96 136 100" stroke="${c}" stroke-width="4" stroke-linecap="round"/>`
    default: return ''
  }
}

function drawPerson(p: Person, c: Shades): string {
  const skin = personSkin(p.skin)
  const ear = p.face === 'chubby' ? 60 : 62
  const extra = p.extra === '' ? '' : p.extra.split(';').map(personExtra).join('')
  return `<g transform="translate(2 2) scale(.3)"><clipPath id="pc"><circle cx="100" cy="100" r="100"/></clipPath><g clip-path="url(#pc)">` +
    `<rect width="200" height="200" fill="${mix(c.base, '#ffffff', 0.8)}"/><circle cx="100" cy="210" r="96" fill="#fff" fill-opacity=".35"/>` +
    personHairBack(p.hair, p.hairColour) + personOutfitUnder(p) + `<path d="${PERSON_BODY}" fill="${p.a}"/>` +
    `<path d="M86 112H114V150C114 156 108 160 100 160C92 160 86 156 86 150Z" fill="${skin[0]}"/><path d="M86 128C94 136 106 136 114 128V138C106 146 94 146 86 138Z" fill="${skin[1]}"/>` +
    personOutfitOver(p) +
    `<circle cx="${ear}" cy="96" r="7.5" fill="${skin[0]}"/><circle cx="${200 - ear}" cy="96" r="7.5" fill="${skin[0]}"/>` +
    `<path d="${personHead(p.face)}" fill="${skin[0]}"/>` + personFace(p) + personHairFront(p.hair, p.hairColour) + extra +
    `</g></g>`
}

// Ids are stored in profiles: never rename one, only append.
const PERSONS: Person[] = [
  { id: 'engineer', name: '程序员', skin: 'ivory', face: 'oval', eye: 'soft', mouth: 'smile', hair: 'short', hairColour: BLACK, outfit: 'hoodie', a: '#6a7cff', b: '#4f60d8', extra: `phones:${BLACK};specsS` },
  { id: 'frontend', name: '前端工程师', skin: 'peach', face: 'heart', eye: 'dot', mouth: 'smile', hair: 'part', hairColour: BLACK, outfit: 'hoodie', a: '#3bb273', b: '#2a9560', extra: 'specsR' },
  { id: 'backend', name: '后端工程师', skin: 'fair', face: 'chubby', eye: 'soft', mouth: 'smile', hair: 'buzz', hairColour: BLACK, outfit: 'sweater', a: '#5f6b86', b: '#47516a', extra: 'specsS' },
  { id: 'algo', name: '算法工程师', skin: 'peach', face: 'oval', eye: 'soft', mouth: 'calm', hair: 'long', hairColour: BLACK, outfit: 'hoodie', a: '#a47cf0', b: '#855ed8', extra: 'specsR' },
  { id: 'devops', name: '运维', skin: 'tan', face: 'oval', eye: 'soft', mouth: 'calm', hair: 'short', hairColour: BLACK, outfit: 'hoodie', a: '#3a4a63', b: '#2a364a', extra: 'headset:#4fd1b8' },
  { id: 'qa', name: '测试', skin: 'ivory', face: 'round', eye: 'dot', mouth: 'smile', hair: 'bangsLong', hairColour: DARKBROWN, outfit: 'sweater', a: '#ff7a59', b: '#e25b3b', extra: 'specsS' },
  { id: 'pm', name: '产品经理', skin: 'peach', face: 'square', eye: 'dot', mouth: 'smile', hair: 'side', hairColour: BLACK, outfit: 'shirt', a: '#5db8a0', b: '#2f6f63', extra: 'specsR;lanyard:#2f6f63' },
  { id: 'pjm', name: '项目经理', skin: 'fair', face: 'square', eye: 'soft', mouth: 'calm', hair: 'side', hairColour: BLACK, outfit: 'vest', a: '#ffffff', b: '#4a6fa5', extra: 'lanyard:#4a6fa5' },
  { id: 'designer', name: '设计师', skin: 'ivory', face: 'heart', eye: 'happy', mouth: 'grin', hair: 'bob', hairColour: DARKBROWN, outfit: 'sweater', a: '#ff8aa8', b: '#f0698c', extra: 'beret:#7a5af0;scarf:#ffd24a' },
  { id: 'writer', name: '文案', skin: 'peach', face: 'round', eye: 'soft', mouth: 'smile', hair: 'bun', hairColour: BLACK, outfit: 'sweater', a: '#ffc93c', b: '#e8ac12', extra: 'pen' },
  { id: 'marketing', name: '市场', skin: 'ivory', face: 'heart', eye: 'happy', mouth: 'grin', hair: 'pony', hairColour: BLACK, outfit: 'blazer', a: '#34b3a8', b: '#ffffff', extra: '' },
  { id: 'ops', name: '运营', skin: 'fair', face: 'chubby', eye: 'happy', mouth: 'grin', hair: 'short', hairColour: BLACK, outfit: 'hoodie', a: '#2fb4e6', b: '#1f94c2', extra: 'cap:#ff7a6b' },
  { id: 'sales', name: '销售', skin: 'fair', face: 'chubby', eye: 'happy', mouth: 'grin', hair: 'part', hairColour: DARKBROWN, outfit: 'shirt', a: '#3bb273', b: '#ffd24a', extra: '' },
  { id: 'success', name: '客户成功', skin: 'ivory', face: 'oval', eye: 'happy', mouth: 'grin', hair: 'part', hairColour: BLACK, outfit: 'blazer', a: '#ff9f43', b: '#ffffff', extra: 'headset:#3b3550' },
  { id: 'support', name: '客服', skin: 'ivory', face: 'round', eye: 'happy', mouth: 'grin', hair: 'long', hairColour: BLACK, outfit: 'blazer', a: '#f2a24a', b: '#ffffff', extra: 'headset:#3b3550' },
  { id: 'hr', name: '人力资源', skin: 'fair', face: 'heart', eye: 'dot', mouth: 'grin', hair: 'long', hairColour: DARKBROWN, outfit: 'blazer', a: '#e8707a', b: '#ffffff', extra: 'lanyard:#e8707a' },
  { id: 'finance', name: '财务', skin: 'peach', face: 'oval', eye: 'soft', mouth: 'calm', hair: 'bob', hairColour: BLACK, outfit: 'vest', a: '#ffffff', b: '#3d7a58', extra: 'specsS;bow:#3d7a58' },
  { id: 'legal', name: '法务', skin: 'ivory', face: 'heart', eye: 'soft', mouth: 'calm', hair: 'bun', hairColour: BLACK, outfit: 'blazer', a: '#4a4670', b: '#f4f1ff', extra: 'specsR' },
  { id: 'assistant', name: '行政助理', skin: 'peach', face: 'round', eye: 'dot', mouth: 'smile', hair: 'bangsBob', hairColour: BLACK, outfit: 'sweater', a: '#b18cf0', b: '#8f68d8', extra: 'lanyard:#8f68d8' },
  { id: 'data', name: '数据分析', skin: 'ivory', face: 'oval', eye: 'soft', mouth: 'smile', hair: 'long', hairColour: BLACK, outfit: 'vest', a: '#e9f0ff', b: '#4a7cff', extra: 'specsR;pen' },
  { id: 'hardware', name: '硬件工程师', skin: 'tan', face: 'square', eye: 'dot', mouth: 'grin', hair: 'buzz', hairColour: BLACK, outfit: 'hivis', a: '#ff8a3d', b: '#ffffff', extra: 'hardHat' },
  { id: 'boss', name: '老板', skin: 'peach', face: 'square', eye: 'soft', mouth: 'smile', hair: 'slick', hairColour: BLACK, outfit: 'shirt', a: '#2e3550', b: '#c8402f', extra: '' },
  { id: 'architect', name: '架构师', skin: 'fair', face: 'square', eye: 'soft', mouth: 'calm', hair: 'slick', hairColour: GREY, outfit: 'vest', a: '#d9dde8', b: '#3a4259', extra: `specsR;temples:${GREY}` },
  { id: 'intern', name: '实习生', skin: 'ivory', face: 'chubby', eye: 'happy', mouth: 'grin', hair: 'pony', hairColour: BLACK, outfit: 'shirt', a: '#ffffff', b: '#ff7a6b', extra: '' }
]

const PEOPLE: Mascot[] = PERSONS.map((p: Person): Mascot => ({ id: p.id, name: p.name, draw: (c: Shades): string => drawPerson(p, c) }))

export const MASCOTS: readonly Mascot[] = [
  { id: 'mochi', name: '团子', draw: () =>
    `<path d="M32 10C48 10 58 22 58 38C58 52 47 58 32 58C17 58 6 52 6 38C6 22 16 10 32 10Z" fill="${F}"/>` + hl(22, 20, 10, 6) +
    eyes(24, 40, 36) + blush(16, 48, 44) + cat(32, 43) },
  { id: 'drop', name: '水滴', draw: () =>
    `<path d="M32 4C41 17 55 28 55 42C55 54 45 60 32 60C19 60 9 54 9 42C9 28 23 17 32 4Z" fill="${F}"/>` + hl(24, 28, 6, 8) +
    eyes(25, 39, 41) + blush(18, 46, 49) + smile(32, 48) },
  { id: 'kitten', name: '小猫', draw: () =>
    `<path d="M9 31L12 8L28 18ZM55 31L52 8L36 18Z" fill="${F}" stroke="${F}" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M14 24L15.5 15L22 19.5ZM50 24L48.5 15L42 19.5Z" fill="${PINK}" stroke="${PINK}" stroke-width="2" stroke-linejoin="round"/>` +
    `<ellipse cx="32" cy="39" rx="25" ry="20" fill="${F}"/>` + hl(22, 27, 9, 5) +
    eyes(23, 41, 38) + blush(14, 50, 46) + `<path d="M30.4 43.4h3.2l-1.6 1.8z" fill="${PINK}" stroke="${PINK}" stroke-linejoin="round"/>` + cat(32, 46) },
  { id: 'bunny', name: '兔兔', draw: () =>
    `<ellipse cx="22" cy="17" rx="6.5" ry="14" fill="${F}"/><ellipse cx="42" cy="17" rx="6.5" ry="14" fill="${F}"/>` +
    `<ellipse cx="22" cy="18" rx="3" ry="9" fill="${PINK}"/><ellipse cx="42" cy="18" rx="3" ry="9" fill="${PINK}"/>` +
    `<circle cx="32" cy="42" r="19" fill="${F}"/>` + hl(24, 32, 7, 4.5) +
    eyes(25, 39, 41, 3.3, 4.2) + blush(18, 46, 48) + cat(32, 47) },
  { id: 'bear', name: '小熊', draw: (c) =>
    `<circle cx="14" cy="20" r="8.5" fill="${F}"/><circle cx="50" cy="20" r="8.5" fill="${F}"/><circle cx="14" cy="20" r="4.2" fill="${c.dark}"/><circle cx="50" cy="20" r="4.2" fill="${c.dark}"/>` +
    `<ellipse cx="32" cy="38" rx="24" ry="21" fill="${F}"/>` + hl(22, 25, 8, 5) +
    `<ellipse cx="32" cy="46" rx="9.5" ry="7" fill="${CREAM}"/>` + eyes(22.5, 41.5, 35, 3.2, 4) + `<ellipse cx="32" cy="43" rx="3" ry="2.1" fill="${INK}"/>` + cat(32, 47.5) },
  { id: 'penguin', name: '企鹅', draw: () =>
    `<path d="M32 5C47 5 57 19 57 37C57 52 46 60 32 60C18 60 7 52 7 37C7 19 17 5 32 5Z" fill="${F}"/>` + hl(20, 16, 7, 4.5) +
    `<path d="M32 21C38 15 49 19 49 30C49 43 41 53 32 53C23 53 15 43 15 30C15 19 26 15 32 21Z" fill="${CREAM}"/>` +
    eyes(25, 39, 32, 3.2, 4) + `<path d="M28.5 38h7L32 42.5z" fill="${BEAK}" stroke="${BEAK}" stroke-width="1.5" stroke-linejoin="round"/>` + blush(20, 44, 41) },
  { id: 'chick', name: '小鸡', draw: (c) =>
    `<path d="M32 15Q28 6 24 9Q29 10 30 15ZM32 15Q36 5 41 8Q35 10 33 15Z" fill="${c.dark}"/>` +
    `<ellipse cx="9" cy="40" rx="5" ry="8" fill="${c.dark}" transform="rotate(20 9 40)"/><ellipse cx="55" cy="40" rx="5" ry="8" fill="${c.dark}" transform="rotate(-20 55 40)"/>` +
    `<circle cx="32" cy="37" r="23" fill="${F}"/>` + hl(22, 25, 8, 5) +
    eyes(24, 40, 34) + `<path d="M28 40h8l-4 4.5z" fill="${BEAK}" stroke="${BEAK}" stroke-width="2" stroke-linejoin="round"/>` + blush(16, 48, 43) },
  { id: 'octopus', name: '章鱼', draw: () =>
    `<path d="M9 36C9 19 19 7 32 7C45 7 55 19 55 36V45C55 51 51 53 48 50C47 57 40 58 38 52C36 59 28 59 26 52C24 58 17 57 16 50C13 53 9 51 9 45Z" fill="${F}"/>` + hl(21, 18, 8, 5) +
    eyes(24, 40, 31) + blush(16, 48, 39) + `<ellipse cx="32" cy="40" rx="2.2" ry="2.6" fill="${INK}"/>` },
  { id: 'mushroom', name: '蘑菇', draw: () =>
    `<rect x="18" y="31" width="28" height="28" rx="12" fill="${CREAM}"/>` +
    `<path d="M5 34C5 18 17 7 32 7C47 7 59 18 59 34C59 37 57 39 54 39H10C7 39 5 37 5 34Z" fill="${F}"/>` + hl(20, 15, 7, 4) +
    `<circle cx="18" cy="26" r="4" fill="#fff" opacity=".9"/><circle cx="39" cy="17" r="3.4" fill="#fff" opacity=".9"/><circle cx="47" cy="29" r="3.6" fill="#fff" opacity=".9"/><circle cx="29" cy="28" r="2.4" fill="#fff" opacity=".9"/>` +
    eyes(26, 38, 47, 2.8, 3.6) + blush(21, 43, 53) },
  { id: 'star', name: '星星', draw: () => {
    const p = Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 13.5 : 27; return `${(32 + r * Math.cos(a)).toFixed(1)} ${(35 + r * Math.sin(a)).toFixed(1)}` })
    return `<path d="M${p.join('L')}Z" fill="${F}" stroke="${F}" stroke-width="7" stroke-linejoin="round"/>` + hl(26, 24, 5, 3.5) +
      eyes(26.5, 37.5, 35, 2.9, 3.7) + blush(21, 43, 41) + smile(32, 40.5, 2.6) } },
  { id: 'cloud', name: '云朵', draw: () =>
    `<circle cx="18" cy="38" r="12" fill="${F}"/><circle cx="32" cy="27" r="16" fill="${F}"/><circle cx="47" cy="37" r="12" fill="${F}"/><rect x="12" y="36" width="40" height="17" rx="8.5" fill="${F}"/>` + hl(25, 18, 7, 4) +
    eyes(25, 39, 37) + blush(17, 47, 45) + smile(32, 44) },
  { id: 'flame', name: '火苗', draw: () =>
    `<path d="M32 3C37 13 49 20 51 34C53 49 44 60 32 60C20 60 11 51 13 37C14 29 19 25 21 17C25 23 26 27 28 29C28 19 30 10 32 3Z" fill="${F}"/>` + hl(24, 34, 4.5, 7) +
    eyes(25.5, 38.5, 42, 3.3, 4.2) + blush(19, 45, 49) + smile(32, 48, 2.6) },
  { id: 'sprout', name: '嫩芽', draw: () =>
    `<path d="M32 25V15" stroke="#4fb86a" stroke-width="3" stroke-linecap="round"/><path d="M32 17Q23 6 14 12Q22 21 32 17Z" fill="#62c97b"/><path d="M32 15Q40 3 50 8Q44 18 32 15Z" fill="#4fb86a"/>` +
    `<path d="M32 22C47 22 57 31 57 43C57 54 46 60 32 60C18 60 7 54 7 43C7 31 17 22 32 22Z" fill="${F}"/>` + hl(22, 30, 8, 4.5) +
    eyes(24.5, 39.5, 41) + blush(16, 48, 49) + cat(32, 48) },
  { id: 'ghost', name: '幽灵', draw: () =>
    `<path d="M9 32C9 16 19 5 32 5C45 5 55 16 55 32V57C51 53 47 53 43 57C39 61 36 61 32 57C28 61 25 61 21 57C17 53 13 53 9 57Z" fill="${F}"/>` + hl(21, 17, 7, 5) +
    eyes(24, 40, 30) + blush(16, 48, 38) + `<ellipse cx="32" cy="40" rx="2.4" ry="3" fill="${INK}"/>` },
  { id: 'frog', name: '青蛙', draw: () =>
    `<circle cx="18" cy="22" r="11" fill="${F}"/><circle cx="46" cy="22" r="11" fill="${F}"/>` +
    `<ellipse cx="32" cy="42" rx="27" ry="18" fill="${F}"/>` + hl(20, 33, 8, 4) +
    `<circle cx="18" cy="22" r="6.5" fill="#fff"/><circle cx="46" cy="22" r="6.5" fill="#fff"/>` + eye(18, 23, 3.4, 4) + eye(46, 23, 3.4, 4) +
    `<path d="M22 45Q32 53 42 45" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>` + blush(14, 50, 46) },
  { id: 'pudding', name: '布丁', draw: () =>
    `<path d="M15 27C15 21 21 18 32 18C43 18 49 21 49 27L55 52C56 57 52 59 47 59H17C12 59 8 57 9 52Z" fill="${F}"/>` + hl(22, 35, 4, 7) +
    `<path d="M15 27C15 21 21 18 32 18C43 18 49 21 49 27C49 31 46 32 44 30C42 34 38 34 36 31C34 35 30 35 28 31C26 34 22 34 20 30C18 32 15 31 15 27Z" fill="#8b4a2b"/>` +
    `<path d="M32 18Q33 12 37 9" fill="none" stroke="#3f8f4a" stroke-width="1.8" stroke-linecap="round"/><circle cx="31" cy="12" r="5" fill="#ff4f6d"/><circle cx="29.5" cy="10.5" r="1.5" fill="#fff" opacity=".8"/>` +
    eyes(25, 39, 43, 3.2, 4) + blush(18, 46, 50) + smile(32, 49, 2.6) },
  { id: 'robot', name: '机器人', draw: (c) =>
    `<line x1="32" y1="18" x2="32" y2="9" stroke="${c.dark}" stroke-width="3" stroke-linecap="round"/><circle cx="32" cy="7.5" r="4.5" fill="${c.light}" stroke="${c.dark}" stroke-width="2"/>` +
    `<rect x="2.5" y="31" width="7" height="13" rx="3.5" fill="${c.dark}"/><rect x="54.5" y="31" width="7" height="13" rx="3.5" fill="${c.dark}"/>` +
    `<rect x="7" y="17" width="50" height="40" rx="15" fill="${F}"/>` + hl(19, 24, 7, 3.5) +
    `<rect x="14" y="26" width="36" height="23" rx="10" fill="${INK}"/>` +
    `<ellipse cx="25" cy="36" rx="3.2" ry="4" fill="#8ff0ff"/><ellipse cx="39" cy="36" rx="3.2" ry="4" fill="#8ff0ff"/>` + smile(32, 42, 3, '#8ff0ff') },
  { id: 'capsule', name: '胶囊', draw: (c) =>
    `<rect x="12" y="4" width="40" height="56" rx="20" fill="${F}"/>` + hl(23, 13, 6, 4) +
    `<rect x="7" y="22" width="50" height="16" rx="8" fill="${INK}"/><rect x="7" y="22" width="50" height="16" rx="8" fill="none" stroke="${c.dark}" stroke-width="2"/>` +
    `<ellipse cx="24" cy="30" rx="4" ry="3.2" fill="#ffe36e"/><ellipse cx="40" cy="30" rx="4" ry="3.2" fill="#ffe36e"/>` + smile(32, 46, 3.4) + blush(20, 44, 47) },
  ...PEOPLE
]

// A face derived from an id picks only from these, so mascots and colours appended later are
// reached only by rerolling and never change the face an agent already shows.
export const DERIVED_MASCOTS = 18
export const DERIVED_COLOURS = 8

export function mascotSvg(mascot: Mascot, colour: Colour): string {
  const c = shades(colour.base)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>` +
    `<radialGradient id="b" gradientUnits="userSpaceOnUse" cx="24" cy="18" r="50"><stop offset="0" stop-color="${c.light}"/><stop offset=".55" stop-color="${c.base}"/><stop offset="1" stop-color="${c.dark}"/></radialGradient>` +
    `<radialGradient id="h"><stop offset="0" stop-color="#fff" stop-opacity=".85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `</defs>${mascot.draw(c)}</svg>`
}

// FNV-1a, with a second basis for a colour independent of the mascot. Both hashes always share
// their lowest bit, so the colour is read from higher bits: from the lowest, mascot and colour
// would agree on being odd or even and half the faces would never be derived.
function hash(s: string, basis = 2166136261): number {
  let h = basis
  for (const ch of s) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16777619)
  return h >>> 0
}

type Face = { mascot: Mascot; colour: Colour }
const mascotById = (id: string) => MASCOTS.find((each) => each.id === id)
const colourById = (id: string): Colour | undefined => PALETTE.find((each) => each.id === id)

function derivedFace(id: string): Face {
  return { mascot: MASCOTS[hash(id) % DERIVED_MASCOTS] ?? MASCOTS[0]!, colour: PALETTE[(hash(id, 0x9e3779b9) >>> 16) % DERIVED_COLOURS] ?? PALETTE[0] }
}

// The face an agent shows: the one the user rerolled, or, with none or one this client does not
// know, the one its id gives.
function faceOf(id: string, avatar: AgentProfileAvatar | undefined): Face {
  const mascot = avatar && mascotById(avatar.mascot)
  const colour = avatar && colourById(avatar.color)
  return mascot && colour ? { mascot, colour } : derivedFace(id)
}

export function agentAvatar(id: string, avatar?: AgentProfileAvatar): AgentProfileAvatar {
  const face = faceOf(id, avatar)
  return { mascot: face.mascot.id, color: face.colour.id }
}

// Another face, any of every mascot in every colour but the one it shows now.
export function rerolledAvatar(id: string, avatar: AgentProfileAvatar | undefined, random: () => number = Math.random): AgentProfileAvatar {
  const current = faceOf(id, avatar)
  const shown = MASCOTS.indexOf(current.mascot) * PALETTE.length + PALETTE.findIndex((each) => each.id === current.colour.id)
  const drawn = Math.min(Math.floor(random() * (MASCOTS.length * PALETTE.length - 1)), MASCOTS.length * PALETTE.length - 2)
  const pick = drawn >= shown ? drawn + 1 : drawn
  return { mascot: MASCOTS[Math.floor(pick / PALETTE.length)]!.id, color: PALETTE[pick % PALETTE.length]!.id }
}

const drawn = new Map<string, string>()
export function agentAvatarSvg(id: string, avatar?: AgentProfileAvatar): string {
  const face = faceOf(id, avatar)
  return mascotSvg(face.mascot, face.colour)
}

export function agentAvatarUri(id: string, avatar?: AgentProfileAvatar): string {
  const face = faceOf(id, avatar)
  const key = `${face.mascot.id}/${face.colour.id}`
  let uri = drawn.get(key)
  if (!uri) {
    uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(agentAvatarSvg(id, avatar))}`
    drawn.set(key, uri)
  }
  return uri
}
