import { useState } from 'react'
import { RpcError, type PetConflictStrategy, type PetImportResult, type PetLocalScanCandidate } from '@antumi/protocol'
import { canPickPet, pickPet } from '../desktop-bridge'
import { getLocale, t } from '../i18n'
import { importLocalPet, isLatestPetSelectionIntent, nextPetSelectionIntent, scanLocalPets } from '../pet-library'
import { setPreference } from '../preferences'
import { formatBadgeLabel } from './PetDetailModal'
import { DownloadIcon, FolderIcon, SearchIcon } from './icons'

export function describePetImportError(error: unknown): string {
  if (error instanceof RpcError) {
    switch (error.reason) {
      case 'pet-invalid-format': return t('Pet.importErrorFormat')
      case 'pet-missing-files': return t('Pet.importErrorMissing')
      case 'pet-invalid-image': return t('Pet.importErrorImage')
      case 'pet-invalid-zip': return t('Pet.importErrorZip')
      case 'pet-too-large': return t('Pet.importErrorTooLarge')
      case 'pet-limit-reached': return t('Pet.importErrorLimit')
      case 'pet-conflict': return error.message || t('Pet.importErrorFormat')
      default: return t('Pet.importErrorGeneric', { reason: error.message || error.reason })
    }
  }
  return t('Pet.importErrorGeneric', { reason: error instanceof Error ? error.message : String(error) })
}

type PendingConflict = {
  sourcePath: string
  source: 'local' | 'codex'
  conflictId: string
}

