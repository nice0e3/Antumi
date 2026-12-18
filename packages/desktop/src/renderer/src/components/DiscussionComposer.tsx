import { useCallback, useImperativeHandle, useRef, type Ref, type SetStateAction } from 'react'
import { checkDiscussionMention, checkNewDiscussionTopic, stepwise, type Discussion, type DiscussionMember } from '@antumi/protocol'
import { useCore, useDiscussionTopicsSupported } from '../core-store'
import { discussionComposerDraft, EMPTY_DISCUSSION_DRAFT, saveDiscussionComposerDraft, sendDiscussionDraft, uploadDiscussionDraft, useDiscussionComposer, type DiscussionComposerDraft } from '../discussion-composer-drafts'
import { mentionedMembers, newDiscussionTopic, postToDiscussion } from '../discussions'
import { localized, t, tr } from '../i18n'
import { useShortcutHint } from '../keyboard-shortcuts'
import { useVoiceInput } from '../voice/use-voice-input'
import { sendsMessage } from './ChatComposer'
import { useDiscussionAttachments } from './DiscussionAttachments'
import { useDiscussionMentionMenu } from './DiscussionMentions'
import { EnterIcon } from './icons'
import { VoiceErrorNotice, VoiceInputButton, VoicePreviewBar } from './VoiceInputButton'

// What the composer's next send is: more on the topic now discussed, or a new one.
const SEND_MODES = localized(() => ([
  { topic: false, label: t('DiscussionView.continueDiscussion'), hint: t('DiscussionView.addThoughtsOrQuestionsToTheCurrentTopic') },
  { topic: true, label: t('DiscussionView.newTopic'), hint: t('DiscussionView.startANewTopicWithIndependentAnswersDiscussion') }
] as const))

const EMPTY_MEMBERS: readonly DiscussionMember[] = []

export type DiscussionComposerHandle = {
  mention: (member: DiscussionMember) => void
}

