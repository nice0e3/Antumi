import { randomUUID } from 'node:crypto'
import type { AgentPreviewRef } from '@antumi/protocol'
import { AGENT_PREVIEW_SCHEME } from '../shared/agent-preview'

// A distinct origin lets each sandbox load only assets checked against its own conversation.
export class AgentPreviewPages {
  private readonly pages = new Map<string, AgentPreviewRef & { owner: number }>()

  create(owner: number, reference: AgentPreviewRef): string {
    const host = randomUUID()
    this.pages.set(host, { ...reference, owner })
    return host
  }

  remove(owner: number, host?: string): void {
    if (host !== undefined) {
      if (this.pages.get(host)?.owner === owner) this.pages.delete(host)
      return
    }
    for (const [key, page] of this.pages) if (page.owner === owner) this.pages.delete(key)
  }

  async serve(request: Request, read: (reference: AgentPreviewRef, resource: string, origin: string) => Promise<Response>): Promise<Response> {
    try {
      const url = new URL(request.url)
      const page = this.pages.get(url.hostname)
      if (page && request.method === 'GET' && !url.port && !url.username && !url.password) {
        const response = await read(page, decodeURIComponent(url.pathname), `${AGENT_PREVIEW_SCHEME}://${url.hostname}`)
        if (this.pages.get(url.hostname) === page) return response
      }
    } catch {
      // Unreadable, expired, or outside the conversation.
    }
    return new Response('not found', { status: 404 })
  }
}
