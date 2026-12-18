import { DANMAKU_TONES, MAX_DANMAKU_CORPUS_LINES, type DanmakuCorpusInfo, type DanmakuTone } from '@antumi/protocol'
import { t } from '../i18n'
import { SettingsGroup, SettingsRow } from './SettingsControls'

const toneLabel = (tone: DanmakuTone): string =>
  tone === 'roast' ? t('Danmaku.toneRoast') : tone === 'encourage' ? t('Danmaku.toneEncourage') : t('Danmaku.toneCustom')

// The lines a model wrote, kept to play again for free: how many each tone holds of what it may.
export function DanmakuSavedLines({ corpus, busy, onRefresh, onClear }: {
  corpus: DanmakuCorpusInfo | null
  busy: boolean
  onRefresh(): void
  onClear(): void
}) {
  const empty = !corpus || corpus.totalLines === 0
  return (
    <SettingsGroup>
      <SettingsRow
        label={t('Danmaku.corpusSize')}
        description={
          <>
            {empty ? <span>{t('Danmaku.corpusEmpty')}</span> : DANMAKU_TONES.map((tone) => {
              const count = corpus.byTone[tone] ?? 0
              return (
                <div key={tone}>
                  <span>{t('Danmaku.corpusTone', { tone: toneLabel(tone), count, max: MAX_DANMAKU_CORPUS_LINES })}</span>
                  <div className="danmaku-corpus-meter" aria-hidden="true">
                    <div
                      className="danmaku-corpus-meter-fill"
                      data-full={count >= MAX_DANMAKU_CORPUS_LINES ? 'true' : undefined}
                      style={{ width: `${Math.min(100, Math.round((count / MAX_DANMAKU_CORPUS_LINES) * 100))}%` }}
                    />
                  </div>
                </div>
              )
            })}
            {corpus?.dir && <p className="danmaku-corpus-path">{corpus.dir}</p>}
          </>
        }
        control={() => (
          <span className="danmaku-corpus-actions">
            <button type="button" className="button ghost" disabled={busy} onClick={onRefresh}>
              {t('Danmaku.corpusRefresh')}
            </button>
            <button type="button" className="button ghost" disabled={busy || empty} onClick={onClear}>
              {t('Danmaku.corpusClear')}
            </button>
          </span>
        )}
      />
    </SettingsGroup>
  )
}
