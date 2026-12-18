import { createContext, isValidElement, memo, useContext, useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Image, Linking, Platform, Pressable, RefreshControl, StyleSheet, Text, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from 'react-native'
import { KeyboardAwareScrollView, KeyboardController, useKeyboardState, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Haptics from 'expo-haptics'
import { ChevronDown, ChevronLeft, ChevronRight, CloudOff, type LucideIcon } from 'lucide-react-native'
import type { AgentKind } from '@antumi/protocol'
import { ago, t } from '../i18n'
import { push } from '../navigation'
import { computerOf, connect, dismissNotice, useSession } from '../session'
import { bars, radius, space, type, useTheme } from '../theme'
import { MascotFace, type Face } from './agent-face'
import { AgentMark } from './agent-mark'

// The pieces every screen is built of.

export const tap = () => void Haptics.selectionAsync().catch(() => {})
export const confirmTap = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})

// A round 36pt control on the raised fill, as header actions are.
export function IconButton({ icon: Icon, label, onPress, disabled = false }: { icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean }) {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      hitSlop={6}
      onPress={() => {
        tap()
        onPress()
      }}
      style={({ pressed }) => [styles.iconButton, { backgroundColor: theme.raised, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}
    >
      <Icon size={20} color={theme.text} strokeWidth={1.9} />
    </Pressable>
  )
}

// A small rounded control naming what something is set to, tapped to change or toggle it: an
// optional quiet key ("模型") before its value. shrink: gives up width to its neighbours when the row
// is tight, cutting its value short. small: the composer's denser size.
export function Chip({ icon: Icon, leading, label, value, onPress, active = false, chevron = false, shrink = true, small = false, disabled = false, trailing, maxWidth, spoken }: {
  icon?: LucideIcon
  leading?: ReactNode
  label?: string
  value: string
  onPress: () => void
  active?: boolean
  chevron?: boolean
  shrink?: boolean
  small?: boolean
  disabled?: boolean
  trailing?: ReactNode
  // Caps a chip that does not shrink, as in a scrolling row, its value ending in an ellipsis.
  maxWidth?: number
  // Read out instead of label and value, where those alone would not say what the chip is.
  spoken?: string
}) {
  const theme = useTheme()
  const color = active ? theme.primaryText : theme.text
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? (label ? `${label} ${value}` : value)}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      hitSlop={small ? 8 : 6}
      onPress={() => {
        tap()
        // A chip opens a sheet, which opened over a keyboard keeps room for it at the bottom: put
        // the keyboard away first.
        if (KeyboardController.isVisible()) void KeyboardController.dismiss().then(onPress)
        else onPress()
      }}
      style={({ pressed }) => [styles.chip, small && styles.chipSmall, !shrink && styles.chipFixed, maxWidth !== undefined && { maxWidth }, { backgroundColor: active ? theme.primary : theme.raised, opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}
    >
      {Icon ? <Icon size={small ? 13 : 14} color={active ? color : theme.textMuted} strokeWidth={1.9} /> : leading}
      <Text style={[small ? type.meta : type.caption, styles.chipText, { color }]} numberOfLines={1}>
        {label ? <Text style={{ color: active ? color : theme.text3 }}>{label} </Text> : null}
        {value}
      </Text>
      {trailing}
      {chevron ? <ChevronDown size={14} color={active ? color : theme.textMuted} /> : null}
    </Pressable>
  )
}

// Two or three choices side by side, the picked one raised.
export function Segmented<T extends string>({ choices, value, onChange, wide = false }: { choices: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void; wide?: boolean }) {
  const theme = useTheme()
  return (
    <View accessibilityRole="tablist" style={[styles.segmented, wide && styles.segmentedWide, { backgroundColor: theme.raised }]}>
      {choices.map((choice) => {
        const selected = choice.value === value
        return (
          <Pressable key={choice.value} accessibilityRole="tab" accessibilityState={{ selected }} hitSlop={4}
            onPress={() => { if (!selected) { tap(); onChange(choice.value) } }}
            style={[styles.segment, wide && styles.fill, selected && { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: StyleSheet.hairlineWidth }]}>
            <Text style={[type.caption, { color: selected ? theme.text : theme.textMuted, fontWeight: selected ? '600' : '400' }]} numberOfLines={1}>{choice.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

// An agent's mark on a small tile, ahead of its name in a meta line; a saved agent's face in its place.
export const AgentTile = memo(function AgentTile({ agent, face = null }: { agent: AgentKind; face?: Face | null }) {
  const theme = useTheme()
  if (face) return <MascotFace face={face} size={AGENT_TILE} />
  return <View style={[styles.agentTile, { backgroundColor: theme.raised }]}><AgentMark agent={agent} size={9} color={theme.textMuted} /></View>
})
const AGENT_TILE = 14

type ScreenProps = {
  title: string
  subtitle?: ReactNode
  // A page title under the bar instead of one in it.
  large?: boolean
  onBack?: () => void
  actions?: ReactNode
  children: ReactNode
  // Content that scrolls; false for a screen that lays itself out (the chat).
  scroll?: boolean
  onRefresh?: () => Promise<void>
  // Scrolled to near the bottom: a list showing part of what it has shows more.
  onEndReached?: () => void
  // false for a screen about the app rather than the computer, which its link says nothing to.
  linkBanner?: boolean
  // A bar of the screen's own in place of back, title and actions (the chat's).
  bar?: ReactNode
}

// A pushed screen: a 52pt bar with back, its title and actions, over the content.
export function Screen({ title, subtitle, large = false, onBack, actions, children, scroll = true, onRefresh, onEndReached, linkBanner = true, bar }: ScreenProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const header = bar ? <View style={{ marginTop: insets.top }}>{bar}</View> : (
    <View style={[styles.bar, { marginTop: insets.top }]}>
      {onBack ? <IconButton icon={ChevronLeft} label={t('back')} onPress={onBack} /> : null}
      <View style={styles.barTitle}>
        {large ? null : (
          <>
            <Text style={[type.navTitle, { color: theme.text }]} numberOfLines={1}>{title}</Text>
            {subtitle ? <View>{typeof subtitle === 'string' ? <Text style={[type.meta, { color: theme.text3 }]} numberOfLines={1}>{subtitle}</Text> : subtitle}</View> : null}
          </>
        )}
      </View>
      <View style={styles.barActions}>{actions}</View>
    </View>
  )
  const heading = large ? (
    <View style={styles.largeHeading}>
      <Text style={[type.pageTitle, { color: theme.text }]} numberOfLines={1}>{title}</Text>
      {subtitle ? (typeof subtitle === 'string' ? <Text style={[type.rowSub, { color: theme.textMuted }]}>{subtitle}</Text> : subtitle) : null}
    </View>
  ) : null
  return (
    <View style={[styles.screen, { backgroundColor: theme.bg }]}>
      {header}
      {scroll ? (
        <ScrollBody onRefresh={onRefresh} onEndReached={onEndReached} bottom={insets.bottom + space.xxl}>
          {heading}
          {linkBanner ? <LinkBanner /> : null}
          {children}
        </ScrollBody>
      ) : (
        <View style={styles.fill}>
          {linkBanner ? <LinkBanner inset /> : null}
          {children}
        </View>
      )}
      <NoticeToast bottom={insets.bottom + 96} />
    </View>
  )
}

// The scrolling body of a screen or a tab: pull to refresh, more rows near the end, and room under
// the last row (bottom) for whatever floats over it. onScroll: how far it is scrolled.
export function ScrollBody({ children, onRefresh, onEndReached, onScroll, bottom }: { children: ReactNode; onRefresh?: () => Promise<void>; onEndReached?: () => void; onScroll?: (offset: number) => void; bottom: number }) {
  const theme = useTheme()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = onRefresh ? async () => {
    setRefreshing(true)
    await onRefresh().finally(() => setRefreshing(false))
  } : undefined
  return (
    <KeyboardAwareScrollView
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={DRAG_DISMISSES_KEYBOARD}
      contentContainerStyle={[styles.body, { paddingBottom: bottom }]}
      onScroll={onEndReached || onScroll ? ({ nativeEvent: { layoutMeasurement, contentOffset, contentSize } }) => {
        onScroll?.(contentOffset.y)
        if (onEndReached && layoutMeasurement.height + contentOffset.y >= contentSize.height - END_REACHED) onEndReached()
      } : undefined}
      scrollEventThrottle={onEndReached || onScroll ? 100 : undefined}
      refreshControl={refresh ? <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={theme.textMuted} colors={[theme.text]} /> : undefined}
    >
      {children}
    </KeyboardAwareScrollView>
  )
}

export function Button({ label, onPress, kind = 'secondary', icon: Icon, disabled = false, busy = false, wide = false, style }: {
  label: string
  onPress: () => void
  // primary: the main action, in the theme colour; brand: only for sending; ghost: a link; danger: destructive.
  kind?: 'primary' | 'secondary' | 'brand' | 'ghost' | 'danger'
  icon?: LucideIcon
  disabled?: boolean
  busy?: boolean
  wide?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const theme = useTheme()
  const background = kind === 'primary' ? theme.primary : kind === 'brand' ? theme.accent : kind === 'ghost' ? 'transparent' : theme.raised
  const color = kind === 'primary' ? theme.primaryText : kind === 'brand' ? theme.accentText : kind === 'danger' ? theme.danger : kind === 'ghost' ? theme.accent : theme.text
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy }}
      disabled={disabled || busy}
      onPress={() => {
        tap()
        onPress()
      }}
      style={({ pressed }) => [styles.button, wide && styles.buttonWide, { backgroundColor: background, opacity: disabled ? 0.45 : pressed ? 0.75 : 1 }, style]}
    >
      {busy ? <ActivityIndicator color={color} /> : (
        <>
          {Icon ? <Icon size={18} color={color} strokeWidth={2} /> : null}
          <Text style={[styles.buttonText, { color }]}>{label}</Text>
        </>
      )}
    </Pressable>
  )
}

// How close to the bottom counts as reaching it: about a screen's worth of rows still to come.
const END_REACHED = 600

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const theme = useTheme()
  return <View style={[styles.card, { backgroundColor: theme.surface }, style]}>{children}</View>
}

// A row's place in its group: rows after the first draw the hairline above them.
const RowIndex = createContext(0)

// Rows in one rounded card, divided by hairlines that start where the text does.
export function ListGroup({ children, title, count, footer, leading, disclosure }: {
  children: ReactNode; title?: string; count?: number; footer?: string; leading?: ReactNode
  disclosure?: { expanded: boolean; onToggle: () => void }
}) {
  const theme = useTheme()
  const rows = (Array.isArray(children) ? children : [children]).flat().filter(Boolean)
  const expanded = disclosure?.expanded ?? true
  const Chevron = expanded ? ChevronDown : ChevronRight
  const heading = title ? <SectionLabel title={title} count={count} leading={leading}
    right={disclosure ? <Chevron size={16} color={theme.text3} /> : undefined} /> : null
  return (
    <View style={styles.group}>
      {heading && disclosure ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} style={styles.sectionToggle}
          onPress={() => { tap(); disclosure.onToggle() }}>
          {heading}
        </Pressable>
      ) : heading}
      {expanded ? (
        <View style={[styles.groupCard, { backgroundColor: theme.surface }]}>
          {/* A row's own key keeps its state with it when the rows reorder. */}
          {rows.map((row, index) => <RowIndex.Provider key={isValidElement(row) && row.key !== null ? row.key : index} value={index}>{row}</RowIndex.Provider>)}
        </View>
      ) : null}
      {expanded && footer ? <Text style={[type.meta, styles.groupFooter, { color: theme.text3 }]}>{footer}</Text> : null}
    </View>
  )
}

// The hairline above a row in a group, from where its text starts (inset) to the right edge.
export function RowDivider({ inset }: { inset: number }) {
  const theme = useTheme()
  const index = useContext(RowIndex)
  if (index === 0) return null
  return <View pointerEvents="none" style={[styles.divider, { left: inset, backgroundColor: theme.border }]} />
}

// icon: a small tile at the left, as setting rows have, in place of a 40pt leading.
export function ListRow({ leading, icon, iconTone = 'plain', title, titleTone, subtitle, subtitleTone, subtitleLines = 1, trailing, onPress, onLongPress, chevron = Boolean(onPress) }: {
  leading?: ReactNode
  icon?: LucideIcon
  iconTone?: 'plain' | 'danger' | 'accent'
  title: string
  titleTone?: 'danger'
  subtitle?: string | null
  subtitleTone?: 'muted' | 'waiting' | 'running' | 'success' | 'danger'
  subtitleLines?: number
  trailing?: ReactNode
  onPress?: () => void
  onLongPress?: () => void
  chevron?: boolean
}) {
  const theme = useTheme()
  const tone = subtitleTone === 'waiting' ? theme.waiting : subtitleTone === 'running' ? theme.running : subtitleTone === 'success' ? theme.success : subtitleTone === 'danger' ? theme.danger : theme.textMuted
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      disabled={!onPress}
      onLongPress={onLongPress}
      onPress={onPress ? () => {
        tap()
        onPress()
      } : undefined}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.press : 'transparent' }]}
    >
      <RowDivider inset={icon ? ROW_TILE_INSET : leading ? ROW_TEXT_INSET : ROW_PADDING} />
      {icon ? <RowTile icon={icon} tone={iconTone} /> : leading ? <View style={styles.rowLeading}>{leading}</View> : null}
      <View style={styles.rowMain}>
        <Text style={[type.rowTitle, { color: titleTone === 'danger' ? theme.danger : theme.text }]} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={[type.rowSub, { color: tone }]} numberOfLines={subtitleLines}>{subtitle}</Text> : null}
      </View>
      {trailing}
      {chevron ? <ChevronRight size={16} color={theme.text3} /> : null}
    </Pressable>
  )
}

