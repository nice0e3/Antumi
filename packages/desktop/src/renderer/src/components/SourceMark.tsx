import type { ReactElement } from 'react'
import { useCore } from '../core-store'
import { SourceIcon } from './icons'
import { PluginIconMark } from './PluginIconMark'

// A task source by the icon its plugin declares, else by Antumi's own mark for that provider, else
// by the fallback: the same mark wherever the source shows.
export function SourceMark({ provider, fallback }: { provider: string; fallback?: () => ReactElement }) {
  const icon = useCore((s) => s.plugins?.find((plugin) => plugin.enabled && plugin.sources.some((source) => source.id === provider))?.icon)
  return icon ? <PluginIconMark icon={icon} /> : <SourceIcon provider={provider} fallback={fallback} />
}
