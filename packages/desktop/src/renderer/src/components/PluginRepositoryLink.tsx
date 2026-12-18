import { t } from '../i18n'

// A plugin's GitHub repository, opened in the user's browser (main sends web links there).
export function PluginRepositoryLink({ repository }: { repository: string }) {
  return <a className="plugin-repository" href={`https://github.com/${repository}`} target="_blank" rel="noreferrer" data-tooltip={t('PluginSettings.openOnGitHub')}>{repository}</a>
}
