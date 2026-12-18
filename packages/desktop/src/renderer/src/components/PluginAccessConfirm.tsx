import { accessAdded, isPinnedPluginEntry, type PluginAccessAdded, type PluginApproval, type PluginInfo, type PluginMarketEntry, type PluginInstallSource, type PluginWidenedRefusal, type RpcConnection } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { t } from '../i18n'
import { pluginName } from '../plugin-name'
import { inspectionApproval, marketApproval, updateApproval, withApproval } from '../plugin-approval'
import { PluginAccessList } from './PluginAccessList'

// Installs a package the user picked after showing what it asks for, holding core to that package
// (plugin-approval). Core without plugin-access takes it as before. Null: the user declined, so
// nothing was installed.
export async function installAfterReview(rpc: RpcConnection, source: PluginInstallSource): Promise<PluginInfo | null> {
  if (!rpc.features.includes('plugin-access')) return rpc.call('plugins.install', { source })
  const inspection = await rpc.call('plugins.inspect', { source })
  // A core before approvals does not say what it adds to the installed version: work it out here.
  const installed = rpc.features.includes('plugin-approval') ? null : (await rpc.call('plugins.list', {})).find((plugin) => plugin.id === inspection.id)
  const added = inspection.added ?? (installed ? accessAdded(installed.access, inspection.access) : null)
  const name = pluginName(inspection)
  const confirmed = await askConfirm(added
    ? { title: t('PluginAccess.installNewTitle', { name, version: inspection.version }), message: t('PluginAccess.installNewBody'), confirm: t('PluginAccess.installConfirmAccess'), content: <PluginAccessList access={added} added /> }
    : {
        title: t('PluginAccess.installTitle', { name }),
        message: t('PluginAccess.installBody', { version: inspection.version, code: inspection.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode') }),
        confirm: t('PluginAccess.installConfirm'),
        // A package with code and no list says so; one of data alone has nothing to declare.
        content: <PluginAccessList access={inspection.access ?? (inspection.code ? undefined : { antumi: [], network: [], files: [], processes: [] })} />
      })
  if (!confirmed) return null
  const approval = { ...inspectionApproval(inspection), ...(added ? { added } : {}) }
  return withApproval(inspection.id, approval, (shown, acceptAccess) => rpc.call('plugins.install', { source, ...consent(shown, acceptAccess) }), askWidened(name, 'install', inspection.version))
}

// Registers a directory the author picked, to run from where it is. The access list is shown as for
// any plugin; a later reload asks nothing, the manifest being the author's own. Null: declined.
export async function installDevAfterReview(rpc: RpcConnection, path: string): Promise<PluginInfo | null> {
  const inspection = await rpc.call('plugins.inspectDev', { path })
  const confirmed = await askConfirm({
    title: t('PluginDev.confirmTitle', { name: pluginName(inspection) }),
    message: t('PluginDev.confirmBody', { version: inspection.version, code: inspection.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode'), path }),
    confirm: t('PluginDev.confirm'),
    content: <PluginAccessList access={inspection.access ?? (inspection.code ? undefined : { antumi: [], network: [], files: [], processes: [] })} />
  })
  if (!confirmed) return null
  return rpc.call('plugins.installDev', { path })
}

// Installs what the market lists. A scanned release shows its pinned access list before anything is
// downloaded, and is held to its hash; an unscanned entry has none to show and says so. Null: the
// user declined.
export async function installFromMarket(rpc: RpcConnection, entry: PluginMarketEntry): Promise<PluginInfo | null> {
  const confirmed = await askConfirm(isPinnedPluginEntry(entry)
    ? {
        title: t('PluginAccess.installTitle', { name: entry.name }),
        message: t('PluginMarket.pinnedBody', { version: entry.version, code: entry.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode'), at: entry.scanned.at }),
        confirm: t('PluginAccess.installConfirm'),
        content: <PluginAccessList access={entry.access} />
      }
    : { title: t('PluginAccess.installTitle', { name: entry.name }), message: t('PluginMarket.unpinnedBody'), confirm: t('PluginAccess.installConfirm') })
  if (!confirmed) return null
  const approval = isPinnedPluginEntry(entry) ? marketApproval(entry) : undefined
  return withApproval(entry.id, approval, (shown, acceptAccess) => rpc.call('plugins.installMarket', { id: entry.id, ...consent(shown, acceptAccess) }), askWidened(entry.name, 'install', isPinnedPluginEntry(entry) ? entry.version : ''))
}

function consent(approval: PluginApproval | undefined, acceptAccess: boolean) {
  return { ...(approval ? { approval } : {}), ...(acceptAccess ? { acceptAccess } : {}) }
}

type Kind = 'install' | 'update' | 'switch'
const TITLE = { install: 'PluginAccess.installNewTitle', update: 'PluginAccess.updateTitle', switch: 'PluginAccess.switchTitle' } as const
const BODY = { install: 'PluginAccess.installNewBody', update: 'PluginAccess.updateBody', switch: 'PluginAccess.switchBody' } as const
const CONFIRM = { install: 'PluginAccess.installConfirmAccess', update: 'PluginAccess.updateConfirm', switch: 'PluginAccess.widenedSwitch' } as const

function askAdded(name: string, kind: Kind, version: string, added: PluginAccessAdded): Promise<boolean> {
  return askConfirm({ title: t(TITLE[kind], { name, version }), message: t(BODY[kind]), confirm: t(CONFIRM[kind]), content: <PluginAccessList access={added} added /> })
}

// What core found a version to add beyond what was shown, listed; a core before approvals names
// nothing, and the dialog can only say there is more.
function askWidened(name: string, kind: Kind, version: string): (refusal: PluginWidenedRefusal | null) => Promise<boolean> {
  return (refusal) => refusal
    ? askAdded(name, kind, refusal.version, refusal.added)
    : askConfirm({ title: t('PluginAccess.widenedTitle', { version }), message: t('PluginAccess.widenedBody', { name }), confirm: t(CONFIRM[kind]) })
}

export async function updateAfterReview(rpc: RpcConnection, plugin: PluginInfo): Promise<PluginInfo | null> {
  const update = (approval: PluginApproval | undefined, acceptAccess: boolean) => rpc.call('plugins.update', { id: plugin.id, ...consent(approval, acceptAccess) })
  // Older core neither reports nor asks: the call goes as it always did.
  if (!rpc.features.includes('plugin-access')) return update(undefined, false)
  const name = pluginName(plugin)
  const approval = updateApproval(plugin)
  if (approval?.added && !await askAdded(name, 'update', approval.version, approval.added)) return null
  return withApproval(plugin.id, approval, update, askWidened(name, 'update', plugin.update?.latestVersion ?? ''))
}

export async function rollbackAfterReview(rpc: RpcConnection, plugin: PluginInfo, version: string): Promise<PluginInfo | null> {
  const rollback = (approval: PluginApproval | undefined, acceptAccess: boolean) => rpc.call('plugins.rollback', { id: plugin.id, version, ...consent(approval, acceptAccess) })
  if (!rpc.features.includes('plugin-access')) return rollback(undefined, false)
  const name = pluginName(plugin)
  // The kept version's manifest is core's to read; without that, the dialog cannot say what is added.
  const inspection = rpc.features.includes('plugin-version-inspect') ? await rpc.call('plugins.inspectVersion', { id: plugin.id, version }) : null
  const added = inspection ? inspection.added ?? (rpc.features.includes('plugin-approval') ? null : accessAdded(plugin.access, inspection.access)) : null
  if (added && !await askAdded(name, 'switch', version, added)) return null
  const approval = inspection ? { ...inspectionApproval(inspection), ...(added ? { added } : {}) } : undefined
  return withApproval(plugin.id, approval, rollback, askWidened(name, 'switch', version))
}
