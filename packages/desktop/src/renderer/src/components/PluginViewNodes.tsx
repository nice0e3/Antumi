import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { PluginViewAction, PluginViewIcon, PluginViewShown, PluginViewShownNode, PluginViewTarget, PluginViewTone } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { t } from '../i18n'
import { commandKey, runPluginCommand, usePluginCommandRuns } from '../plugin-command-run'
import { actionCommandArgs } from '../plugin-view-actions'
import { chartLayout, tickLabel, type ChartSeries } from '../plugin-view-chart'
import { formErrors, initialFormValues, type FormValues } from '../plugin-view-form'
import { groupNodes } from '../plugin-view-nodes'
import { viewIcon, viewTone } from '../plugin-view-style'
import { ChatMarkdown } from './ChatMarkdown'
import { ContextMenu, MenuItem } from './ContextMenu'
import { BranchIcon, BugIcon, CheckIcon, ClockIcon, CloseCircleIcon, CommitIcon, DocumentIcon, FolderIcon, InfoIcon, IssueIcon, LinkIcon, MoreIcon, PauseIcon, PersonIcon, PlayIcon, PullRequestIcon, StarIcon, TagIcon, WarningIcon } from './icons'
import { PluginFieldRow } from './PluginFieldRow'
import { Spinner } from './Spinner'
import './plugin-view.css'

// What a view's buttons need to know: whose command they run, with what, and whether they may.
export type PluginViewContext = {
  plugin: string
  // The declared view this tree is; null for a chat card, which belongs to none (and has no forms).
  view: string | null
  target: PluginViewTarget | null
  // In a chat card: tighter, and the tree does not fetch again.
  compact: boolean
  // A plugin no longer installed: the card still reads, its buttons do not run.
  disabled: boolean
  // The plugin asked for the view to be fetched again after an action.
  refresh: (() => void) | null
}

const ViewContext = createContext<PluginViewContext | null>(null)

// The pictures a list item may carry, all the app's own.
const ICONS: Record<PluginViewIcon, () => ReactNode> = {
  check: CheckIcon, cross: CloseCircleIcon, warning: WarningIcon, info: InfoIcon, clock: ClockIcon, play: PlayIcon, pause: PauseIcon,
  branch: BranchIcon, commit: CommitIcon, 'pull-request': PullRequestIcon, issue: IssueIcon, bug: BugIcon, file: DocumentIcon, folder: FolderIcon,
  link: LinkIcon, person: PersonIcon, star: StarIcon, tag: TagIcon
}

// A button's run: confirmation first if the plugin asked for one, then the command with what the
// view is about, then a fetch again if the answer says so.
function useAction() {
  const context = useContext(ViewContext)
  const running = usePluginCommandRuns((state) => state.running)
  const run = async (action: PluginViewAction, values?: FormValues): Promise<boolean> => {
    if (!context || context.disabled) return false
    if (action.confirm && !(await askConfirm({ message: action.confirm, confirm: action.label, danger: viewTone(action.tone) === 'danger' }))) return false
    const result = await runPluginCommand({ pluginId: context.plugin, command: action.command, title: action.label }, actionCommandArgs(action, context.view, values, context.target))
    if (result?.refresh) context.refresh?.()
    return result !== null
  }
  const busy = (action: PluginViewAction) => Boolean(context && running[commandKey(context.plugin, action.command)])
  return { run, busy, disabled: context?.disabled ?? true }
}

function ActionButton({ action, values, primary, onRan }: { action: PluginViewAction; values?: FormValues; primary?: boolean; onRan?: () => void }) {
  const { run, busy, disabled } = useAction()
  const working = busy(action)
  const tone = viewTone(action.tone)
  return <button type="button" className={`button pv-button${primary ? ' primary' : tone === 'danger' ? ' danger' : ''}`} data-tone={tone} disabled={disabled || working} aria-busy={working || undefined}
    onClick={() => { void run(action, values).then((ran) => { if (ran) onRan?.() }) }}>
    {working && <Spinner />}{action.label}
  </button>
}

