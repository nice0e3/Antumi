import {
  DANMAKU_PLACEHOLDERS,
  danmakuTemplateOk,
  fillDanmakuTemplate,
  MAX_DANMAKU_CORPUS_LINES,
  type DanmakuCorpusEntry,
  type DanmakuEventKind,
  type DanmakuMode,
  type DanmakuPlaceholder,
  type DanmakuTone,
  type DanmakuVariant,
  type UiLocale
} from '@antumi/protocol'
import { isSettledDanmakuKind, type DanmakuActivity } from './danmaku-events'
import { t } from './i18n'

// A line still holding its placeholders: filled only when it is shown, from the work it is shown over.
export type DanmakuDraft = {
  template: string
  variant: DanmakuVariant
  badge?: string
  spark?: boolean
}

// Which saved lines may speak: a custom line only for the persona it was written for.
export type DanmakuVoice = { tone: DanmakuTone; persona: string }

export type PersonaPreset = {
  id: string
  label: { zh: string; en: string }
  prompt: { zh: string; en: string }
}

export const CUSTOM_PERSONA_PRESETS: readonly PersonaPreset[] = [
  {
    id: 'storyteller',
    label: { zh: '武侠说书人', en: 'Wuxia Storyteller' },
    prompt: {
      zh: '用古代武侠说书人的口吻播报开发进度，善用“列位看官”“只见”“啪的一声惊堂木”等词，把改代码、跑测试比作闯关破阵，幽默有画面感。',
      en: 'Narrate coding progress like a dramatic martial-arts storyteller, turning edits and test runs into legendary duels and breakthroughs.'
    }
  },
  {
    id: 'mystic',
    label: { zh: '赛博算命先生', en: 'Cyber Fortune Teller' },
    prompt: {
      zh: '用赛博算命先生的抽象口吻点评任务，动不动“掐指一算”“今日五行缺测试”“此提交隐隐有紫气东来”，荒诞好玩同时点出当前进度。',
      en: 'Comment like a deadpan cyber-astrologer reading code omens, auspicious commits, and cursed stack traces while reporting real progress.'
    }
  },
  {
    id: 'butler',
    label: { zh: '毒舌傲娇管家', en: 'Tsundere Butler' },
    prompt: {
      zh: '用优雅但嘴硬傲娇的英式管家口吻，表面嫌弃主人写得慢，实则贴心汇报哪一步刚做完、下一步要验收什么。',
      en: 'Speak like a refined yet mildly exasperated butler who secretly roots for the user while reporting completed milestones.'
    }
  },
  {
    id: 'sports',
    label: { zh: '热血电竞解说', en: 'Esports Caster' },
    prompt: {
      zh: '用激情四射的电竞总决赛解说口吻播报 Agent 操作，把修复 Bug、团队配合、测试全绿解说成绝境翻盘和丝滑五杀！',
      en: 'Call every edit, delegation, and green test run like a hype esports finals caster calling a clutch play!'
    }
  }
] as const

type LineSpec = { template: string; variant: DanmakuVariant; badge?: string; spark?: boolean }

