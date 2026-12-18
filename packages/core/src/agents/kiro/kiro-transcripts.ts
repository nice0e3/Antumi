import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileTranscriptSource, type FileTranscriptParser } from '../../file-transcript-source'
import { TranscriptBuilder, transcriptImages } from '../../transcript-builder'
import { array, contentText, json, object, string, timestamp } from '../../transcript-values'
import { kiroHome } from './kiro-cli'

const DEFAULT_TITLE = 'New Session'

function stopState(reason: string): 'completed' | 'interrupted' | 'failed' {
  if (/cancel|interrupt|abort/i.test(reason)) return 'interrupted'
  if (/error|fail|refus/i.test(reason)) return 'failed'
  return 'completed'
}

// Kiro CLI V3 stores local sessions under `$KIRO_HOME/sessions/<workspaceHash>/<sessionId>/`
// with sibling `session.json` metadata and a `messages.jsonl` event log.
export function kiroTranscripts(home: () => string = () => kiroHome()) {
  const parse: FileTranscriptParser = async (lines, file, modifiedAt, attachments) => {
    const sessionDir = path.dirname(file)
    const metaRaw = await readFile(path.join(sessionDir, 'session.json'), 'utf8').catch(() => '')
    const meta = object(json(metaRaw))
    if (string(meta.agentMode) === 'subagent') return null
    const sessionId = string(meta.id) || path.basename(sessionDir)
    const workspacePaths = array(meta.workspacePaths)
    const rootPaths = array(meta.rootPaths)
    const cwd = string(workspacePaths[0]) || string(rootPaths[0]) || string(meta.cwd)
    if (!sessionId || !cwd) return null

    const builder = new TranscriptBuilder()
    for (const [position, line] of lines.entries()) {
      const row = object(json(line))
      const payload = object(row.payload)
      const type = string(payload.type)
      if (!type) continue
      const rowId = string(row.id) || `row:${position}`
      const at = timestamp(row.timestamp ?? payload.timestamp, modifiedAt)

      if (type === 'user') {
        const content = payload.content
        const imageParts = [...array(payload.images), ...(Array.isArray(content) ? content : [])]
        const images = await transcriptImages(imageParts, cwd, attachments, builder, at)
        const text = contentText(content)
        builder.user(rowId, text, at, images)
      } else if (type === 'assistant') {
        const content = payload.content
        if (typeof content === 'string') {
          builder.assistant(rowId, content, at)
        } else if (Array.isArray(content)) {
          for (const [index, rawPart] of content.entries()) {
            const part = object(rawPart)
            const partType = string(part.type)
            const partId = `${rowId}:${index}`
            if (partType === 'thinking' || partType === 'reasoning') {
              builder.assistant(partId, string(part.thinking) || string(part.text), at, true)
            } else if (partType === 'tool_use' || partType === 'tool_call') {
              const callId = string(part.id) || string(part.toolUseId) || string(part.toolCallId) || partId
              builder.tool(callId, string(part.name) || 'tool', part.input ?? part.args, null, at, 'pending')
            } else if (partType === 'text' || !partType) {
              builder.assistant(partId, string(part.text) || string(part.content), at)
            }
          }
        } else {
          const text = contentText(content)
          if (text) builder.assistant(rowId, text, at)
        }
      } else if (type === 'reasoning' || type === 'thinking') {
        builder.assistant(rowId, string(payload.thinking) || string(payload.text) || contentText(payload.content), at, true)
      } else if (type === 'tool_use' || type === 'tool_call') {
        const callId = string(payload.toolUseId) || string(payload.toolCallId) || string(payload.id) || rowId
        builder.tool(callId, string(payload.name) || 'tool', payload.input ?? payload.args, null, at, 'pending')
      } else if (type === 'tool_result') {
        const callId = string(payload.toolUseId) || string(payload.toolCallId) || string(payload.id)
        if (!callId) continue
        const output = payload.content ?? payload.output ?? payload.result
        const failed = payload.isError === true || /error|fail/i.test(string(payload.status))
        const images = await transcriptImages(output, cwd, attachments, builder, at)
        builder.result(callId, Array.isArray(output) ? contentText(output) : output, at, failed, images)
      } else if (type === 'turn_end') {
        builder.finish(stopState(string(payload.stopReason) || string(payload.status)))
      }
    }

    const rawTitle = string(meta.title).trim()
    const named = Boolean(rawTitle) && rawTitle !== DEFAULT_TITLE
    return {
      sessionId,
      cwd,
      ...(named ? { title: rawTitle } : {}),
      named,
      startedAt: timestamp(meta.createdAt, modifiedAt),
      nativeSessionId: sessionId,
      transcript: builder.build()
    }
  }

  return fileTranscriptSource(
    () => path.join(home(), 'sessions'),
    (name) => name === 'messages.jsonl',
    parse,
    undefined,
    (file) => [path.join(path.dirname(file), 'session.json')]
  )
}