function ActionMenu({ actions }: { actions: readonly PluginViewAction[] }) {
  const { run, busy, disabled } = useAction()
  const [at, setAt] = useState<{ x: number; y: number; origin: Element } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={trigger} type="button" className="tool-button pv-more" aria-label={t('PluginView.moreActions')} aria-haspopup="menu" aria-expanded={at !== null} disabled={disabled}
      onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setAt({ x: box.right, y: box.bottom, origin: event.currentTarget }) }}><MoreIcon /></button>
    {at && <ContextMenu at={at} align="end" trigger={trigger.current} label={t('PluginView.moreActions')} onClose={() => setAt(null)}>
      {actions.map((action, index) => <MenuItem key={index} label={action.label} danger={viewTone(action.tone) === 'danger'} disabled={busy(action)} onSelect={() => { setAt(null); void run(action) }} />)}
    </ContextMenu>}
  </>
}

function ToneChip({ text, tone }: { text: string; tone: PluginViewTone }) {
  return <span className="pv-chip" data-tone={tone}>{text}</span>
}

function ListNode({ node }: { node: Extract<PluginViewShownNode, { type: 'list' }> }) {
  if (node.items.length === 0) return node.empty ? <p className="pv-empty">{node.empty}</p> : null
  return <ul className="pv-list">
    {node.items.map((item, index) => {
      const icon = viewIcon(item.icon)
      const Icon = icon ? ICONS[icon] : null
      const actions = item.actions ?? []
      return <li key={index} className="pv-item">
        {Icon && <span className="pv-item-icon" data-tone={item.badge ? viewTone(item.badge.tone) : undefined} aria-hidden="true"><Icon /></span>}
        <span className="pv-item-text">
          <span className="pv-item-title">{item.title}</span>
          {item.subtitle && <span className="pv-item-subtitle">{item.subtitle}</span>}
        </span>
        {item.badge && <ToneChip text={item.badge.text} tone={viewTone(item.badge.tone)} />}
        {actions.length > 0 && <span className="pv-item-actions">
          {actions.length > 2 ? <ActionMenu actions={actions} /> : actions.map((action, at) => <ActionButton key={at} action={action} />)}
        </span>}
      </li>
    })}
  </ul>
}

function StatTile({ node }: { node: Extract<PluginViewShownNode, { type: 'stat' }> }) {
  return <div className="pv-stat" data-tone={viewTone(node.tone)}>
    <span className="pv-stat-label">{node.label}</span>
    <span className="pv-stat-value">{node.value}</span>
  </div>
}

function FormNode({ node }: { node: Extract<PluginViewShownNode, { type: 'form' }> }) {
  const ids = useId()
  const { disabled } = useAction()
  const base = initialFormValues(node.fields, node.values)
  // Typed values are kept here until a refresh brings the plugin's own; an edit of a field outlives other changes to the view.
  const [edits, setEdits] = useState<FormValues>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const values = { ...base, ...edits }
  return <form className="pv-form" noValidate onSubmit={(event) => event.preventDefault()}>
    {node.fields.map((field) => <PluginFieldRow key={field.key} field={field} value={values[field.key]} error={errors[field.key]} disabled={disabled} idPrefix={ids}
      onChange={(value) => { setEdits((now) => ({ ...now, [field.key]: value })); setErrors(({ [field.key]: _gone, ...rest }) => rest) }} />)}
    <SubmitButton node={node} values={values} onInvalid={(found) => setErrors(found)} onRan={() => setEdits({})} />
  </form>
}

function SubmitButton({ node, values, onInvalid, onRan }: { node: Extract<PluginViewShownNode, { type: 'form' }>; values: FormValues; onInvalid: (errors: Record<string, string>) => void; onRan: () => void }) {
  const { run, busy, disabled } = useAction()
  const working = busy(node.submit)
  return <div className="pv-form-footer">
    <button type="submit" className="button primary pv-button" disabled={disabled || working} aria-busy={working || undefined}
      onClick={() => {
        const found = formErrors(node.fields, values)
        onInvalid(found)
        if (Object.keys(found).length === 0) void run(node.submit, values).then((ran) => { if (ran) onRan() })
      }}>{working && <Spinner />}{node.submit.label}</button>
  </div>
}

function ProgressNode({ node }: { node: Extract<PluginViewShownNode, { type: 'progress' }> }) {
  const percent = node.value === null ? null : Math.round(node.value * 100)
  return <div className="pv-progress">
    {(node.label || percent !== null) && <div className="pv-progress-head"><span>{node.label}</span>{percent !== null && <span className="pv-progress-value">{percent}%</span>}</div>}
    <div className="pv-progress-track" role="progressbar" aria-label={node.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} data-indeterminate={percent === null || undefined}>
      <span className="pv-progress-bar" style={percent === null ? undefined : { width: `${percent}%` }} />
    </div>
  </div>
}

