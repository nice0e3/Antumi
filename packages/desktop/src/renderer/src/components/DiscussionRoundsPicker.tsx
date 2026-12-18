import { MAX_DISCUSSION_ROUNDS, type DiscussionFormat } from '@antumi/protocol'
import { t, tr } from '../i18n'
import { ChatPicker } from './ChatPicker'

// A review counts revisions rather than rounds; research runs in fixed steps and a free chat in
// none, with none to pick. `compact`: the count alone on the button, as a pill among the new page's
// settings, with when it ends early in its tooltip.
export function DiscussionRoundsPicker({ format, value, placement, disabled, compact = false, onChange }: {
  format: DiscussionFormat
  value: number
  placement: 'above' | 'below'
  disabled: boolean
  compact?: boolean
  onChange: (rounds: number) => void
}) {
  if (format === 'research' || format === 'free') return null
  const reviewing = format === 'review'
  const counts = Array.from({ length: MAX_DISCUSSION_ROUNDS }, (_, index) => index + 1)
  if (compact) {
    return (
      <ChatPicker
        label={t('DiscussionDraft.maximumRounds')}
        value={String(value)}
        placeholder={t(reviewing ? 'DiscussionDraft.upToRevisionCount' : 'DiscussionDraft.upToRounds', { rounds: value })}
        placement={placement}
        disabled={disabled}
        title={t(reviewing ? 'DiscussionDraft.revisionsEarlyEnd' : 'DiscussionDraft.roundsEarlyEnd')}
        options={counts.map((count) => ({ value: String(count), label: t(reviewing ? 'DiscussionDraft.upToRevisionCount' : 'DiscussionDraft.upToRounds', { rounds: count }) }))}
        onChange={(next) => onChange(Number(next))}
      />
    )
  }
  return (
    <span className="discussion-draft-rounds">{tr(reviewing ? 'DiscussionDraft.upToRevisions' : 'DiscussionDraft.upToSummarizeEarlyWhenPositionsRemainUnchanged', { value1: <ChatPicker
      label={t('DiscussionDraft.maximumRounds')}
      value={String(value)}
      placeholder={t('DiscussionDraft.rounds', { rounds: value })}
      placement={placement}
      disabled={disabled}
      options={counts.map((count) => ({ value: String(count), label: reviewing ? t('DiscussionDraft.revisions', { value1: count }) : t('DiscussionDraft.rounds_823', { value1: count }) }))}
      onChange={(next) => onChange(Number(next))}
    /> })}</span>
  )
}
