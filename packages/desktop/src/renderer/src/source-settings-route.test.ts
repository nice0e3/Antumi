import { describe, expect, it } from 'vitest'
import { settingsSectionOf, sourceOfSettingsSection, sourceSearchTerms, SOURCES_SECTION } from './source-settings-route'

describe('source settings route', () => {
  it('addresses a source by its own id and reads the source back', () => {
    expect(settingsSectionOf('jira')).toBe('source-jira')
    expect(sourceOfSettingsSection(settingsSectionOf('acme.tracker'))).toBe('acme.tracker')
  })

  it('reads no source from the page itself or other sections', () => {
    for (const id of [SOURCES_SECTION, 'plugins', 'agents', 'source-', '', null, undefined]) expect(sourceOfSettingsSection(id)).toBeNull()
  })

  it('searches a source by name, id and setting labels', () => {
    const field = { key: 'site', type: 'url' as const, label: 'Site URL', required: true }
    expect(sourceSearchTerms({ name: 'Jira', provider: 'jira', settings: [field] })).toEqual(['Jira', 'jira', 'Site URL'])
  })
})