function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.floor(entry.contentRect.width)) })
    observer.observe(element)
    setWidth(Math.floor(element.getBoundingClientRect().width))
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

// Up to eight series, each its colour from the chart's palette, in the order the plugin gave them.
function ChartNode({ node }: { node: Extract<PluginViewShownNode, { type: 'chart' }> }) {
  const [box, measured] = useWidth()
  const series: ChartSeries[] = node.series
  const width = Math.max(160, measured || 320)
  const height = 150
  const layout = chartLayout(node.kind, series, { width, height, left: 36, right: 8, top: 8, bottom: 22 })
  const empty = series.every((each) => each.points.length === 0)
  return <figure className="pv-chart">
    <div ref={box} className="pv-chart-plot">
      {empty ? <p className="pv-empty">{t('PluginView.noData')}</p> : <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={series.map((each) => each.label).join(', ')}>
        {layout.ticks.map((tick) => <g key={tick.value}>
          <line className="pv-chart-grid" x1={36} x2={width - 8} y1={tick.y} y2={tick.y} />
          <text className="pv-chart-tick" x={30} y={tick.y} textAnchor="end" dominantBaseline="middle">{tickLabel(tick.value)}</text>
        </g>)}
        {layout.labels.map((label) => <text key={`${label.x}:${label.text}`} className="pv-chart-tick" x={label.x} y={height - 6} textAnchor="middle">{label.text}</text>)}
        {layout.bars.map((bar, index) => <rect key={index} className="pv-chart-bar" data-series={bar.series % 8} x={bar.x} y={bar.y} width={bar.width} height={Math.max(bar.height, 1)} rx={2}><title>{bar.label}</title></rect>)}
        {layout.lines.map((line) => <g key={line.series} data-series={line.series % 8}>
          <path className="pv-chart-line" d={line.path} />
          {line.dots.map((dot, index) => <circle key={index} className="pv-chart-dot" cx={dot.x} cy={dot.y} r={2.5}><title>{dot.label}</title></circle>)}
        </g>)}
      </svg>}
    </div>
    {series.length > 1 && <figcaption className="pv-chart-legend">{series.map((each, index) => <span key={index} className="pv-chart-key" data-series={index % 8}>{each.label}</span>)}</figcaption>}
  </figure>
}

function Node({ node }: { node: PluginViewShownNode }) {
  switch (node.type) {
    case 'section': return <section className="pv-section">{node.title && <h3 className="pv-heading">{node.title}</h3>}<Nodes nodes={node.children} /></section>
    case 'list': return <ListNode node={node} />
    case 'detail': return <div className="pv-detail"><ChatMarkdown text={node.markdown} /></div>
    case 'stat': return <div className="pv-stats"><StatTile node={node} /></div>
    case 'form': return <FormNode node={node} />
    case 'actions': return <div className="pv-actions">{node.actions.map((action, index) => <ActionButton key={index} action={action} />)}</div>
    case 'progress': return <ProgressNode node={node} />
    case 'chart': return <ChartNode node={node} />
    // A node of a kind a newer core adds: said quietly, and the rest of the view is drawn as usual.
    case 'unsupported': return <p className="pv-unsupported">{t('PluginView.unsupported')}</p>
  }
}

function Nodes({ nodes }: { nodes: readonly PluginViewShownNode[] }) {
  return <>{groupNodes(nodes).map((group, index) => group.kind === 'stats'
    ? <div key={index} className="pv-stats">{group.stats.map((stat, at) => <StatTile key={at} node={stat} />)}</div>
    : <Node key={index} node={group.node} />)}</>
}

// A tree the way the app draws it: its own components filled with the plugin's text, never the
// plugin's markup, classes, styles or addresses.
export function PluginViewTree({ view, context }: { view: PluginViewShown; context: PluginViewContext }) {
  return <ViewContext.Provider value={context}>
    <div className="pv" data-compact={context.compact || undefined}><Nodes nodes={view.children} /></div>
  </ViewContext.Provider>
}

// What shows while the first tree loads: the shape of one, so the layout does not jump when it comes.
export function PluginViewSkeleton() {
  return <div className="pv pv-skeleton" role="status" aria-label={t('PluginView.loading')}>
    <span className="pv-skeleton-row" data-row="stats" /><span className="pv-skeleton-row" /><span className="pv-skeleton-row" data-row="short" /><span className="pv-skeleton-row" />
  </div>
}
