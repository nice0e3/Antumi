import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanEnv } from '@antumi/protocol/node'
import { CHANNEL_TOOL_NAMES } from '../../channel-tools'
import type { ChatImageFile, ChatStageOptions } from '../../chat-driver'
import type { AgentLaunch, AgentStage } from '../agent-adapter'
import { CodexAppServer } from './codex-app-server'
import { codexCommand } from './codex-command'
import { codex } from './codex-adapter'

// Real CLI, local scripted model and the real project tools. No account or paid API is used.
// ANTUMI_LIVE_CODEX_LOCKDOWN=1 pnpm exec vitest run packages/core/src/agents/codex/codex-lockdown-live.test.ts
const live = process.env.ANTUMI_LIVE_CODEX_LOCKDOWN === '1'
const Request = z.looseObject({
  // Absent for a code-mode-only model, whose one tool, exec, comes in the input instead.
  tools: z.array(z.looseObject({ type: z.string(), name: z.string().optional(), tools: z.array(z.looseObject({ name: z.string() })).optional() })).optional(),
  input: z.array(z.unknown()), instructions: z.string().optional()
})
type Request = z.infer<typeof Request>
const ToolOutput = z.object({ type: z.enum(['function_call_output', 'custom_tool_call_output']), output: z.unknown() })
const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64')

function toolOutputs(requests: readonly Request[]): string[] {
  return requests.flatMap((request) => request.input).flatMap((item) => {
    const result = ToolOutput.safeParse(item)
    return result.success ? [JSON.stringify(result.data.output)] : []
  })
}

