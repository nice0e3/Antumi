import { useId } from 'react'
import type { DanmakuDensity, DanmakuItemSkin, DanmakuPreferences, DanmakuPresentation, DanmakuSizePreset, DanmakuSkinMode } from '../danmaku-preferences'
import { t } from '../i18n'
import { useReducedMotion } from '../reduced-motion'
import type { DanmakuPatch } from './DanmakuSettings'
import { SparkIcon } from './icons'
import { Segmented, SettingsGroup, SettingsRow } from './SettingsControls'

const SWATCH_TEXT: Record<DanmakuItemSkin, string> = {
  glass: 'Glass',
  neon: 'NEON',
  cinema: 'Aa 炫',
  sticker: 'POP!'
}

function SliderRow({ label, description, min, max, step, value, output, onChange }: {
  label: string
  description?: string
  min: number
  max: number
  step: number
  value: number
  output: string
  onChange(value: number): void
}) {
  return (
    <SettingsRow
      label={label}
      description={description}
      control={(labelId) => (
        <span className="danmaku-slider-control">
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            aria-labelledby={labelId}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          <output>{output}</output>
        </span>
      )}
    />
  )
}

// How the lines look and where they run: skin, area, how many, how often, how big.
export function DanmakuDisplaySettings({ prefs, patch, areaLabel }: { prefs: DanmakuPreferences; patch: DanmakuPatch; areaLabel: string }) {
  const skinLabelId = useId()
  const reduced = useReducedMotion()
  const skinCards: readonly { id: DanmakuSkinMode; name: string; desc: string; chips: readonly DanmakuItemSkin[] }[] = [
    { id: 'mixed', name: t('Danmaku.skinMixed'), desc: t('Danmaku.skinMixedDesc'), chips: ['glass', 'neon', 'sticker'] },
    { id: 'glass', name: t('Danmaku.skinGlass'), desc: t('Danmaku.skinGlassDesc'), chips: ['glass'] },
    { id: 'neon', name: t('Danmaku.skinNeon'), desc: t('Danmaku.skinNeonDesc'), chips: ['neon'] },
    { id: 'cinema', name: t('Danmaku.skinCinema'), desc: t('Danmaku.skinCinemaDesc'), chips: ['cinema'] },
    { id: 'sticker', name: t('Danmaku.skinSticker'), desc: t('Danmaku.skinStickerDesc'), chips: ['sticker'] }
  ]

  return (
    <>
      <section className="settings-subsection" aria-labelledby={skinLabelId}>
        <h3 id={skinLabelId} className="settings-subsection-title">
          <SparkIcon />
          {t('Danmaku.skinTitle')}
        </h3>
        <div className="danmaku-skin-grid" role="radiogroup" aria-labelledby={skinLabelId}>
          {skinCards.map((card) => (
            <button
              key={card.id}
              type="button"
              role="radio"
              aria-checked={prefs.skin === card.id}
              className="danmaku-skin-card"
              onClick={() => patch({ skin: card.id })}
            >
              <span className="danmaku-skin-swatch" aria-hidden="true">
                {card.chips.map((chip) => (
                  <span key={chip} className="danmaku-swatch-chip" data-chip={chip}>{SWATCH_TEXT[chip]}</span>
                ))}
              </span>
              <span className="danmaku-skin-name">
                <span>{card.name}</span>
                <span className="danmaku-skin-check" aria-hidden="true">{prefs.skin === card.id ? '✓' : ''}</span>
              </span>
              <span className="danmaku-skin-desc">{card.desc}</span>
            </button>
          ))}
        </div>
      </section>

      <SettingsGroup title={t('Danmaku.layoutGroup')}>
        <SettingsRow
          label={t('Danmaku.presentation')}
          description={reduced && prefs.presentation === 'mixed' ? t('Danmaku.presentationReducedMotion') : t('Danmaku.presentationDescription')}
          control={(labelId) => (
            <Segmented<DanmakuPresentation>
              labelId={labelId}
              value={prefs.presentation}
              options={[
                { value: 'mixed', label: t('Danmaku.presentationMixed') },
                { value: 'scroll', label: t('Danmaku.presentationScroll') },
                { value: 'popup', label: t('Danmaku.presentationPopup') }
              ]}
              onChange={(presentation) => patch({ presentation })}
            />
          )}
        />
        <SliderRow
          label={t('Danmaku.areaPercent')}
          description={t('Danmaku.areaDescription')}
          min={20}
          max={90}
          step={1}
          value={prefs.areaPercent}
          output={areaLabel}
          onChange={(areaPercent) => patch({ areaPercent })}
        />
        <SliderRow
          label={t('Danmaku.maxVisible')}
          description={t('Danmaku.maxVisibleDescription')}
          min={2}
          max={24}
          step={1}
          value={prefs.maxVisible}
          output={t('Danmaku.maxVisibleUnit', { count: prefs.maxVisible })}
          onChange={(maxVisible) => patch({ maxVisible })}
        />
        <SettingsRow
          label={t('Danmaku.density')}
          description={t('Danmaku.densityDescription')}
          control={(labelId) => (
            <Segmented<DanmakuDensity>
              labelId={labelId}
              value={prefs.density}
              options={[
                { value: 'quiet', label: t('Danmaku.densityQuiet') },
                { value: 'medium', label: t('Danmaku.densityMedium') },
                { value: 'lively', label: t('Danmaku.densityLively') },
                { value: 'flood', label: t('Danmaku.densityFlood') }
              ]}
              onChange={(density) => patch({ density })}
            />
          )}
        />
        <SettingsRow
          label={t('Danmaku.sizePreset')}
          description={t('Danmaku.sizePresetDescription')}
          control={(labelId) => (
            <Segmented<DanmakuSizePreset>
              labelId={labelId}
              value={prefs.sizePreset}
              options={[
                { value: 'mixed', label: t('Danmaku.sizeMixed') },
                { value: 'sm', label: t('Danmaku.sizeSm') },
                { value: 'md', label: t('Danmaku.sizeMd') },
                { value: 'lg', label: t('Danmaku.sizeLg') },
                { value: 'xl', label: t('Danmaku.sizeXl') }
              ]}
              onChange={(sizePreset) => patch({ sizePreset })}
            />
          )}
        />
        <SliderRow
          label={t('Danmaku.fontSize')}
          min={12}
          max={28}
          step={1}
          value={prefs.fontSize}
          output={`${prefs.fontSize} px`}
          onChange={(fontSize) => patch({ fontSize })}
        />
        <SliderRow
          label={t('Danmaku.opacity')}
          min={40}
          max={100}
          step={2}
          value={prefs.opacity}
          output={`${prefs.opacity}%`}
          onChange={(opacity) => patch({ opacity })}
        />
        <SliderRow
          label={t('Danmaku.speed')}
          min={60}
          max={170}
          step={10}
          value={prefs.speed}
          output={`${(prefs.speed / 100).toFixed(1)}×`}
          onChange={(speed) => patch({ speed })}
        />
      </SettingsGroup>
    </>
  )
}
