import { z } from 'zod'
import {
  DEFAULT_DISCUSSION_REQUIREMENTS,
  DEFAULT_DISCUSSION_ROUNDS,
  DiscussionFormat,
  DiscussionMemberFields,
  MAX_DISCUSSION_MEMBERS,
  MAX_DISCUSSION_REQUIREMENTS,
  MAX_DISCUSSION_ROUNDS,
  MIN_DISCUSSION_MEMBERS,
  type Discussion
} from './discussion'

export const DiscussionPresetName = z.string().trim().min(1).max(200)
export type DiscussionPresetName = z.infer<typeof DiscussionPresetName>

export const DiscussionPresetFields = z.object({
  name: DiscussionPresetName,
  description: z.string().trim().max(2000).default(''),
  members: z.array(DiscussionMemberFields).min(MIN_DISCUSSION_MEMBERS).max(MAX_DISCUSSION_MEMBERS),
  chair: z.number().int().nonnegative(),
  format: DiscussionFormat.default('roundtable'),
  maxRounds: z.number().int().min(1).max(MAX_DISCUSSION_ROUNDS).default(DEFAULT_DISCUSSION_ROUNDS),
  anonymous: z.boolean().default(false),
  requirements: z.string().trim().max(MAX_DISCUSSION_REQUIREMENTS).default(DEFAULT_DISCUSSION_REQUIREMENTS)
}).superRefine((fields, ctx) => {
  if (fields.chair >= fields.members.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['chair'],
      message: 'the chair must be one of the members',
      params: { reason: 'discussion-preset-chair-invalid' }
    })
  }
})
export type DiscussionPresetFields = z.input<typeof DiscussionPresetFields>

export const DiscussionPreset = DiscussionPresetFields.safeExtend({
  id: z.string().uuid(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type DiscussionPreset = z.infer<typeof DiscussionPreset>

// Copies only reusable discussion settings from a running or historical group chat; topic,
// projectPaths, attachments, posts, formerMembers and runtime state stay on the instance.
export function discussionPresetFieldsFrom(
  discussion: Pick<Discussion, 'members' | 'chairId' | 'format' | 'maxRounds' | 'anonymous' | 'requirements'>,
  name: string,
  description = ''
): z.output<typeof DiscussionPresetFields> {
  const chairIndex = discussion.members.findIndex((member) => member.id === discussion.chairId)
  return DiscussionPresetFields.parse({
    name,
    description,
    members: discussion.members.map((member) => ({
      ...(member.profileId ? { profileId: member.profileId } : {}),
      agent: member.agent,
      ...(member.modelProvider ? { modelProvider: member.modelProvider } : {}),
      ...(member.model?.trim() ? { model: member.model.trim() } : {}),
      ...(member.effort?.trim() ? { effort: member.effort.trim() } : {}),
      ...(member.permissionMode ? { permissionMode: member.permissionMode } : {}),
      name: member.name.trim(),
      role: member.role.trim()
    })),
    chair: Math.max(0, chairIndex),
    format: discussion.format ?? 'roundtable',
    maxRounds: discussion.maxRounds,
    anonymous: discussion.anonymous,
    requirements: discussion.requirements ?? DEFAULT_DISCUSSION_REQUIREMENTS
  })
}