function RowTile({ icon: Icon, tone }: { icon: LucideIcon; tone: 'plain' | 'danger' | 'accent' }) {
  const theme = useTheme()
  const color = tone === 'danger' ? theme.danger : tone === 'accent' ? theme.accent : theme.text
  const background = tone === 'danger' ? theme.dangerSoft : tone === 'accent' ? theme.accentSoft : theme.raised
  return <View style={[styles.rowTile, { backgroundColor: background }]}><Icon size={16} color={color} strokeWidth={1.9} /></View>
}

// A chip that only tells (a task's status, an agent's model): not pressable, so not dimmed either.
// head: a value whose end says most (a model's path) is cut from its start instead.
export function Tag({ icon: Icon, leading, label, value, background, small = false, head = false }: { icon?: LucideIcon; leading?: ReactNode; label?: string; value: string; background?: string; small?: boolean; head?: boolean }) {
  const theme = useTheme()
  const text = small ? type.meta : type.caption
  return (
    <View accessible accessibilityLabel={label ? `${label} ${value}` : value} style={[styles.chip, small && styles.chipSmall, styles.tag, { backgroundColor: background ?? theme.raised }]}>
      {Icon ? <Icon size={small ? 13 : 14} color={theme.textMuted} strokeWidth={1.9} /> : leading}
      {head ? (
        <>
          {label ? <Text style={[text, { color: theme.text3 }]}>{label}</Text> : null}
          <Text style={[text, styles.chipText, { color: theme.text }]} numberOfLines={1} ellipsizeMode="head">{value}</Text>
        </>
      ) : (
        <Text style={[text, styles.chipText, { color: theme.text }]} numberOfLines={1}>
          {label ? <Text style={{ color: theme.text3 }}>{label} </Text> : null}
          {value}
        </Text>
      )}
    </View>
  )
}

