import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { Folder, X } from 'lucide-react-native'
import { t } from '../i18n'
import { folderName } from '../labels'
import { useTheme } from '../theme'
import { ChoiceList, Sheet } from './sheet'
import { Chip, tap } from './ui'

// 全部 and a project chip over a list, the chip opening the projects to narrow it to; shown only
// when there is a project to pick.
export function ProjectFilter({ projects, project, onChange }: { projects: readonly string[]; project: string | null; onChange: (project: string | null) => void }) {
  const theme = useTheme()
  const [choosing, setChoosing] = useState(false)
  if (projects.length === 0) return null
  // The path only where two share a folder name: it is what tells them apart, and otherwise noise.
  const names = projects.map(folderName)
  const shared = (path: string) => names.filter((name) => name === folderName(path)).length > 1
  return (
    <View style={styles.chips}>
      <Chip value={t('filterAll')} active={project === null} shrink={false} onPress={() => onChange(null)} />
      <Chip icon={project ? Folder : undefined} value={project ? folderName(project) : t('project')} active={project !== null} chevron={project === null}
        onPress={() => setChoosing(true)}
        trailing={project ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t('clearProjectFilter')} hitSlop={10} onPress={() => { tap(); onChange(null) }}>
            <X size={14} color={theme.primaryText} />
          </Pressable>
        ) : undefined} />
      {choosing ? (
        <Sheet title={t('filterByProject')} onClose={() => setChoosing(false)}>
          <ChoiceList choices={projects.map((path) => ({ value: path, label: folderName(path), detail: shared(path) ? path : null }))} current={project}
            onPick={(path) => { onChange(path); setChoosing(false) }} />
        </Sheet>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', alignItems: 'center', gap: 6 }
})
