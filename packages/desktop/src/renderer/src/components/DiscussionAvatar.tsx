import type { Discussion } from '@antumi/protocol'
import { getLocale, t } from '../i18n'
import { DiscussionMemberMark } from './DiscussionMemberMark'

const MOST_FACES = 9

// Faces in rows, as a chat app tiles a group's picture: two or three across, the bottom rows full,
// what is left over centred on top (3 → one over two, 5 → two over three).
export function avatarRows<T>(members: readonly T[]): T[][] {
  const faces = members.slice(0, MOST_FACES)
  const across = faces.length <= 1 ? 1 : faces.length <= 4 ? 2 : 3
  const top = faces.length % across
  const rows = top > 0 ? [faces.slice(0, top)] : []
  for (let at = top; at < faces.length; at += across) rows.push(faces.slice(at, at + across))
  return rows
}

// Up to this many, the faces are drawn larger and overlapping rather than tiled.
const MOST_STACKED = 3

// A group chat's picture: a few members' faces large and overlapping, more of them tiled in rows.
export function DiscussionAvatar({ discussion }: { discussion: Pick<Discussion, 'members'> }) {
  const names = new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(discussion.members.map((member) => member.name))
  const label = { role: 'img', 'aria-label': t('PinnedDiscussionSection.members', { names }), title: names }
  const face = (member: Discussion['members'][number], at?: number) =>
    <span key={member.id} className="discussion-avatar-face" data-at={at}><DiscussionMemberMark member={member} /></span>
  if (discussion.members.length <= MOST_STACKED) {
    return <span className="discussion-avatar" data-stack={discussion.members.length} {...label}>{discussion.members.map((member, at) => face(member, at))}</span>
  }
  const rows = avatarRows(discussion.members)
  const across = Math.max(rows.length, ...rows.map((row) => row.length))
  return <span className="discussion-avatar" data-across={across} {...label}>
    {rows.map((row, index) => <span key={index} className="discussion-avatar-row">{row.map((member) => face(member))}</span>)}
  </span>
}
