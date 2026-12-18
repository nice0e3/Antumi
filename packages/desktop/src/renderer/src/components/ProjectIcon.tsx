import { useState } from 'react'
import { usePreferences } from '../preferences'
import { useProjectIcon } from '../project-icons'
import { useProjectMark } from '../project-marks'
import { FolderIcon } from './icons'

// As the user chose: the project's own icon when it keeps one, else its letters on its colour;
// letters only; or the folder in its colour.
export function ProjectIcon({ path }: { path: string }) {
  const style = usePreferences((state) => state.projectIconStyle)
  const { text, color } = useProjectMark(path)
  const icon = useProjectIcon(path, style === 'auto')
  const [broken, setBroken] = useState<string | null>(null)
  if (style === 'folder') {
    return <span className="project-icon" data-style="folder" data-project-color={color} aria-hidden="true"><FolderIcon /></span>
  }
  if (icon && broken !== icon) {
    return <span className="project-icon" data-image="" aria-hidden="true"><img src={icon} alt="" draggable={false} onError={() => setBroken(icon)} /></span>
  }
  return <span className="project-icon" data-project-color={color} data-wide={Array.from(text).length > 1 || undefined} aria-hidden="true">{text}</span>
}