// Isolated from DiscussionViewBody so draft keystrokes never re-render the post history.
export function DiscussionComposer({ id, discussion, archived, busy, onBeforeSend, ref }: {
  id: string
  discussion: Discussion
  archived: boolean
  busy: boolean
  onBeforeSend: () => void
  ref?: Ref<DiscussionComposerHandle>
}) {
  const sendLabel = useShortcutHint('send-message', t('ChatComposer.send'))
  const draft = useDiscussionComposer((state) => state.drafts.get(id) ?? EMPTY_DISCUSSION_DRAFT)
  const uploading = useDiscussionComposer((state) => state.uploading.has(id))
  const { text, asTopic } = draft
  const updateDraft = useCallback(<Field extends keyof DiscussionComposerDraft>(
    field: Field,
    change: SetStateAction<DiscussionComposerDraft[Field]>
  ) => {
    if (!useCore.getState().discussions[id]) return
    const current = discussionComposerDraft(id)
    saveDiscussionComposerDraft(id, { ...current, [field]: typeof change === 'function' ? change(current[field]) : change })
  }, [id])
  const setText = useCallback((change: SetStateAction<string>) => updateDraft('text', change), [updateDraft])
  const setImages = useCallback((change: SetStateAction<DiscussionComposerDraft['images']>) => updateDraft('images', change), [updateDraft])
  const setFiles = useCallback((change: SetStateAction<DiscussionComposerDraft['files']>) => updateDraft('files', change), [updateDraft])
  const upload = useCallback((run: () => Promise<void>) => uploadDiscussionDraft(id, run), [id])
  const input = useRef<HTMLTextAreaElement>(null)
  const topicsSupported = useDiscussionTopicsSupported()
  // A free chat answers every post as it stands: there is no topic to move on to.
  const free = discussion.format === 'free'
  const steps = stepwise(discussion.format)
  const sendAsTopic = asTopic && topicsSupported && !steps && !free
  const mentionMenu = useDiscussionMentionMenu({ text, setText, members: sendAsTopic ? EMPTY_MEMBERS : discussion.members, input })
  const voice = useVoiceInput({ textarea: input, setText, disabled: archived || busy, hidden: archived, resetKey: id })
  const attachments = useDiscussionAttachments(busy || archived, {
    images: draft.images,
    files: draft.files,
    setImages,
    setFiles,
    uploading,
    upload
  })

  useImperativeHandle(ref, () => ({
    mention(member: DiscussionMember) {
      const tag = `@${member.name} `
      setText((current) => (current.includes(`@${member.name}`) ? current : `${tag}${current}`))
      input.current?.focus()
    }
  }), [setText])

  const mentions = sendAsTopic ? [] : mentionedMembers(text, discussion.members)
  const busyNamed = discussion.members.filter((member) => mentions.includes(member.id) && member.status !== 'idle')
  const topicBlocked = checkNewDiscussionTopic(discussion) !== null
  const review = discussion.format === 'review'
  const research = discussion.format === 'research'
  // In a review names wait until nothing is out, so no reviewer sees another's review.
  const mentionBlocked = mentions.length > 0 && checkDiscussionMention(discussion) !== null
  const canSend = !archived && !busy && !voice.active && !attachments.waiting && (!attachments.hasAttachments || attachments.enabled)
    && (text.trim() !== '' || attachments.hasAttachments) && busyNamed.length === 0 && !mentionBlocked && !(sendAsTopic && topicBlocked)

  const send = async () => {
    if (!canSend) return
    onBeforeSend()
    const said = text.trim()
    await sendDiscussionDraft(id, draft, () => sendAsTopic
      ? newDiscussionTopic(id, said, attachments.value)
      : postToDiscussion(id, said, mentions, attachments.value))
  }

  return (
    <div className="chat-input-card" data-working={busy || undefined} hidden={archived} {...attachments.handlers}>
      {mentionMenu.menu}
      {attachments.preview}
      <textarea
        ref={input}
        className="chat-input"
        rows={2}
        value={text}
        aria-label={t('DiscussionView.posts')}
        placeholder={free
          ? t('DiscussionView.freeComposer')
          : review
          ? discussion.state === 'done' || discussion.state === 'paused' ? t('DiscussionView.reviewComposerStopped') : t('DiscussionView.reviewComposerRunning')
          : research
          ? discussion.state === 'done' || discussion.state === 'paused' ? t('DiscussionView.researchComposerStopped') : t('DiscussionView.researchComposerRunning')
          : sendAsTopic
          ? t('DiscussionView.writeANewTopicIndependentAnswersUpTo', { value1: discussion.maxRounds })
          : discussion.state === 'done' || discussion.state === 'paused'
          ? t('DiscussionView.addThoughtsOrQuestionsForAnotherRoundMember')
          : t('DiscussionView.addANoteForEveryoneToSeeNext')}
        {...mentionMenu.inputProps}
        onChange={(event) => {
          setText(event.target.value)
          mentionMenu.track(event.target)
        }}
        onKeyDown={(event) => {
          if (voice.onKeyDown(event) || mentionMenu.onKeyDown(event)) return
          if (!sendsMessage(event)) return
          event.preventDefault()
          void send()
        }}
      />
      <VoicePreviewBar voice={voice} />
      <VoiceErrorNotice voice={voice} />
      <div className="chat-options">
        {attachments.picker}
        {topicsSupported && !steps && !free && (
          <div className="segmented discussion-send-mode" role="radiogroup" aria-label={t('DiscussionView.sentMessages')}>
            {SEND_MODES.map(({ topic, label, hint }) => {
              const blocked = topic && topicBlocked && !sendAsTopic
              return (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={sendAsTopic === topic}
                  aria-disabled={blocked || undefined}
                  disabled={busy}
                  data-tooltip={blocked ? t('DiscussionView.membersAreStillSpeakingPauseOrWaitUntil') : hint}
                  onClick={() => {
                    if (blocked) return
                    updateDraft('asTopic', topic)
                    input.current?.focus()
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>
        )}
        {sendAsTopic && topicBlocked && <span className="chat-options-note muted">{t('DiscussionView.membersAreStillSpeakingPauseOrWaitUntil_917')}</span>}
        {mentionBlocked && <span className="chat-options-note muted">{t('DiscussionView.namesWaitForTheReview')}</span>}
        {busyNamed.length > 0 && <span className="chat-options-note muted">{tr('DiscussionView.isStillSpeakingWaitBeforeAskingAgain', { value1: busyNamed.map((member) => member.name).join('、') })}</span>}
        <span className="chat-dock-spacer" />
        <VoiceInputButton voice={voice} />
        <button type="button" className="chat-input-button" aria-label={sendLabel} data-tooltip={sendLabel} data-tooltip-side="top-end" disabled={!canSend} onClick={() => void send()}>
          <EnterIcon />
        </button>
      </div>
    </div>
  )
}
