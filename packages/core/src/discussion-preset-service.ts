import { ZodError } from 'zod'
import {
  discussionPresetFieldsFrom,
  DiscussionPresetFields,
  type Discussion,
  type DiscussionPreset
} from '@antumi/protocol'
import type { DiscussionPresetStore } from './discussion-preset-store'
import { Rejection } from './rejection'

function toPresetRejection(error: unknown): Rejection {
  if (error instanceof Rejection) return error
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    const reason: unknown = issue?.code === 'custom' ? issue.params?.reason : undefined
    if (typeof reason === 'string') return new Rejection(reason, issue?.message)
    return new Rejection('discussion-preset-invalid', issue?.message ?? '群聊配置无效')
  }
  return new Rejection('discussion-preset-invalid', error instanceof Error ? error.message : String(error))
}

export class DiscussionPresetService {
  constructor(
    private readonly store: DiscussionPresetStore,
    private readonly getDiscussion: (id: string) => Discussion,
    private readonly changed: (presets: DiscussionPreset[]) => void = () => {}
  ) {}

  list(): DiscussionPreset[] {
    return this.store.list()
  }

  save(fields: DiscussionPresetFields, id?: string, options: { createWithId?: boolean } = {}): DiscussionPreset {
    let parsed: DiscussionPresetFields
    try {
      parsed = DiscussionPresetFields.parse(fields)
    } catch (error) {
      throw toPresetRejection(error)
    }
    if (this.store.findByName(parsed.name, id)) {
      throw new Rejection('discussion-preset-name-taken', '已有同名群聊配置')
    }
    const preset = this.store.save(parsed, id, options)
    this.changed(this.store.list())
    return preset
  }

  saveFromDiscussion(discussionId: string, name: string, description = ''): DiscussionPreset {
    const discussion = this.getDiscussion(discussionId)
    let fields: DiscussionPresetFields
    try {
      fields = discussionPresetFieldsFrom(discussion, name, description)
    } catch (error) {
      throw toPresetRejection(error)
    }
    return this.save(fields)
  }

  delete(id: string): void {
    this.store.delete(id)
    this.changed(this.store.list())
  }
}