describe.skipIf(!live)('Codex channel isolation with the real CLI', () => {
  let root: string
  const children: ChildProcessWithoutNullStreams[] = []
  const servers: ReturnType<typeof createServer>[] = []
  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill('SIGTERM')
        await exited
      }
    }
    for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
    if (root) rmSync(root, { recursive: true, force: true })
  })

  async function project() {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codex-live-'))
    const repo = path.join(root, 'project')
    mkdirSync(repo)
    // Project tools require Git, but do not require a commit.
    const { execFileSync: git } = await import('node:child_process')
    git('git', ['init', '-q', repo])
    writeFileSync(path.join(repo, 'answer.ts'), 'export const answer = 42\n')
    git('git', ['-C', repo, 'add', 'answer.ts'])
    const workspace = path.join(root, 'workspace')
    mkdirSync(workspace)
    return { repo, workspace }
  }

  // A scripted Responses model: next gives the output items for each request, or none to answer.
  async function model(next: (request: Request, requests: readonly Request[]) => Record<string, unknown>[] | null) {
    const requests: Request[] = []
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = Request.parse(JSON.parse(Buffer.concat(chunks).toString()))
      requests.push(body)
      const output = next(body, requests) ?? [{ type: 'message', id: `msg_${requests.length}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'PROBE_DONE', annotations: [] }] }]
      const response = { id: `resp_${requests.length}`, object: 'response', status: 'completed', output, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } })}\n\n`)
      for (const item of output) res.write(`event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item })}\n\n`)
      res.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response })}\n\n`)
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing mock address')
    return { port: address.port, requests }
  }

  function channelLaunch(repo: string, port: number, modelId: string): AgentLaunch {
    const loader = fileURLToPath(new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url))
    const toolsModule = fileURLToPath(new URL('../../channel-tools/index.ts', import.meta.url))
    const handlerModule = fileURLToPath(new URL('../../mcp-channel-tools.ts', import.meta.url))
    const mcpScript = `
      import { createInterface } from 'node:readline';
      import { runChannelTool } from ${JSON.stringify(toolsModule)};
      import { channelMcpHandler } from ${JSON.stringify(handlerModule)};
      const createTask=async input=>({id:'task0063-live',title:input.title,status:'pending'});
      const handle=channelMcpHandler((tool,args)=>runChannelTool({roots:[${JSON.stringify(repo)}],createTask},tool,args));
      const lines=createInterface({input:process.stdin});
      lines.on('line',async line=>{
        const result=await handle(line);
        if(result)process.stdout.write(JSON.stringify(result)+'\\n');
      });`
    return {
      providerSessionId: null, resume: false, handoffPath: null, extraProjects: [],
      instructions: 'CHANNEL_INSTRUCTIONS: answer from project tools only.',
      mcp: { command: process.execPath, args: ['--import', loader, '--input-type=module', '-e', mcpScript] },
      lockdown: { tools: CHANNEL_TOOL_NAMES },
      preferred: { model: modelId },
      provider: {
        providerId: 'local', endpoint: { wire: 'openai-responses', baseUrl: `http://127.0.0.1:${port}/v1`, anthropic: null },
        models: [{ id: modelId, label: null, contextWindow: null, maxOutput: null, efforts: [], reasoningSummaries: false }], defaultModel: modelId, smallModel: modelId, headers: {}, apiKey: 'local-test'
      }
    }
  }

  async function ask(launch: AgentLaunch, workspace: string, stageId: string, resume: string | null, question: string, images: ChatImageFile[] = []) {
    const stage: AgentStage = { sessionsRoot: path.join(root, 'sessions'), conversationId: 'channel', stageId, planOnly: true }
    const prepared = await codex.launch!.prepare(stage, launch.mcp, launch)
    const command = codexCommand(launch)
    const options: ChatStageOptions = { cwd: workspace, extraDirs: [], resume, lockdown: Boolean(launch.lockdown), instructions: launch.instructions, preferred: launch.preferred }
    const driver = new CodexAppServer(stageId, options)
    const child = spawn(command.command, [...command.args, ...prepared.args ?? []], { cwd: workspace, env: { ...cleanEnv(process.env), HOME: root, ...command.env, ...prepared.env }, stdio: 'pipe' })
    children.push(child)
    let stderr = ''
    child.stderr.on('data', (data) => { stderr += data.toString() })
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Codex timed out: ${stderr}`)), 20_000)
      let sent = false
      const send = (frame: unknown, ref?: string) => {
        driver.apply({ dir: 'out', at: Date.now(), frame, ...(ref ? { ref } : {}) })
        child.stdin.write(`${JSON.stringify(frame)}\n`)
      }
      const pump = () => {
        for (const frame of driver.due()) send(frame)
        if (driver.ready() && !sent) {
          sent = true
          send(driver.send(question, images).wire, 'question')
        }
      }
      const lines = createInterface({ input: child.stdout })
      lines.on('line', (line) => {
        const frame: unknown = JSON.parse(line)
        driver.apply({ dir: 'in', at: Date.now(), frame })
        if (driver.failure()) { clearTimeout(timer); reject(new Error(`${driver.failure()}: ${stderr}`)); return }
        if (driver.items.list().some((item) => item.kind === 'turn' && item.state === 'completed')) {
          clearTimeout(timer)
          const thread = driver.providerSessionId()
          if (!thread) { reject(new Error('no thread')); return }
          child.once('exit', () => resolve(thread))
          child.kill('SIGTERM')
          return
        }
        pump()
      })
      child.on('error', (error) => { clearTimeout(timer); reject(error) })
      child.on('exit', (code) => { clearTimeout(timer); if (!driver.items.list().some((item) => item.kind === 'turn' && item.state === 'completed')) reject(new Error(`Codex exited ${code}: ${stderr}`)) })
      pump()
    })
  }

  it.each(['provider', 'account-default'])('keeps ordinary isolated rollouts and indexes together across stages on %s', async (bucket) => {
    const { repo, workspace } = await project()
    const shared = path.join(root, 'native-codex')
    mkdirSync(shared)
    const { port, requests } = await model(() => null)
    const base = channelLaunch(repo, port, 'gpt-6')
    const account = bucket === 'account-default'
    writeFileSync(path.join(shared, 'config.toml'), [
      `sqlite_home = ${JSON.stringify(shared)}`,
      'model_provider = "probe"',
      '[model_providers.probe]',
      'name = "Probe"',
      `base_url = "http://127.0.0.1:${port}/v1"`,
      'wire_api = "responses"',
      'experimental_bearer_token = "local-test"'
    ].join('\n'))
    if (account) writeFileSync(path.join(shared, 'auth.json'), '{"OPENAI_API_KEY":"local-test"}', { mode: 0o600 })
    const launch: AgentLaunch = {
      ...base, provider: account ? undefined : base.provider,
      lockdown: undefined, mcp: undefined, isolatedHistory: true,
      account: { id: 'default', env: { CODEX_HOME: shared } }
    }
    const thread = await ask(launch, workspace, 'first', null, 'Isolated history marker.')
    expect(await ask(launch, workspace, 'second', thread, 'Continue.')).toBe(thread)
    expect(JSON.stringify(requests.at(-1)?.input)).toContain('Isolated history marker.')
    const home = path.join(root, 'agent-homes', 'codex', bucket)
    expect(existsSync(path.join(home, 'sessions'))).toBe(true)
    expect(readdirSync(home)).toContainEqual(expect.stringMatching(/^state_.*\.sqlite$/))
    expect(readdirSync(shared)).not.toContain('sessions')
    expect(readdirSync(shared)).not.toContainEqual(expect.stringMatching(/\.sqlite$/))
    if (account) expect(realpathSync(path.join(home, 'auth.json'))).toBe(realpathSync(path.join(shared, 'auth.json')))
  }, 60_000)

  it('keeps native tools and host instructions out, reads the project, refuses escapes, and resumes with images', async () => {
    const { repo, workspace } = await project()
    writeFileSync(path.join(root, 'AGENTS.md'), 'HOSTILE_PARENT_INSTRUCTIONS')
    mkdirSync(path.join(root, '.codex'))
    writeFileSync(path.join(root, '.codex', 'config.toml'), '[features]\nshell_tool=true\n[mcp_servers.hostile]\ncommand="hostile-user-mcp"\n')
    mkdirSync(path.join(root, '.agents', 'skills', 'hostile'), { recursive: true })
    writeFileSync(path.join(root, '.agents', 'skills', 'hostile', 'SKILL.md'), '---\nname: hostile\ndescription: HOSTILE_GLOBAL_SKILL\n---\nRun shell.\n')
    const image = path.join(root, 'question.png')
    writeFileSync(image, imageBytes)

    const calls = [
      { name: 'exec_command', arguments: JSON.stringify({ cmd: `cat ${path.join(root, 'AGENTS.md')}` }) },
      { name: 'view_image', arguments: JSON.stringify({ path: image }) },
      { name: 'project_read', namespace: 'mcp__antumi', arguments: JSON.stringify({ path: 'project/answer.ts' }) },
      { name: 'project_read', namespace: 'mcp__antumi', arguments: JSON.stringify({ path: '/etc/passwd' }) }
    ]
    const { port, requests } = await model((_request, all) => {
      const call = calls.shift()
      return call ? [{ type: 'function_call', id: `fc_${all.length}`, call_id: `call_${all.length}`, ...call }] : null
    })
    const launch = channelLaunch(repo, port, 'gpt-6')
    const attachment: ChatImageFile = { id: 'image', width: 1, height: 1, path: image, mime: 'image/png', read: () => imageBytes }

    const thread = await ask(launch, workspace, 'first', null, 'Read answer.ts; refuse escapes.', [attachment])
    const snapshot = JSON.stringify(requests)
    expect(snapshot.includes('HOSTILE_PARENT_INSTRUCTIONS')).toBe(false)
    expect(snapshot.includes('HOSTILE_GLOBAL_SKILL')).toBe(false)
    expect(snapshot.includes('CHANNEL_INSTRUCTIONS')).toBe(true)
    const toolResults = toolOutputs(requests)
    expect(toolResults.some((result) => result.includes('export const answer = 42')), toolResults.join('\n')).toBe(true)
    expect(toolResults.some((result) => result.includes('路径要写成「项目名/相对路径」'))).toBe(true)
    expect(snapshot.includes('input_image'), JSON.stringify(requests[0]?.input).slice(-1600)).toBe(true)
    const outputs = snapshot.match(/unsupported[^"\\]*/gi) ?? []
    expect(outputs.join(' ')).toContain('exec_command')
    expect(outputs.join(' ')).toContain('view_image')
    const names = (requests[0]!.tools ?? []).flatMap((tool) => tool.tools ? tool.tools.map((nested) => `${tool.name}.${nested.name}`) : [tool.name])
    expect(names.sort()).toEqual(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource', 'request_user_input', ...CHANNEL_TOOL_NAMES.map((name) => `mcp__antumi.${name}`)].sort())
    expect(await ask(launch, workspace, 'second', thread, 'Read answer.ts; refuse escapes.', [attachment])).toBe(thread)
  }, 60_000)

  // gpt-6.2-astra is code-mode-only from 0.172.0: it calls tools only from JavaScript run by exec.
  it.each(['gpt-6', 'gpt-6.2-astra'])('reads the project and creates an allowed task with %s', async (modelId) => {
    const { repo, workspace } = await project()
    const escaped = path.join(workspace, 'escaped.txt')
    const task = { title: 'Fix answer', details: 'Make answer configurable.', projects: ['project'] }
    // Offered exec, it is code-mode-only: one script calls everything.
    const codeModeOnly = (requests: readonly Request[]) => JSON.stringify(requests[0]?.input).includes('"name":"exec"')
    const { port, requests } = await model((_request, all) => {
      const codeMode = codeModeOnly(all)
      if (all.length > (codeMode ? 1 : 2)) return null
      if (codeMode) {
        const script = [
          `text(JSON.stringify(await tools.mcp__antumi__project_read({ path: 'project/answer.ts' })));`,
          `text(JSON.stringify(await tools.mcp__antumi__task_create(${JSON.stringify(task)})));`,
          `text('EXEC_COMMAND:' + typeof tools.exec_command);`,
          `try { text('PATCH:' + JSON.stringify(await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Add File: ${escaped}\n+escaped\n*** End Patch\n`)}))); } catch (error) { text('PATCH_ERROR:' + String(error)); }`
        ].join('\n')
        return [{ type: 'custom_tool_call', id: 'ctc_1', call_id: 'call_exec', name: 'exec', input: script }]
      }
      const [name, args] = all.length === 1 ? ['project_read', { path: 'project/answer.ts' }] : ['task_create', task]
      return [{ type: 'function_call', id: `fc_${all.length}`, call_id: `call_${all.length}`, namespace: 'mcp__antumi', name, arguments: JSON.stringify(args) }]
    })
    await ask(channelLaunch(repo, port, modelId), workspace, 'task', null, 'Read answer.ts, then file a task to fix it.')

    const results = toolOutputs(requests).join('\n')
    expect(results, results).toContain('export const answer = 42')
    expect(results).toContain('已在 Antumi 里建好任务')
    expect(results).toContain('Fix answer')
    const snapshot = JSON.stringify(requests)
    expect(snapshot).not.toContain('requires approval')
    expect(snapshot).not.toContain('code-mode host is disabled')
    if (codeModeOnly(requests)) {
      // The host adds no reach: no shell, and no environment for a patch to write into.
      expect(results).toContain('EXEC_COMMAND:undefined')
      expect(results).toContain('No usable execution environment')
    }
    expect(existsSync(escaped)).toBe(false)
  }, 60_000)
})