// A row's side padding, and where its text starts after a leading icon or avatar.
export const ROW_PADDING = 14
const ROW_LEADING = 40
export const ROW_TEXT_INSET = ROW_PADDING + ROW_LEADING + space.md
const ROW_TILE = 28
const ROW_TILE_INSET = ROW_PADDING + ROW_TILE + space.md

// leading: a small mark before the title, such as a status glyph.
export function SectionLabel({ title, count, right, leading }: { title: string; count?: number; right?: ReactNode; leading?: ReactNode }) {
  const theme = useTheme()
  return (
    <View style={styles.sectionLabel}>
      {leading}
      <Text style={[type.sectionLabel, { color: theme.text3 }]}>{count !== undefined ? `${title} · ${count}` : title}</Text>
      <View style={styles.fill} />
      {right}
    </View>
  )
}

export function Muted({ children, center = false }: { children: ReactNode; center?: boolean }) {
  const theme = useTheme()
  return <Text style={[type.secondary, { color: theme.textMuted }, center && styles.center]}>{children}</Text>
}

export function EmptyState({ icon: Icon, image, title, body, action }: { icon: LucideIcon; image?: ImageSourcePropType; title: string; body?: string; action?: ReactNode }) {
  const theme = useTheme()
  return (
    <View style={styles.empty}>
      {image ? <Image source={image} style={styles.emptyImage} /> : <View style={[styles.emptyIcon, { backgroundColor: theme.raised }]}><Icon size={28} color={theme.text} strokeWidth={1.8} /></View>}
      <Text style={[type.navTitle, { color: theme.text }, styles.center]}>{title}</Text>
      {body ? <Text style={[type.rowSub, { color: theme.textMuted }, styles.center]}>{body}</Text> : null}
      {action}
    </View>
  )
}