export function PetLocalImportPanel({ ecosystemSupported, onImported }: {
  ecosystemSupported: boolean
  onImported?: (result: PetImportResult) => void
}) {
  const [scanning, setScanning] = useState(false)
  const [scannedOnce, setScannedOnce] = useState(false)
  const [candidates, setCandidates] = useState<PetLocalScanCandidate[]>([])
  const [importingKey, setImportingKey] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null)

  const canPick = canPickPet()

  const runImport = async (
    sourcePath: string,
    conflict: PetConflictStrategy,
    source: 'local' | 'codex',
    key: string,
    knownConflictId?: string
  ) => {
    const token = nextPetSelectionIntent()
    setImportingKey(key)
    setError(null)
    setNotice(null)
    setPendingConflict(null)
    try {
      const result = await importLocalPet(sourcePath, conflict, source)
      if (isLatestPetSelectionIntent(token)) setPreference('petStyle', result.pet.id)
      onImported?.(result)
      const localizedName = getLocale() === 'en' ? result.pet.name.en : result.pet.name.zh
      setNotice(
        result.renamedFrom
          ? t('Pet.importSuccessRenamed', { id: result.pet.id })
          : t('Pet.importSuccess', { name: localizedName || result.pet.id })
      )
      if (scannedOnce) {
        const refreshed = await scanLocalPets().catch(() => null)
        if (refreshed) setCandidates(refreshed)
      }
    } catch (caught) {
      if (caught instanceof RpcError && caught.reason === 'pet-conflict') {
        const match = /^Pet ([a-z0-9-]+)\b/i.exec(caught.message)
        setPendingConflict({
          sourcePath,
          source,
          conflictId: knownConflictId ?? match?.[1] ?? 'pet'
        })
      } else {
        setError(describePetImportError(caught))
      }
    } finally {
      setImportingKey(null)
    }
  }

  const handlePick = async (kind: 'zip' | 'directory') => {
    setError(null)
    setNotice(null)
    const chosen = await pickPet(kind).catch(() => null)
    if (!chosen) return
    await runImport(chosen, 'reject', 'local', kind)
  }

  const handleScan = async () => {
    setScanning(true)
    setError(null)
    setNotice(null)
    setPendingConflict(null)
    try {
      const found = await scanLocalPets()
      setCandidates(found)
      setScannedOnce(true)
    } catch (caught) {
      setError(describePetImportError(caught))
    } finally {
      setScanning(false)
    }
  }

  if (!ecosystemSupported) {
    return <p className="settings-note">{t('Pet.ecosystemUnavailable')}</p>
  }

  return (
    <div className="pet-import-panel">
      <div className="pet-import-header">
        <div className="pet-import-copy">
          <h4 className="pet-import-title">{t('Pet.importTitle')}</h4>
          <p className="pet-import-desc">{t('Pet.importDescription')}</p>
        </div>
        <div className="pet-import-buttons">
          {canPick && (
            <>
              <button
                type="button"
                className="button"
                disabled={importingKey !== null}
                onClick={() => void handlePick('zip')}
              >
                <DownloadIcon />
                {t('Pet.importZip')}
              </button>
              <button
                type="button"
                className="button"
                disabled={importingKey !== null}
                onClick={() => void handlePick('directory')}
              >
                <FolderIcon />
                {t('Pet.importFolder')}
              </button>
            </>
          )}
          <button
            type="button"
            className="button"
            disabled={scanning || importingKey !== null}
            onClick={() => void handleScan()}
          >
            <SearchIcon />
            {scanning ? t('Pet.scanningCodex') : t('Pet.scanCodex')}
          </button>
        </div>
      </div>

      {pendingConflict && (
        <div className="pet-conflict-banner" role="alert">
          <p>
            {pendingConflict.conflictId === 'clay'
              ? t('Pet.importBuiltinProtected')
              : t('Pet.importConflictPrompt', { id: pendingConflict.conflictId })}
          </p>
          <div className="pet-conflict-actions">
            {pendingConflict.conflictId !== 'clay' && (
              <button
                type="button"
                className="button"
                disabled={importingKey !== null}
                onClick={() => void runImport(pendingConflict.sourcePath, 'replace', pendingConflict.source, 'conflict-replace')}
              >
                {t('Pet.reimportReplace')}
              </button>
            )}
            <button
              type="button"
              className="button primary"
              disabled={importingKey !== null}
              onClick={() => void runImport(pendingConflict.sourcePath, 'rename', pendingConflict.source, 'conflict-rename')}
            >
              {t('Pet.importAsCopy')}
            </button>
            <button
              type="button"
              className="button ghost"
              onClick={() => setPendingConflict(null)}
            >
              {t('Pet.previewClose')}
            </button>
          </div>
        </div>
      )}

      {notice && <p className="pet-import-notice" role="status">{notice}</p>}
      {error && <p className="pet-style-error" role="alert">{error}</p>}

      {scannedOnce && (
        <div className="pet-scan-results">
          {candidates.length === 0 ? (
            <p className="settings-note">{t('Pet.scanEmpty')}</p>
          ) : (
            <>
              <div className="pet-scan-summary">{t('Pet.scanFoundCount', { count: candidates.length })}</div>
              <div className="pet-scan-list">
                {candidates.map((candidate) => {
                  const busy = importingKey === candidate.sourcePath
                  const isClayConflict = candidate.conflictId === 'clay'
                  return (
                    <div key={candidate.sourcePath} className="pet-scan-row">
                      <div className="pet-scan-info">
                        <div className="pet-scan-name-row">
                          <span className="pet-scan-name">{candidate.name}</span>
                          <span className="pet-badge">{formatBadgeLabel(candidate.format, candidate.spriteVersion)}</span>
                          <span className="pet-badge">{candidate.rawId}</span>
                          {candidate.alreadyInstalled && <span className="pet-badge">{t('Pet.communityInstalled')}</span>}
                        </div>
                        {candidate.description && <p className="pet-scan-desc">{candidate.description}</p>}
                        <span className="pet-scan-path">{candidate.sourcePath}</span>
                      </div>
                      <div className="pet-scan-actions">
                        {candidate.alreadyInstalled || candidate.conflictId ? (
                          <>
                            {!isClayConflict && (
                              <button
                                type="button"
                                className="button ghost"
                                disabled={importingKey !== null}
                                onClick={() => void runImport(candidate.sourcePath, 'replace', 'codex', candidate.sourcePath)}
                              >
                                {busy ? t('Pet.importing') : t('Pet.reimportReplace')}
                              </button>
                            )}
                            <button
                              type="button"
                              className="button"
                              disabled={importingKey !== null}
                              onClick={() => void runImport(candidate.sourcePath, 'rename', 'codex', candidate.sourcePath)}
                            >
                              {busy ? t('Pet.importing') : t('Pet.importAsCopy')}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="button primary"
                            disabled={importingKey !== null}
                            onClick={() => void runImport(candidate.sourcePath, 'reject', 'codex', candidate.sourcePath, candidate.id)}
                          >
                            {busy ? t('Pet.importing') : t('Pet.importOneClick')}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