function short(text: string | null | undefined, limit: number, fallback: string): string {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return fallback
  const chars = [...cleaned]
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('')}…` : cleaned
}

export function danmakuTemplateValues(activity: DanmakuActivity, recentDone: readonly string[], locale: UiLocale): Record<DanmakuPlaceholder, string> {
  const en = locale === 'en'
  const mins = Math.max(1, Math.round(activity.elapsedSec / 60))
  return {
    title: short(activity.title, 14, en ? 'this task' : '这个任务'),
    actor: short(activity.actor, 14, 'Agent'),
    step: short(activity.action, 20, en ? 'crunching code' : '闷头搓代码'),
    done: short(recentDone.at(-1), 18, en ? 'the last step' : '上一步'),
    min: String(mins),
    extra: short(activity.extra, 14, '')
  }
}

export function fillDanmakuLine(template: string, activity: DanmakuActivity, recentDone: readonly string[], locale: UiLocale): string {
  return fillDanmakuTemplate(template, danmakuTemplateValues(activity, recentDone, locale))
}

// A placeholder the work has nothing for would leave a hole in the line, as 「」 or "round ".
function fits(template: string, values: Readonly<Record<DanmakuPlaceholder, string>>): boolean {
  return danmakuTemplateOk(template) && DANMAKU_PLACEHOLDERS.every((name) => values[name] !== '' || !template.includes(`{${name}}`))
}

// Rich surreal + witty roast lines grounded in real progress.
const ROAST_ZH: Record<DanmakuEventKind, readonly LineSpec[]> = {
  started: [
    { template: '⚡ {actor} 刚通上赛博功德电，开始折腾「{title}」了', variant: 'progress', badge: '开干' },
    { template: '宇宙重启完毕，「{title}」已上膛，键盘请系好安全带', variant: 'chatter' },
    { template: '别眨眼，{actor} 端着一碗热乎的显卡余温冲进「{title}」了', variant: 'highlight', badge: '🌀 抽象' },
    { template: '老板喝口水吧，「{title}」已经交给硅基打工人接管了', variant: 'chatter' },
    { template: '电子牛马已打卡上岗，今日目标：把「{title}」摁在地上摩擦', variant: 'chatter' },
    { template: '风水轮流转，轮到 {actor} 替你在「{title}」里渡雷劫了', variant: 'highlight', badge: '⚡ 玄学' },
    { template: '检测到新任务「{title}」启动，CPU 风扇已开始低声吟唱', variant: 'chatter' },
    { template: '好戏开锣！{actor} 抄起四十米长的大括号杀进了「{title}」', variant: 'spotlight', badge: '🔥 开团', spark: true }
  ],
  progress: [
    { template: '刚把「{done}」摁进土里，{actor} 转头又盯上了「{step}」', variant: 'progress', badge: '进度' },
    { template: '检测到脑电波异常活跃：刚搞定「{done}」，现正拿「{step}」开刀', variant: 'progress', badge: '进展' },
    { template: '把「{step}」当电子木鱼敲呢？不过「{done}」好歹真过了', variant: 'highlight', badge: '🔥 暴击' },
    { template: '好家伙，{actor} 像仓鼠滚轮一样干完「{done}」又冲向「{step}」', variant: 'spotlight', badge: '⚡ 名场面', spark: true },
    { template: '今日宜重构忌摸鱼——「{title}」推进到「{step}」啦', variant: 'chatter' },
    { template: '怀疑代码库里藏了只电子猫，刚修完「{done}」又冒出「{step}」', variant: 'chatter' },
    { template: '「{done}」已光荣下线，接下来请收看大型纪录片《{step}》', variant: 'progress', badge: '推进' },
    { template: '这手速快得像欠了房租，{actor} 刚劈完「{done}」又切进「{step}」', variant: 'highlight', badge: '💀 扎心' },
    { template: '刚才那步「{done}」居然没炸，建议赶紧截个图发朋友圈', variant: 'chatter' },
    { template: '代码炼丹炉升温中：投入「{done}」，正在凝练「{step}」', variant: 'chatter' },
    { template: '不是吧，真让它把「{done}」写通了？现在都卷到「{step}」了', variant: 'highlight', badge: '🌀 反转' },
    { template: '赛博考古现场：{actor} 刚翻过「{done}」，正用放大镜研究「{step}」', variant: 'chatter' },
    { template: '你坐在屏幕前喝奶茶，{actor} 在「{step}」里替你把头发熬光', variant: 'spotlight', badge: '🔥 扎心', spark: true },
    { template: '进度播报：「{done}」已签收，「{step}」正在疯狂施工中', variant: 'progress', badge: '施工' }
  ],
  round: [
    { template: '群聊进到 {extra} 了，几个 AI 辩得像深夜烧烤摊抢买单', variant: 'progress', badge: '群聊' },
    { template: '「{title}」开打 {extra}！硅基圆桌会议开始互相挑刺', variant: 'highlight', badge: '🌀 吃瓜' },
    { template: '群聊 {extra} 战况升级，{actor} 端着逻辑大炮准备发言', variant: 'spotlight', badge: '🔥 辩论', spark: true },
    { template: '各位嘉宾请注意文明辩论，{extra} 已经开始飘火药味了', variant: 'chatter' },
    { template: '谁能想到看几个 AI 在「{title}」里开 {extra} 比追剧还上头', variant: 'chatter' },
    { template: '硅基议会 {extra} 投票中，{actor} 正在疯狂组织小作文', variant: 'progress', badge: '议会' }
  ],
  nudge: [
    { template: '「{title}」已经在「{step}」泡了 {min} 分钟，快腌入味了', variant: 'chatter' },
    { template: '掐指一算，「{title}」跑满 {min} 分钟，正处于薛定谔的快好了态', variant: 'highlight', badge: '🌀 玄学' },
    { template: '人类在工位发呆，{actor} 在「{step}」里替你燃烧显卡寿命', variant: 'spotlight', badge: '💀 扎心', spark: true },
    { template: '还在「{step}」拉扯呢，要不要给屏幕贴张防 Bug 符？', variant: 'chatter' },
    { template: '时间静止了 {min} 分钟，但「{title}」里的电子小人还在拼命搬砖', variant: 'chatter' },
    { template: '别盯着进度条看了，你眨眼的功夫 {actor} 又多读了两百行代码', variant: 'chatter' },
    { template: '友情提示：去倒杯水回来，说不定「{step}」就自己绿了', variant: 'chatter' },
    { template: '检测到工位摸鱼气息浓厚，而「{title}」还在死磕「{step}」', variant: 'highlight', badge: '🔥 抓包' },
    { template: '内存正在做广播体操，{actor} 在「{step}」里已坚持 {min} 分钟', variant: 'chatter' },
    { template: '这波「{step}」蓄力 {min} 分钟了，待会儿要是憋个大的我当场鼓掌', variant: 'spotlight', badge: '⚡ 蓄力', spark: true },
    { template: '量子力学表明：你不看「{title}」的时候，它跑得反而更快', variant: 'chatter' },
    { template: '已跑 {min} 分钟，{actor} 正在和「{step}」进行一场灵魂谈判', variant: 'progress', badge: '拉扯' }
  ],
  completed: [
    { template: '「{title}」终于熬出头了！别装死，赶紧点开验收吧', variant: 'milestone', badge: '🏆 完工' },
    { template: '太阳打西边出来啦，「{title}」居然顺顺当当跑完了！', variant: 'milestone', badge: '🎉 收官' },
    { template: '电子牛马交卷了！「{title}」已完工，请老板移步检阅', variant: 'milestone', badge: '🔥 交活' },
    { template: '好消息：「{title}」圆满闭关，快去看看有没有惊喜（或惊吓）', variant: 'milestone', badge: '🏆 闭关' }
  ],
  awaiting: [
    { template: '老板醒醒！「{title}」卡在「{step}」等你点头呢', variant: 'alert', badge: '⚠️ 呼叫老板' },
    { template: '{actor} 举手憋半天了：「{title}」急需你赐一个批准', variant: 'alert', badge: '🔔 等审批' },
    { template: '前方收费站！「{title}」在「{step}」排队等你放行', variant: 'alert', badge: '🚧 卡关啦' }
  ],
  failed: [
    { template: '哎呀翻车了！「{title}」踩中电子香蕉皮，快去捞一把', variant: 'alert', badge: '💥 翻车' },
    { template: '「{title}」当场表演了一个平地摔，速去现场看看报错', variant: 'alert', badge: '🚨 异常' },
    { template: '警报！「{title}」在赛道上爆胎了，快去抢修一下', variant: 'alert', badge: '🔧 爆胎' }
  ]
}

const ROAST_EN: Record<DanmakuEventKind, readonly LineSpec[]> = {
  started: [
    { template: '{actor} just plugged into the matrix to wrestle "{title}"', variant: 'progress', badge: 'LIVE' },
    { template: 'Buckle up — "{title}" is rolling while you sip coffee', variant: 'chatter' },
    { template: '{actor} entered "{title}" armed with caffeine and questionable confidence', variant: 'highlight', badge: '🌀 CHAOS' },
    { template: 'Silicon intern clocked in: "{title}" is officially under siege', variant: 'chatter' },
    { template: 'CPU fan just started chanting — "{title}" has begun!', variant: 'spotlight', badge: '🔥 GO', spark: true }
  ],
  progress: [
    { template: 'Buried "{done}", now {actor} is poking "{step}" with a stick', variant: 'progress', badge: 'STEP' },
    { template: 'Plot twist: "{done}" actually finished, next boss is "{step}"', variant: 'highlight', badge: '🔥 ROAST' },
    { template: '{actor} is speedrunning "{step}" like a raccoon on espresso', variant: 'spotlight', badge: '⚡ WILD', spark: true },
    { template: 'Meanwhile in "{title}": still negotiating peace with "{step}"', variant: 'chatter' },
    { template: '"{done}" survived without exploding — now entering "{step}"', variant: 'progress', badge: 'NEXT' },
    { template: 'Suspect a cyber-cat lives in this repo: "{done}" done, "{step}" spawned', variant: 'chatter' },
    { template: 'Alchemy in progress: sacrificed "{done}" to summon "{step}"', variant: 'chatter' },
    { template: 'You are sipping tea while {actor} speed-edits "{step}"', variant: 'highlight', badge: '💀 REAL' }
  ],
  round: [
    { template: 'Group chat hit {extra} — silicon philosophers debating like it is 3 AM', variant: 'progress', badge: 'ROUND' },
    { template: '"{title}" enters {extra}: grab popcorn, {actor} is typing furiously', variant: 'highlight', badge: '🌀 DRAMA' },
    { template: 'Council in {extra} getting spicy — {actor} loaded a wall of logic', variant: 'spotlight', badge: '🔥 SPICY', spark: true },
    { template: 'Honestly watching AIs argue in {extra} beats most TV shows', variant: 'chatter' }
  ],
  nudge: [
    { template: '"{title}" has been marinating in "{step}" for {min}m — almost seasoned', variant: 'chatter' },
    { template: 'Quantum check: "{title}" is both done and on fire at {min}m', variant: 'highlight', badge: '🌀 LORE' },
    { template: 'You are staring at pixels while {actor} burns silicon in "{step}"', variant: 'spotlight', badge: '💀 REAL', spark: true },
    { template: 'Pro tip: grab water and "{step}" might magically turn green', variant: 'chatter' },
    { template: 'Charging ultimate attack in "{step}" for {min}m straight', variant: 'chatter' },
    { template: 'Quantum rule: "{title}" compiles faster when you stop staring', variant: 'chatter' }
  ],
  completed: [
    { template: 'Miracle alert: "{title}" actually finished! Go inspect the loot', variant: 'milestone', badge: '🏆 DONE' },
    { template: '"{title}" crossed the finish line — wake up and review it!', variant: 'milestone', badge: '🎉 SHIPPED' },
    { template: 'Silicon intern handed in "{title}" — boss, time to grade it!', variant: 'milestone', badge: '🔥 READY' }
  ],
  awaiting: [
    { template: 'Earth to boss! "{title}" is stuck waiting on "{step}"', variant: 'alert', badge: '⚠️ WAITING' },
    { template: '{actor} has its hand raised in "{title}" — needs your nod', variant: 'alert', badge: '🔔 APPROVE' }
  ],
  failed: [
    { template: '"{title}" slipped on a digital banana peel — go check the crash', variant: 'alert', badge: '💥 OOPS' }
  ]
}

const ENCOURAGE_ZH: Record<DanmakuEventKind, readonly LineSpec[]> = {
  started: [
    { template: '{actor} 已全速切入「{title}」，开启高效推进模式！', variant: 'progress', badge: '启动' },
    { template: '新征程出发！「{title}」正在稳步搭建中', variant: 'chatter' },
    { template: '引擎点火！{actor} 接手「{title}」，坐等好消息 ✨', variant: 'highlight', badge: '🚀 起飞' },
    { template: '火力全开！「{title}」顺利启动，今天又是高产的一天', variant: 'chatter' },
    { template: '全员就位！{actor} 正在为「{title}」铺设第一块基石', variant: 'spotlight', badge: '🌟 出发', spark: true }
  ],
  progress: [
    { template: '漂亮！刚拿下「{done}」，马上接着冲刺「{step}」', variant: 'progress', badge: '已完成' },
    { template: '节奏超稳！「{title}」已推进至「{step}」', variant: 'progress', badge: '进度' },
    { template: '丝滑连招！搞定「{done}」无缝衔接「{step}」，效率拉满！', variant: 'highlight', badge: '✨ 高光' },
    { template: '今天产出直接爆表！「{title}」刚完成「{done}」，稳步收官中', variant: 'spotlight', badge: '🌟 超级高光', spark: true },
    { template: '每一步都踩在点子上，{actor} 干得真漂亮！', variant: 'chatter' },
    { template: '又啃下一块硬骨头！「{done}」搞定，正在细化「{step}」', variant: 'progress', badge: '突破' },
    { template: '这推进速度太舒服了，「{step}」马上就能见分晓！', variant: 'chatter' },
    { template: '行云流水！刚收尾「{done}」，{actor} 立刻切换「{step}」', variant: 'highlight', badge: '🚀 丝滑' },
    { template: '细节把控到位，「{title}」正一步步变成理想中的样子', variant: 'chatter' },
    { template: '进度条肉眼可见在狂飙：「{done}」✓ →「{step}」进行中', variant: 'progress', badge: '冲刺' },
    { template: '太给力了！刚刚顺利完成「{done}」，离验收又近了一大步', variant: 'spotlight', badge: '🌈 给力', spark: true },
    { template: '代码越写越干净，{actor} 在「{step}」上稳如老狗！', variant: 'chatter' }
  ],
  round: [
    { template: '群聊推进到 {extra} 啦，思路越来越清晰！', variant: 'progress', badge: '群聊' },
    { template: '「{title}」进入 {extra}，多方观点碰撞火花四溅！', variant: 'highlight', badge: '✨ 协作' },
    { template: '多 Agent 齐心协力，{extra} 正在凝聚最佳方案！', variant: 'spotlight', badge: '🌈 协同', spark: true },
    { template: '集思广益效率翻倍，{actor} 正在 {extra} 贡献关键视角', variant: 'chatter' },
    { template: '讨论节奏极佳，核心分歧正在 {extra} 逐步收敛！', variant: 'progress', badge: '收敛' }
  ],
  nudge: [
    { template: '「{title}」已专注深耕 {min} 分钟，正在扎实打磨「{step}」', variant: 'chatter' },
    { template: '好饭不怕晚，{actor} 正在「{step}」里仔细把关细节！', variant: 'chatter' },
    { template: '稳稳推进 {min} 分钟，核心难点很快就要被攻克啦 💪', variant: 'highlight', badge: '✨ 加油' },
    { template: '慢工出细活，「{step}」越扎实后面返工越少！', variant: 'chatter' },
    { template: '持续输出中！{actor} 正全力把「{title}」做到最好', variant: 'chatter' },
    { template: '专心打磨第 {min} 分钟，高质量代码正在酝酿中 ✨', variant: 'spotlight', badge: '🌟 匠心', spark: true },
    { template: '你负责把控大方向，{actor} 在「{step}」帮你把细节全兜住！', variant: 'chatter' },
    { template: '稳扎稳打推进中，「{title}」每分钟都在变更好！', variant: 'progress', badge: '稳进' }
  ],
  completed: [
    { template: '太棒了！「{title}」已圆满完成，快去验收成果吧！', variant: 'milestone', badge: '🎉 完工' },
    { template: '捷报！「{title}」顺利收官，又拿下一个漂亮里程碑！', variant: 'milestone', badge: '🏆 里程碑' },
    { template: '完美交付！「{title}」已全部跑完，辛苦啦，去看看成果吧 ✨', variant: 'milestone', badge: '🌟 圆满' }
  ],
  awaiting: [
    { template: '「{title}」正在「{step}」等你确认，点一下立刻继续冲刺！', variant: 'alert', badge: '💡 待确认' },
    { template: '{actor} 准备好了！确认一下「{title}」就能全速推进', variant: 'alert', badge: '✨ 需确认' }
  ],
  failed: [
    { template: '「{title}」遇到一点小插曲中断了，去看看日志很快就能搞定', variant: 'alert', badge: '🔧 需处理' }
  ]
}

const ENCOURAGE_EN: Record<DanmakuEventKind, readonly LineSpec[]> = {
  started: [
    { template: '{actor} is locked in on "{title}" — let us ship this!', variant: 'progress', badge: 'START' },
    { template: 'Engines warm! "{title}" is underway with solid momentum', variant: 'highlight', badge: '🚀 GO' },
    { template: 'All systems go — {actor} just kicked off "{title}"!', variant: 'spotlight', badge: '🌟 LIVE', spark: true }
  ],
  progress: [
    { template: 'Nice! Wrapped up "{done}" and rolling straight into "{step}"', variant: 'progress', badge: 'DONE' },
    { template: 'Smooth execution — "{title}" is cruising through "{step}"!', variant: 'highlight', badge: '✨ GREAT' },
    { template: 'Unstoppable flow! "{done}" checked off, "{step}" in flight!', variant: 'spotlight', badge: '🌟 SHINE', spark: true },
    { template: '{actor} is keeping "{title}" clean and moving fast', variant: 'chatter' },
    { template: 'Another milestone locked: "{done}" done, polishing "{step}" now', variant: 'progress', badge: 'STEP' },
    { template: 'Clean momentum — "{step}" is coming together nicely!', variant: 'chatter' }
  ],
  round: [
    { template: 'Group chat reached {extra} — great ideas taking shape!', variant: 'progress', badge: 'ROUND' },
    { template: '"{title}" in {extra}: multi-agent teamwork in full swing!', variant: 'highlight', badge: '✨ SYNC' },
    { template: 'Brilliant synergy across the group in {extra}!', variant: 'spotlight', badge: '🌈 TEAM', spark: true }
  ],
  nudge: [
    { template: 'Solid {min}m deep work on "{title}" — polishing "{step}" carefully', variant: 'chatter' },
    { template: 'Steady progress in "{step}" — finish line getting closer!', variant: 'highlight', badge: '✨ NICE' },
    { template: 'Craftsmanship takes focus: {actor} is nailing "{step}"!', variant: 'spotlight', badge: '🌟 FOCUS', spark: true },
    { template: 'Everything moving steadily on "{title}" ({min}m in)', variant: 'chatter' }
  ],
  completed: [
    { template: 'Awesome! "{title}" finished cleanly — ready for your review!', variant: 'milestone', badge: '🎉 DONE' },
    { template: 'Milestone unlocked! "{title}" is all wrapped up!', variant: 'milestone', badge: '🏆 WIN' }
  ],
  awaiting: [
    { template: '"{title}" needs a quick nod on "{step}" to keep sprinting!', variant: 'alert', badge: '💡 INPUT' }
  ],
  failed: [
    { template: '"{title}" hit a snag — quick look at the log will sort it out', variant: 'alert', badge: '🔧 CHECK' }
  ]
}

function modeBadge(mode: DanmakuMode, badge?: string): string | undefined {
  if (badge) return badge
  if (mode === 'squad') return t('Danmaku.badgeSquad')
  if (mode === 'delegation') return t('Danmaku.badgeDelegation')
  if (mode === 'discussion') return t('Danmaku.badgeGroup')
  return undefined
}

const RECENT_WINDOW = 28

// Prefers templates whose {done}/{step} placeholders match real data on this activity, so the
// first step does not awkwardly fill "上一步" when a concrete {title}/{step} line fits.
function matchesRealProgress(template: string, activity: DanmakuActivity, recentDone: readonly string[]): boolean {
  if (template.includes('{done}') && recentDone.length === 0) return false
  if (template.includes('{step}') && !activity.action) return false
  return true
}

// Built-in templates and the lines a model wrote earlier, played at no cost.
export class LocalDanmakuBank {
  private readonly recent: string[] = []
  private readonly saved: Record<DanmakuTone, DanmakuCorpusEntry[]> = {
    roast: [],
    encourage: [],
    custom: []
  }
  private cursor = 0
  private savedCursor = 0
  private pickCounter = 0

  mergeSavedCorpus(entries: readonly DanmakuCorpusEntry[]): void {
    for (const entry of entries) {
      const list = this.saved[entry.tone]
      const key = entry.text.trim().toLowerCase()
      if (!key || list.some((each) => each.text.trim().toLowerCase() === key)) continue
      list.unshift(entry)
      if (list.length > MAX_DANMAKU_CORPUS_LINES) list.pop()
    }
  }

  replaceSavedCorpus(entries: readonly DanmakuCorpusEntry[], tone?: DanmakuTone): void {
    if (tone) {
      this.saved[tone] = []
    } else {
      this.saved.roast = []
      this.saved.encourage = []
      this.saved.custom = []
    }
    this.mergeSavedCorpus(entries)
  }

  savedCount(tone?: DanmakuTone): number {
    if (tone) return this.saved[tone].length
    return this.saved.roast.length + this.saved.encourage.length + this.saved.custom.length
  }

  // The saved lines that may be played for this kind of moment over this activity. Once something
  // has settled, only a line written for that very moment fits, never one for a step in between.
  savedFor(voice: DanmakuVoice, kind: DanmakuEventKind, activity: DanmakuActivity, locale: UiLocale, recentDone: readonly string[] = []): DanmakuCorpusEntry[] {
    if (voice.tone === 'custom' && !voice.persona) return []
    const settled = isSettledDanmakuKind(kind)
    const values = danmakuTemplateValues(activity, recentDone, locale)
    const eligible = this.saved[voice.tone].filter((entry) =>
      entry.locale === locale
      && (voice.tone !== 'custom' || entry.persona === voice.persona)
      && (entry.kind === kind || (!settled && entry.kind === undefined))
      && fits(entry.text, values))
    const grounded = eligible.filter((entry) => matchesRealProgress(entry.text, activity, recentDone))
    return grounded.length > 0 ? grounded : eligible
  }

  pick(voice: DanmakuVoice, kind: DanmakuEventKind, activity: DanmakuActivity, locale: UiLocale, recentDone: readonly string[] = []): DanmakuDraft {
    this.pickCounter += 1

    // Every other line is a saved one when any fits, so they mix with the built-in ones.
    if (this.pickCounter % 2 === 0) {
      const picked = this.pickFromSaved(this.savedFor(voice, kind, activity, locale, recentDone))
      if (picked) {
        return {
          template: picked.text,
          variant: picked.variant,
          badge: modeBadge(activity.mode, picked.badge),
          spark: picked.variant === 'spotlight'
        }
      }
    }

    // Custom tone falls back to roast's expressive templates when no custom lines are saved yet.
    const table = voice.tone === 'encourage'
      ? (locale === 'en' ? ENCOURAGE_EN : ENCOURAGE_ZH)
      : (locale === 'en' ? ROAST_EN : ROAST_ZH)
    const allPool = table[kind]
    const grounded = allPool.filter((spec) => matchesRealProgress(spec.template, activity, recentDone))
    const pool = grounded.length > 0 ? grounded : allPool

    let chosen: LineSpec = pool[this.cursor % pool.length] ?? { template: '{title}', variant: 'chatter' }
    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[(this.cursor + i) % pool.length]
      if (candidate && !this.recent.includes(candidate.template)) {
        chosen = candidate
        this.cursor = (this.cursor + i + 1) % pool.length
        break
      }
    }
    this.remember(chosen.template)

    return {
      template: chosen.template,
      variant: chosen.variant,
      badge: modeBadge(activity.mode, chosen.badge),
      spark: chosen.spark
    }
  }

  private pickFromSaved(pool: readonly DanmakuCorpusEntry[]): DanmakuCorpusEntry | null {
    if (pool.length === 0) return null
    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[(this.savedCursor + i) % pool.length]
      if (candidate && !this.recent.includes(candidate.text)) {
        this.savedCursor = (this.savedCursor + i + 1) % pool.length
        this.remember(candidate.text)
        return candidate
      }
    }
    const fallback = pool[this.savedCursor % pool.length] ?? null
    this.savedCursor = (this.savedCursor + 1) % pool.length
    return fallback
  }

  private remember(key: string): void {
    this.recent.push(key)
    if (this.recent.length > RECENT_WINDOW) this.recent.shift()
  }
}