// An agent's mark on a soft disc; a saved agent's face, frameless, in its place.
export function AgentAvatar({ agent, face = null, size = 40 }: { agent: AgentKind; face?: Face | null; size?: number }) {
  const theme = useTheme()
  if (face) return <MascotFace face={face} size={size} />
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: theme.raised }]}>
      <AgentMark agent={agent} size={size * 0.5} color={theme.text} />
    </View>
  )
}

// iOS silently blocks the local network until it is allowed, so offer the one setting that fixes it.
export function NetworkPermissionHelp({ wide = false }: { wide?: boolean }) {
  const theme = useTheme()
  if (Platform.OS !== 'ios') return null
  return (
    <>
      <Text style={[type.caption, { color: theme.textMuted }]}>{t('networkPermissionHint')}</Text>
      <Button label={t('openSystemSettings')} onPress={() => void Linking.openSettings()} style={wide ? undefined : styles.bannerButton} wide={wide} />
    </>
  )
}

// Where the link to the computer stands, when it is not simply up.
export function LinkBanner({ inset = false }: { inset?: boolean }) {
  const theme = useTheme()
  const status = useSession((s) => s.status)
  const computer = useSession(computerOf)
  if (!computer || status === 'online' || status === 'idle') return null
  const connecting = status === 'connecting'
  const text = connecting ? t('connecting') : status === 'revoked' ? t('revoked') : status === 'disconnected' ? t('disconnected')
    : computer.lastOnlineAt ? t('offlineSince', { when: ago(computer.lastOnlineAt) }) : t('offline')
  return (
    <View style={[styles.banner, inset && styles.bannerInset, { backgroundColor: status === 'revoked' ? theme.dangerSoft : theme.surface }]} accessibilityLiveRegion="polite">
      <View style={styles.bannerHead}>
        {connecting ? <ActivityIndicator size="small" color={theme.textMuted} /> : <CloudOff size={18} color={status === 'revoked' ? theme.danger : theme.textMuted} />}
        <Text style={[type.secondary, styles.bannerTitle, { color: theme.text }]}>{text}</Text>
      </View>
      {status === 'offline' ? (
        <>
          <Text style={[type.caption, { color: theme.textMuted }]}>{t('offlineHint')}</Text>
          <NetworkPermissionHelp />
          <Button label={t('retry')} onPress={() => void connect(computer.key)} style={styles.bannerButton} />
        </>
      ) : status === 'disconnected' ? <Button label={t('reconnect')} onPress={() => void connect(computer.key)} style={styles.bannerButton} />
        : status === 'revoked' ? <Button label={t('rescan')} onPress={() => push({ name: 'pair' })} style={styles.bannerButton} /> : null}
    </View>
  )
}

