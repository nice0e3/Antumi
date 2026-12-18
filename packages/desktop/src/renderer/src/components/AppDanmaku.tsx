import { lazy, Suspense } from 'react'
import { useCore } from '../core-store'
import { usePreferences } from '../preferences'

const ActiveDanmaku = lazy(() => import('./ActiveDanmaku').then((module) => ({ default: module.ActiveDanmaku })))

// Mounts nothing while danmaku is off or the setup guide runs. Settings only hides it: unmounted,
// it would forget where every task stood and miss what finished meanwhile.
export function AppDanmaku() {
  const enabled = usePreferences((s) => s.danmaku.enabled)
  const settingsOpen = useCore((s) => s.settingsOpen)
  const guiding = usePreferences((s) => s.setup.status === 'active')
  if (!enabled || guiding) return null
  return (
    <Suspense fallback={null}>
      <ActiveDanmaku settingsOpen={settingsOpen} />
    </Suspense>
  )
}