// bottom: how far above the screen's bottom edge, clear of what floats there.
export function NoticeToast({ bottom }: { bottom: number }) {
  const theme = useTheme()
  const notice = useSession((s) => s.notice)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(dismissNotice, 4_000)
    return () => clearTimeout(timer)
  }, [notice])
  if (!notice) return null
  return (
    <Pressable onPress={dismissNotice} style={[styles.toast, { backgroundColor: theme.inverse, bottom }]} accessibilityLiveRegion="assertive">
      <Text style={[type.rowSub, { color: theme.inverseText }]}>{notice}</Text>
    </Pressable>
  )
}

// A capsule saying what was just done, with one way to take it back; gone after a few seconds.
export function ActionToast({ text, action, onAction, onDone, bottom }: { text: string; action: string; onAction: () => void; onDone: () => void; bottom: number }) {
  const theme = useTheme()
  useEffect(() => {
    const timer = setTimeout(onDone, 5_000)
    return () => clearTimeout(timer)
  }, [onDone])
  return (
    <View style={[styles.actionToast, { backgroundColor: theme.inverse, bottom }]} accessibilityLiveRegion="polite">
      <Text style={[type.rowSub, styles.fill, { color: theme.inverseText }]} numberOfLines={1}>{text}</Text>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={() => { tap(); onAction() }} style={[styles.toastAction, { borderLeftColor: theme.inverseText }]}>
        <Text style={[type.rowSub, styles.toastActionText, { color: theme.inverseText }]}>{action}</Text>
      </Pressable>
    </View>
  )
}

// iOS has no back key to put the keyboard away: there a drag on a page's scrolling content takes it
// down with the finger, as in Messages. Android keeps its back key and drags leave the keyboard be.
export const DRAG_DISMISSES_KEYBOARD = Platform.OS === 'ios' ? 'interactive' as const : 'none' as const

// Whether a docked keyboard covers the navigation bar, whose inset a bar over it then leaves out. A
// floating keyboard (height 0, as Gboard shows with a hardware keyboard) leaves the bar uncovered.
export function useKeyboardCovers(): boolean {
  return useKeyboardState((state) => state.isVisible && state.height > 0)
}

// How much of the window the keyboard covers now; 0 while it is away.
export function useKeyboardHeight(): number {
  return useKeyboardState((state) => state.isVisible ? state.height : 0)
}

// Padded by the keyboard's height as it is now, the content reaching the window's bottom edge. The
// library's KeyboardAvoidingView scales the height an opening set out with instead, so a keyboard
// that grows a toolbar while it opens (WeChat's, on some phones) ends up over what sits at the bottom.
export function KeyboardLift({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { height } = useReanimatedKeyboardAnimation()
  const lift = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -height.value) }))
  return <Animated.View style={[styles.fill, style, lift]}>{children}</Animated.View>
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  center: { textAlign: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.inset, gap: space.md, height: bars.nav },
  barTitle: { flex: 1, gap: 1 },
  barActions: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  largeHeading: { gap: space.xs, paddingBottom: space.xs },
  body: { paddingHorizontal: space.inset, paddingTop: space.sm, gap: space.lg },
  iconButton: { width: 36, height: 36, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  chip: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, borderRadius: radius.pill, paddingHorizontal: 11 },
  chipSmall: { height: 28, paddingHorizontal: 10, gap: 4 },
  chipFixed: { flexShrink: 0 },
  chipText: { flexShrink: 1, fontWeight: '500' },
  segmented: { flexDirection: 'row', alignSelf: 'flex-start', height: 34, padding: 2, borderRadius: radius.tile },
  segmentedWide: { alignSelf: 'stretch', height: 38 },
  segment: { minWidth: 56, paddingHorizontal: 14, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  agentTile: { width: AGENT_TILE, height: AGENT_TILE, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: 44, paddingHorizontal: space.lg, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 },
  buttonWide: { alignSelf: 'stretch' },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  card: { borderRadius: radius.group, padding: space.lg, gap: space.md },
  group: { gap: 6 },
  groupCard: { borderRadius: radius.group, overflow: 'hidden' },
  groupFooter: { paddingHorizontal: space.md },
  divider: { position: 'absolute', top: 0, right: 0, height: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: ROW_PADDING, paddingVertical: space.sm + 2, minHeight: 52 },
  rowLeading: { width: ROW_LEADING, alignItems: 'center' },
  rowTile: { width: ROW_TILE, height: ROW_TILE, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  tag: { maxWidth: '100%' },
  rowMain: { flex: 1, gap: 2 },
  sectionLabel: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.md },
  sectionToggle: { minHeight: 44, justifyContent: 'center' },
  empty: { alignItems: 'center', gap: space.md, paddingVertical: 48, paddingHorizontal: space.xxl },
  emptyImage: { width: 88, height: 88, borderRadius: 22, marginBottom: space.sm },
  emptyIcon: { width: 64, height: 64, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', marginBottom: space.xs },
  avatar: { alignItems: 'center', justifyContent: 'center' },
  banner: { borderRadius: radius.group, padding: space.md, gap: space.sm },
  bannerInset: { marginHorizontal: space.inset, marginBottom: space.sm },
  bannerHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  bannerTitle: { flex: 1, fontWeight: '600' },
  bannerButton: { alignSelf: 'flex-start', minHeight: 36 },
  toast: { position: 'absolute', left: space.inset, right: space.inset, paddingVertical: space.sm + 2, paddingHorizontal: space.lg, borderRadius: radius.pill, alignItems: 'center' },
  actionToast: { position: 'absolute', left: space.inset, right: space.inset, minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: space.lg, paddingRight: space.xs, borderRadius: radius.pill },
  toastAction: { borderLeftWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md, minHeight: 32, justifyContent: 'center' },
  toastActionText: { fontWeight: '600' }
})
