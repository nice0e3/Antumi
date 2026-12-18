// From the repository root: node packages/desktop/scripts/smoke-chat-edit.mjs
// Use ANTUMI_CHROMIUM for a locally installed Chromium or Chrome executable.
// Use --uploads, --drafts, --commands, --resume-commands, --quotes, --team-plan or --interrupt to run one group.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const entry = '/scripts/chat-edit-fixture.tsx'
const server = await createServer({
  configFile: false, root, esbuild: { jsx: 'automatic' }, server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { entries: [entry.slice(1)] },
  plugins: [{
    name: 'chat-edit-fixture',
    configureServer(server) {
      server.middlewares.use('/chat-edit-fixture', (_request, response) => {
        response.setHeader('content-type', 'text/html; charset=utf-8')
        response.end('<html lang="zh-CN"><div id="root"></div><script type="module" src="' + entry + '"></script></html>')
      })
    }
  }]
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.ANTUMI_CHROMIUM, headless: true })
  console.log('Chromium ' + browser.version() + ' | real ConversationChat/TaskChat, ChatComposer and browser storage | scripted core RPC')
  const image = (key) => key.repeat(64) + '.png'
  const snapshots = (page) => page.evaluate(() => window.trace)
  const calls = async (page, method) => (await snapshots(page)).filter((call) => call.method === method).map((call) => call.params)
  const ordinaryDraft = (page) => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('antumi.composer-drafts') ?? '{}'))[0])
  const open = async (context, query) => {
    const page = await context.newPage()
    page.on('pageerror', (error) => console.error(error))
    await page.goto(server.resolvedUrls.local[0] + 'chat-edit-fixture?' + query)
    return page
  }
  const input = (page) => page.getByRole('textbox', { name: '给 Agent 的消息', exact: true })
  const composer = (page) => page.locator('.chat-input-card:visible')
  const editorText = (page) => input(page).locator('.cm-line').allTextContents().then((lines) => lines.join('\n'))
  const showText = async (page, text) => {
    await page.waitForFunction((expected) =>
      Array.from(document.querySelectorAll('.chat-input-card:not([hidden]) .cm-content .cm-line'), (line) => line.textContent).join('\n') === expected,
    text, { timeout: 7000 })
  }
  const content = async (page) => ({
    references: await composer(page).locator('.chat-reference[data-reference-kind=file]').allTextContents(),
    quotes: await composer(page).locator('.chat-quote-text').allTextContents(),
    images: await composer(page).locator('.chat-image-remove').count()
  })
  const checkInput = async (page, { text, references, quotes, images }) => {
    await showText(page, text)
    assert.deepEqual(await content(page), { references, quotes, images })
  }
  const quoteNotes = (page) => composer(page).locator('.chat-quote-note').evaluateAll((inputs) => inputs.map((input) => input.value))
  const checkWire = (params, { text, references, images, quotes, notes }) => {
    const blocks = quotes.map((quote, index) => '<!-- quote ' + (index + 1) + ' -->\n> ' + quote + '\n\n' + notes[index])
    assert.equal(params.text, [...blocks, text].join('\n\n\n'))
    assert.deepEqual(params.images, images)
    assert.deepEqual(params.references.map(({ start, end, target }) => [params.text.slice(start, end), target.path]),
      references.map((name) => [name, '/project/' + name]))
  }
  const draftCases = [
    ...['confirm', 'cancel', 'close', 'rejected', 'unknown'].flatMap((resolution) =>
      [false, true].map((rich) => ({ name: resolution + ' rich=' + rich, resolution, rich }))),
    ...[false, true].map((task) => ({ name: 'edit and send task=' + task, task, copy: true, rich: true }))
  ]
  const longPaste = '\n' + 'pasted content '.repeat(290) + '\nend of paste'
  const uploadTypes = ['paste-rejected', 'paste-kept', 'remote-file']
  const uploadCases = uploadTypes.flatMap((upload) => [
    { upload, resolution: 'confirm', finish: 'after-exit' },
    { upload, resolution: 'cancel', finish: 'after-exit' },
    { upload, resolution: 'confirm', finish: 'during-edit' },
    { upload, resolution: 'cancel', finish: 'after-exit', fromHistory: true },
    { upload, resolution: 'confirm', finish: 'during-edit', fromHistory: true }
  ]).map((entry) => ({
    ...entry, name: `${entry.upload} from ${entry.fromHistory ? 'history' : 'ordinary'}: ${entry.resolution}, finish ${entry.finish}`
  }))
  const commandCases = [
    { leading: 'copy', body: '/remote/drops/remote.txt check history.ts', shown: 'remote.txt check history.ts', rich: true, copy: true },
    { leading: 'task-copy', body: '/inspect check history.ts', shown: 'inspect check history.ts', rich: true, task: true, copy: true },
    { leading: 'rewind', body: '/review main', shown: 'review main', rich: true },
    { leading: 'literal', body: '/etc/hosts please read' },
    { leading: 'literal', body: '/README' },
    { leading: 'literal', body: '/comp' },
    { leading: 'literal', body: '/review explain this text' },
    { leading: 'literal', body: '/compact with instructions' },
    { leading: 'command', body: '/compact', typed: true },
    { leading: 'command', body: '/review feature/fixture' },
    { leading: 'command', body: '/simplify a\nb' },
    { leading: 'command', body: '/INSPECT this path', expanded: 'Inspect: this path' },
    { leading: 'agent-command', body: '/compact with instructions' }
  ].map((entry) => ({ ...entry, name: `${entry.leading} ${JSON.stringify(entry.body)}` }))
  const resumeCases = [
    { resume: 'added' }, { resume: 'added', legacy: true }, { resume: 'added', task: true },
    { resume: 'removed' }, { resume: 'path' }, { resume: 'reference' }
  ].map((entry) => ({ ...entry, name: `resume ${entry.resume}${entry.legacy ? ' with legacy delivery' : ''}${entry.task ? ' in task chat' : ''}` }))
  const interruptCases = ['ignored', 'completed', 'next-turn', 'legacy'].map((interrupt) => ({ name: 'interrupt: ' + interrupt, interrupt }))
  const quoteCases = ['win32', 'darwin'].map((quote) => ({ quote, name: 'quote selected chat text on ' + quote }))
  const planCases = [
    { name: 'pet plan explains unfinished dependencies', task: true, teamPlan: true, pet: true },
    { name: 'team plan keeps the focused action', task: true, teamPlan: true }
  ]
  const cases = process.argv.includes('--team-plan') ? planCases : process.argv.includes('--quotes') ? quoteCases : process.argv.includes('--interrupt') ? interruptCases : process.argv.includes('--resume-commands') ? resumeCases : process.argv.includes('--uploads') ? uploadCases : process.argv.includes('--drafts') ? draftCases
    : process.argv.includes('--commands') ? commandCases : [...draftCases, ...uploadCases, ...commandCases, ...resumeCases, ...interruptCases, ...quoteCases, ...planCases]

  const atMiddle = async (editor) => {
    await editor.press('Home')
    await editor.press('Control+ArrowRight')
    await editor.press('Control+ArrowRight')
  }
  const uploadIn = async (page, upload) => {
    const editor = input(page)
    await editor.press('End')
    await editor.evaluate((element, { upload, longPaste }) => {
      const data = new DataTransfer()
      // Drive CodeMirror's real DOM entry points without changing the system clipboard.
      if (upload === 'remote-file') {
        data.items.add(new File(['remote attachment'], 'remote.txt', { type: 'text/plain' }))
        element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
      } else {
        data.setData('text/plain', longPaste)
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
      }
    }, { upload, longPaste })
    const method = upload === 'remote-file' ? 'antumi:put-dropped' : 'attachments.commitText'
    await page.waitForFunction((name) => window.trace.some((call) => call.method === name), method)
    if (upload === 'remote-file') {
      assert.deepEqual(await calls(page, method), [{ path: 'C:/fixture/remote.txt' }])
    } else {
      const [[begin], [append], [commit]] = await Promise.all([
        calls(page, 'attachments.begin'), calls(page, 'attachments.append'), calls(page, method)
      ])
      assert.equal(begin.size, Buffer.byteLength(longPaste))
      assert.equal(append.offset, 0)
      assert.equal(Buffer.from(append.data, 'base64').toString(), longPaste)
      assert.equal(append.uploadId, commit.uploadId)
    }
  }

  const sendButton = (page) => composer(page).locator('button.chat-input-button')
  const noDispatchWhilePending = async (page, method, label, enterFirst = false) => {
    const enabled = await sendButton(page).isEnabled()
    const box = await sendButton(page).boundingBox()
    // Try the buttons as well as Enter, including on the starting source where they are enabled.
    const attempts = [
      ['button', () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)],
      ['Enter', () => input(page).press('Enter')]
    ]
    for (const [entry, attempt] of enterFirst ? attempts.reverse() : attempts) {
      await attempt()
      assert.equal((await calls(page, method)).length, 0, `${label}: ${entry} dispatched while pending (button enabled: ${enabled})`)
    }
    assert.equal(enabled, false, label)
  }
  const wireWithUpload = (message, upload, inMiddle = false) => {
    if (upload === 'paste-rejected') return { ...message, text: message.text + longPaste }
    const path = upload === 'remote-file' ? '/remote/drops/remote.txt' : '/remote/pastes/input.txt'
    const text = inMiddle ? message.text.replace('draft original.ts', 'draft ' + path + ' original.ts') : message.text + ' ' + path
    const target = { path, relative: null, ...(upload === 'paste-kept' ? { pasted: { lines: 3 } } : {}) }
    return {
      ...message,
      text,
      references: inMiddle ? [target, ...message.references] : [...message.references, target]
    }
  }
  const checkUploadWire = (params, message) => {
    assert.equal(params.text, message.text)
    assert.deepEqual(params.images, message.images)
    assert.deepEqual(params.references, message.references.map((target) => {
      const shown = target.relative ?? target.path
      const start = message.text.indexOf(shown)
      return { start, end: start + shown.length, target: { kind: 'file', ...target } }
    }))
  }
  const runLeading = async (page, { leading, body, shown, copy, expanded, typed }) => {
    const editor = input(page)
    const send = () => calls(page, 'conversations.send')
    const rewind = () => calls(page, 'conversations.rewind')
    const history = !!shown
    const refs = []
    let note = 'original note'
    let actualBody = body
    await editor.waitFor()
    assert.deepEqual(await content(page), { references: [], images: 0, quotes: history ? [] : ['original quote'] })
    assert.equal(await editor.locator('.cm-placeholder').count(), 1, 'the editor starts with no body')
    if (history) {
      await page.getByRole('button', { name: copy ? /^编辑后发送(?:：|$)/ : '编辑这条消息，从这里重新开始', exact: true }).press('Enter')
      const path = body.split(' ')[0]
      refs.push({ path, relative: null })
      if (copy) refs.push({ path: '/project/history.ts', relative: 'history.ts' })
      await checkInput(page, { text: shown, references: [shown.split(' ')[0], ...(copy ? ['history.ts'] : [])], quotes: ['history quote'], images: 1 })
      assert.deepEqual(await quoteNotes(page), ['history note'])
      note = 'edited history note'
      await composer(page).locator('.chat-quote-note').fill(note)
    } else if (typed) {
      await editor.pressSequentially(body)
      await page.getByRole('option', { name: /\/compact/ }).waitFor()
      await showText(page, body)
    } else {
      await editor.evaluate((element, body) => {
        const data = new DataTransfer()
        data.setData('text/plain', body)
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
      }, body)
      await showText(page, body)
    }
    assert.deepEqual(await send(), [], 'restoring or editing the draft must not send')
    assert.deepEqual(await rewind(), [], 'restoring or editing the draft must not rewind')
    if (expanded) {
      await editor.press('Enter')
      await showText(page, expanded)
      assert.deepEqual(await send(), [], 'expanding a saved command must wait for confirmation')
      assert.deepEqual(await quoteNotes(page), [note])
      actualBody = expanded
    }
    await editor.press('Enter')
    const isRewind = leading === 'rewind'
    const method = isRewind ? 'conversations.rewind' : 'conversations.send'
    await page.waitForFunction(({ method, leading }) => window.trace.some((call) => call.method === method)
      || (leading === 'task-copy' && document.querySelector('.cm-content')?.textContent.startsWith('Inspect:')), { method, leading })
    const captured = isRewind ? await rewind() : await send()
    assert.equal(captured.length, 1, `Expected one ${method}; editor now contains ${JSON.stringify(await editorText(page))}`)
    assert.deepEqual(isRewind ? await send() : await rewind(), [])
    const [params] = captured
    console.log(JSON.stringify({ method, ...params }))
    if (isRewind) {
      assert.equal(params.itemId, 'u:historical')
      assert.equal(params.stageId, 'a0000000-0000-4000-8000-000000000022')
    }
    const quoted = leading === 'literal' || history || !!expanded
    const expectedText = quoted ? `<!-- quote 1 -->\n> ${history ? 'history quote' : 'original quote'}\n\n${note}\n\n\n${actualBody}` : actualBody
    checkUploadWire(params, { text: expectedText, images: history ? [image('c')] : undefined, references: refs })
    if (!quoted) assert.deepEqual(await quoteNotes(page), [note], 'a native command leaves the quote in the draft')
  }
  const runResumedCommand = async (page, { resume, legacy, task }) => {
    const editor = input(page)
    const resumeMethod = task ? 'tasks.resumeChat' : 'conversations.continue'
    await editor.waitFor()
    const body = resume === 'path' ? '/etc/hosts please read' : '/compact now'
    const shown = resume === 'reference' ? 'compact now' : body
    if (resume !== 'reference') await editor.evaluate((element, text) => {
      const data = new DataTransfer()
      data.setData('text/plain', text)
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    }, body)
    await showText(page, shown)
    assert.deepEqual(await quoteNotes(page), ['original note'])
    assert.deepEqual(await calls(page, resumeMethod), [])
    assert.deepEqual(await calls(page, 'conversations.send'), [])
    await editor.press('Enter')
    await page.waitForFunction((method) => window.trace.some((call) => call.method === method), resumeMethod)
    await editor.press('Enter')
    assert.deepEqual(await calls(page, 'conversations.send'), [], 'waits until the available commands are refreshed')
    await page.evaluate(() => window.finishResume())
    await page.waitForFunction(() => window.trace.some((call) => call.method === 'conversations.send'))
    await editor.locator('.cm-placeholder').waitFor()
    assert.equal((await calls(page, resumeMethod)).length, 1)
    const sent = await calls(page, 'conversations.send')
    assert.equal(sent.length, 1, 'one explicit send')
    const [params] = sent
    console.log(JSON.stringify({ resume, legacy: Boolean(legacy), resumeMethod, ...params }))
    const command = resume === 'added'
    checkUploadWire(params, {
      text: command ? body : '<!-- quote 1 -->\n> original quote\n\noriginal note\n\n\n' + body,
      images: [image('a')], references: resume === 'reference' ? [{ path: '/compact', relative: null }] : []
    })
    const expectedNotes = command ? ['original note'] : []
    assert.deepEqual(await quoteNotes(page), expectedNotes)
    assert.deepEqual((await ordinaryDraft(page))?.quotes?.map(({ note }) => note) ?? [], expectedNotes)
    assert.deepEqual(await calls(page, 'conversations.rewind'), [])
  }
  const runUpload = async (page, { upload, finish, resolution, fromHistory }) => {
    const original = {
      text: '<!-- quote 1 -->\n> original quote\n\noriginal note\n\n\noriginal draft original.ts',
      images: [image('a')], references: [{ path: '/project/original.ts', relative: 'original.ts' }]
    }
    const historical = {
      text: '<!-- quote 1 -->\n> history quote\n\nhistory note\n\n\nhistorical prompt history.ts',
      images: [image('c')], references: [{ path: '/project/history.ts', relative: 'history.ts' }]
    }
    const replyUpload = () => page.evaluate(async () => {
      window.finishUpload()
      // Run the upload continuation and give React a frame to commit the draft.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    const send = () => calls(page, 'conversations.send')
    const rewind = () => calls(page, 'conversations.rewind')
    const edit = () => page.getByRole('button', { name: '编辑这条消息，从这里重新开始', exact: true }).press('Enter')
    await input(page).waitFor()
    const before = await ordinaryDraft(page)
    const inMiddle = !fromHistory && finish === 'during-edit' && upload !== 'paste-rejected'
    if (!fromHistory) {
      await uploadIn(page, upload)
      await noDispatchWhilePending(page, 'conversations.send', 'ordinary input before entering edit')
      if (inMiddle) await atMiddle(input(page))
      else await input(page).press('End')
    }
    await edit()
    await input(page).locator('.cm-line').filter({ hasText: 'historical prompt' }).waitFor()
    if (fromHistory) {
      await uploadIn(page, upload)
      await noDispatchWhilePending(page, 'conversations.rewind', 'history input with its own upload')
    }
    if (finish === 'during-edit') {
      await replyUpload()
      if (fromHistory) {
        await page.waitForFunction(() => !document.querySelector('.chat-input-card:not([hidden]) button.chat-input-button')?.disabled)
      } else {
        const draft = await ordinaryDraft(page)
        if (upload === 'paste-rejected') assert.equal(draft.text.endsWith('end of paste'), true, 'long text fallback must reach the ordinary draft during history')
        else assert.deepEqual([draft.mentions[0]?.start, draft.mentions[0]?.target.path], [
          15, upload === 'paste-kept' ? '/remote/pastes/input.txt' : '/remote/drops/remote.txt'
        ], 'uploaded file reference must reach the ordinary draft at its previous caret')
        assert.equal(await editorText(page), 'historical prompt history.ts')
        assert.equal(await input(page).evaluate((element) => document.activeElement === element), true, 'ordinary upload must leave focus in history')
      }
    }
    if (resolution === 'confirm') await input(page).press('Enter')
    else await page.locator('.chat-editing button').click()
    await input(page).locator('.cm-line').filter({ hasText: 'original draft' }).waitFor()
    const rewinds = await rewind()
    assert.equal(rewinds.length, Number(resolution === 'confirm'))
    if (rewinds.length) {
      assert.equal(rewinds[0].itemId, 'u:historical')
      checkUploadWire(rewinds[0], fromHistory ? wireWithUpload(historical, upload) : historical)
    }
    if (finish === 'after-exit') {
      if (!fromHistory) {
        await noDispatchWhilePending(page, 'conversations.send', 'ordinary input still uploading after leaving history', resolution === 'cancel')
        await input(page).press('End')
      }
      const errorBeforeReply = await page.evaluate(() => window.coreError())
      await replyUpload()
      if (fromHistory) assert.equal(await page.evaluate(() => window.coreError()), errorBeforeReply, 'discarded edit must not report that its paste was kept')
    }
    if (fromHistory) assert.deepEqual(await ordinaryDraft(page), before)
    await page.waitForFunction(() => {
      const button = Array.from(document.querySelectorAll('button.chat-input-button')).find((button) => button.getClientRects().length)
      return button && !button.disabled
    })
    assert.equal((await send()).length, 0, 'upload completion must not send automatically')
    if (resolution === 'confirm') await sendButton(page).click()
    else await input(page).press('Enter')
    const sent = await send()
    assert.equal(sent.length, 1)
    checkUploadWire(sent[0], fromHistory ? original : wireWithUpload(original, upload, inMiddle))
    await input(page).press('Enter')
    assert.equal((await send()).length, 1, 'no replay after the first explicit ordinary send')
    assert.equal((await rewind()).length, rewinds.length)
    console.log({ upload, finish, resolution, fromHistory: Boolean(fromHistory), rewinds: rewinds.length, firstSend: sent.length, extraSends: 0, references: sent[0].references.map(({ start, end, target }) => [start, end, target.path]), textLength: sent[0].text.length })
  }

  async function runInterrupt(page, mode) {
    const card = composer(page)
    const interrupt = card.locator('button[data-stop]')
    const force = page.getByRole('button', { name: '强制停止', exact: true })
    const guard = { id: 'a0000000-0000-4000-8000-000000000021', sessionId: 'session', interruptTurnKey: 'turn-a' }
    const stops = () => calls(page, 'conversations.stopInterruptedTurn')
    await interrupt.waitFor()
    await page.clock.install()
    await interrupt.click()
    if (mode === 'legacy') {
      await page.clock.fastForward(6000)
      assert.deepEqual(await calls(page, 'conversations.interrupt'), [{ id: guard.id }])
      assert.equal(await force.count(), 0, 'an older core cannot safely stop a specific turn')
      assert.deepEqual(await stops(), [])
      assert.deepEqual(await calls(page, 'conversations.stop'), [])
      return
    }
    await page.getByText(/正在中断/).first().waitFor()
    await input(page).press('Escape')
    assert.deepEqual(await calls(page, 'conversations.interrupt'), [guard])
    assert.equal(await force.count(), 0)
    if (mode !== 'ignored') await page.evaluate(() => window.completeTurn())
    await page.clock.fastForward(6000)
    if (mode !== 'ignored') {
      await page.getByText(/正在中断/).first().waitFor({ state: 'hidden' })
      assert.equal(await card.getAttribute('data-working'), mode === 'completed' ? null : 'true')
      assert.equal(await force.count(), 0, 'no stale recovery action for another or a finished turn')
    } else {
      await page.getByText(/中断未完成/).first().waitFor()
      await force.waitFor()
      await input(page).press('Escape')
      await input(page).press('Escape')
      assert.deepEqual(await stops(), [], 'neither timeout nor shortcuts force-stop the process')
      assert.deepEqual(await calls(page, 'conversations.interrupt'), [guard])
      await force.click()
      await page.getByText(/fixture stop failed/).first().waitFor()
      assert.equal(await card.getAttribute('data-working'), 'true', 'stop failed; still running')
      await force.click()
      assert.deepEqual(await stops(), [guard, guard])
      assert.equal(await card.getAttribute('data-working'), 'true', 'stop pending; still running')
      await page.evaluate(() => window.finishStop())
      await page.waitForFunction(() => !document.querySelector('.chat-input-card[data-working]'))
      assert.equal(await force.count(), 0)
    }
    assert.deepEqual(await calls(page, 'conversations.stop'), [], 'unguarded menu stop is never sent by the composer')
  }

  const failures = []
  for (const entry of cases) {
    const { name, resolution, rich, task, copy, upload, leading, resume, legacy, interrupt } = entry
    const context = await browser.newContext({ locale: 'zh-CN' })
    try {
      const flags = new URLSearchParams({ ...(resolution ? { resolution } : {}), ...(rich || upload ? { rich: '' } : {}), ...(task ? { task: '' } : {}), ...(copy ? { copy: '' } : {}), ...(upload ? { upload } : {}), ...(leading ? { leading } : {}), ...(resume ? { resume } : {}), ...(legacy ? { legacy: '' } : {}) })
      if (entry.pet) flags.set('pet', '')
      if (entry.teamPlan) flags.set('team-plan', '')
      if (interrupt) flags.set('interrupt', interrupt)
      if (entry.quote) {
        flags.set('quote', '')
        await context.addInitScript((platform) => Object.defineProperty(navigator, 'platform', { value: platform }), entry.quote === 'darwin' ? 'MacIntel' : 'Win32')
      }
      const page = await open(context, flags)
      page.setDefaultTimeout(9000)
      if (entry.teamPlan) {
        const card = page.locator('.chat-plan')
        if (entry.pet) {
          await card.waitFor()
          assert.match(await card.innerText(), /依赖的任务还没完成/)
          console.log('PASS', name)
          continue
        }
        const submit = card.locator('.chat-approve-footer button.primary')
        await card.getByText(/团队资料暂不可用/).waitFor()
        await page.evaluate(() => window.showTeam(true))
        await submit.filter({ hasText: '开始团队开发' }).waitFor()
        await page.evaluate(() => window.showTeam(false))
        await submit.filter({ hasText: '保存计划' }).waitFor()
        await card.getByRole('radio').last().focus()
        await page.keyboard.press('Tab')
        assert.equal(await submit.evaluate((button) => button === document.activeElement), true)
        await page.evaluate(() => window.showTeam(true))
        await card.getByText('交给「Team」按计划开发').waitFor()
        assert.match(await submit.innerText(), /保存计划/)
        await page.keyboard.press('Enter')
        await page.waitForFunction(() => window.trace.some((call) => call.method === 'tasks.savePlan'))
        assert.deepEqual(await calls(page, 'squads.start'), [])
        await card.getByRole('radio').first().click()
        await submit.focus()
        await page.evaluate(() => window.showTeam(false))
        await card.getByText('请重新选择').waitFor()
        await page.keyboard.press('Enter')
        assert.equal((await calls(page, 'tasks.savePlan')).length, 1)
        assert.deepEqual(await calls(page, 'squads.start'), [])

        await page.evaluate(() => window.showTeam(true))
        await card.getByRole('radio', { name: /交给「Team」/ }).click()
        await submit.focus()
        const teamB = await page.evaluate(() => window.switchTeam())
        const next = card.getByRole('radio', { name: /交给「Team B」/ })
        await next.waitFor()
        assert.equal(await submit.evaluate((button) => button === document.activeElement), true)
        assert.match(await submit.innerText(), /请重新选择/)
        await page.keyboard.press('Enter')
        await submit.click({ force: true })
        assert.deepEqual(await calls(page, 'squads.start'), [])
        assert.equal((await calls(page, 'tasks.savePlan')).length, 1)
        await next.click()
        await submit.click()
        await page.waitForFunction(() => window.trace.some((call) => call.method === 'squads.start'))
        assert.deepEqual((await calls(page, 'squads.start')).map((params) => params.squadId), [teamB])
        console.log('PASS', name)
        continue
      }
      if (entry.quote) {
        const modifier = entry.quote === 'darwin' ? 'Meta' : 'Control'
        const select = async (selector, text) => {
          const message = page.locator(selector).first()
          await message.scrollIntoViewIfNeeded()
          const ends = await message.evaluate((element, text) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
            let node
            while ((node = walker.nextNode())) {
              const start = node.textContent.indexOf(text)
              if (start < 0) continue
              const range = document.createRange()
              range.setStart(node, start)
              range.setEnd(node, start + text.length)
              const rect = range.getBoundingClientRect()
              return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 }
            }
            throw new Error('Passage missing: ' + text)
          }, text)
          await page.mouse.move(ends.left + 1, ends.y)
          await page.mouse.down()
          await page.mouse.move(ends.right - 1, ends.y, { steps: 6 })
          await page.mouse.up()
        }
        await select('.chat-assistant', 'First passage')
        const button = page.getByRole('button', { name: /^引用/ })
        assert.match(await button.innerText(), entry.quote === 'darwin' ? /⌘L/ : /Ctrl\+L/)
        await button.click()
        assert.equal(await input(page).evaluate((el) => el === document.activeElement), true)
        await select('.chat-user', 'historical prompt')
        await button.waitFor()
        await page.keyboard.press(modifier + '+l')
        await page.waitForFunction(() => document.querySelectorAll('.chat-quote-card').length === 3)
        assert.deepEqual((await content(page)).quotes, ['original quote', 'First passage', 'historical prompt'])
        assert.equal(await input(page).evaluate((el) => el === document.activeElement), true)
        assert.equal(await page.evaluate(() => window.browserOpen()), false)
        // With a comment typed and the focus moved on to the button, the chord still quotes the passage.
        await select('.chat-assistant', 'Second passage')
        await button.waitFor()
        await page.keyboard.type('why')
        await page.keyboard.press('Tab')
        await page.keyboard.press(modifier + '+l')
        await page.waitForFunction(() => document.querySelectorAll('.chat-quote-card').length === 4)
        assert.deepEqual(await composer(page).locator('.chat-quote-note').evaluateAll((notes) => notes.map((note) => note.value)), ['original note', '', '', 'why'])
        await composer(page).locator('.chat-quote-remove').nth(3).click()
        await page.waitForFunction(() => document.querySelectorAll('.chat-quote-card').length === 3)
        await page.keyboard.press(modifier + '+l')
        await page.waitForFunction(() => window.browserOpen())
        await composer(page).locator('.chat-quote-remove').nth(1).click()
        assert.deepEqual((await content(page)).quotes, ['original quote', 'historical prompt'])
        await showText(page, 'original draft original.ts')
        assert.deepEqual(await calls(page, 'conversations.send'), [])
        console.log('PASS', name)
        continue
      }
      if (interrupt) {
        await runInterrupt(page, interrupt)
        console.log('PASS', name)
        continue
      }
      if (resume) {
        await runResumedCommand(page, entry)
        console.log('PASS', name)
        continue
      }
      if (leading) {
        await runLeading(page, entry)
        console.log('PASS', name)
        continue
      }
      if (upload) {
        await runUpload(page, entry)
        console.log('PASS', name)
        continue
      }
      const original = { text: 'original draft original.ts', images: [image('a')], references: ['original.ts'], quotes: ['original quote'], notes: ['original note'] }
      const historical = {
        text: rich ? 'historical prompt history.ts' : 'historical prompt',
        images: [image('c')], references: rich ? ['history.ts'] : [],
        quotes: rich ? ['history quote'] : [], notes: rich ? ['history note'] : []
      }
      await checkInput(page, { ...original, images: 1 })
      const originalStored = await ordinaryDraft(page)
      if (copy) {
        await page.getByRole('button', { name: /^编辑后发送(?:：|$)/ }).press('Enter')
        const copied = {
          text: original.text + '\n\n' + historical.text, references: [...original.references, ...historical.references],
          quotes: [...original.quotes, ...historical.quotes], notes: [...original.notes, ...historical.notes],
          images: [...original.images, ...historical.images]
        }
        await checkInput(page, { ...copied, images: 2 })
        assert.equal((await calls(page, 'conversations.send')).length, 0)
        await input(page).press('Enter')
        const sent = await calls(page, 'conversations.send')
        assert.equal(sent.length, 1)
        checkWire(sent[0], copied)
        assert.equal((await calls(page, 'conversations.rewind')).length, 0)
        console.log({ task, automatic: 0, explicitSend: sent.length, rewinds: 0 })
      } else {
        await page.locator('.chat-queued-action').and(page.getByRole('button', { name: /编辑/ })).click()
        await page.waitForFunction(() => localStorage.getItem('withdrawn'))
        await page.getByRole('button', { name: '编辑这条消息，从这里重新开始', exact: true }).press('Enter')
        await showText(page, historical.text)
        await page.evaluate(() => window.finishWithdrawal())
        // Keep a record before any confirmation while the queue withdrawal is awaiting recovery.
        const editContent = await content(page)
        const editNotes = await quoteNotes(page)
        const { queueEdits, ...ordinaryDuring } = await ordinaryDraft(page)
        await input(page).press('End')
        await input(page).press('Space')
        await input(page).pressSequentially('edited')
        historical.text += ' edited'
        await showText(page, historical.text)
        if (rich) {
          await composer(page).locator('.chat-quote-note').fill('edited history note')
          historical.notes = ['edited history note']
        }
        const { queueEdits: pending, ...ordinaryAfterTyping } = await ordinaryDraft(page)

        const confirmed = ['confirm', 'rejected', 'unknown'].includes(resolution)
        if (confirmed) await input(page).press('Enter')
        const rewinds = await calls(page, 'conversations.rewind')
        if (resolution === 'rejected' || resolution === 'unknown') {
          await page.waitForFunction(() => window.coreError())
          assert.equal(await page.locator('.chat-editing').count(), 1)
          assert.equal(await editorText(page), historical.text)
          assert.deepEqual(await quoteNotes(page), historical.notes)
        }
        if (resolution === 'cancel') await page.locator('.chat-editing button').click()
        const reopen = resolution === 'close' || resolution === 'rejected' || resolution === 'unknown'
        assert.equal((await calls(page, 'conversations.send')).length, 0)
        let restored = page
        if (reopen) {
          await page.close()
          flags.set('reopen', '')
          restored = await open(context, flags)
        }
        const recovered = {
          text: original.text + '\n\nqueued file.ts', references: [...original.references, 'file.ts'],
          quotes: [...original.quotes, 'queued quote'], notes: [...original.notes, 'queued note'],
          images: [...original.images, image('b')]
        }
        await restored.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('queued file.ts'))
        const restoredDraft = await ordinaryDraft(restored)
        const recoveredContent = await content(restored)
        const restoredUi = await quoteNotes(restored)
        const automatic = (await calls(restored, 'conversations.send')).length
        const automaticRewinds = reopen ? (await calls(restored, 'conversations.rewind')).length : 0
        await input(restored).press('Enter')
        const sent = await calls(restored, 'conversations.send')

        // Check independent invariants together so the starting-source run reports each symptom.
        const discrepancies = []
        const check = async (label, verify) => {
          try { await verify() } catch (error) { discrepancies.push(label + ': ' + error.message) }
        }
        await check('history displayed in isolation', () => {
          assert.deepEqual(editContent, { references: historical.references, quotes: historical.quotes, images: 1 })
          assert.deepEqual(editNotes, rich ? ['history note'] : [])
        })
        await check('original persists during edit', () => assert.deepEqual(ordinaryDuring, originalStored))
        await check('original persists when typing in edit', () => assert.deepEqual(ordinaryAfterTyping, originalStored))
        await check('one pending withdrawal during edit', () => {
          assert.equal(queueEdits.length, 1)
          assert.deepEqual(pending, queueEdits)
        })
        await check('rewind count and isolated payload', () => {
          assert.equal(rewinds.length, Number(confirmed))
          if (confirmed) {
            assert.equal(rewinds[0].itemId, 'u:historical')
            assert.equal(rewinds[0].stageId, 'a0000000-0000-4000-8000-000000000022')
            checkWire(rewinds[0], historical)
          }
        })
        await check('ordinary draft restored with queue exactly once', () => {
          assert.equal(restoredDraft.text, recovered.text)
          assert.deepEqual(restoredDraft.images.map(({ id }) => id), recovered.images)
          assert.deepEqual(restoredDraft.mentions.map(({ start, end, target }) => [restoredDraft.text.slice(start, end), target.path]),
            recovered.references.map((name) => [name, '/project/' + name]))
          assert.deepEqual(restoredDraft.quotes.map(({ text, note }) => [text, note]), [['original quote', 'original note'], ['queued quote', 'queued note']])
          assert.deepEqual(recoveredContent, { references: recovered.references, quotes: recovered.quotes, images: 2 })
          assert.deepEqual(restoredUi, ['original note', 'queued note'])
          assert.equal(restoredDraft.queueEdits, undefined)
        })
        await check('no automatic send or replay; one explicit ordinary send', () => {
          assert.equal(automatic, 0)
          assert.equal(automaticRewinds, 0)
          assert.equal(sent.length, 1)
          checkWire(sent[0], recovered)
          assert.ok(!sent[0].text.includes('historical prompt'), sent[0].text)
        })
        assert.deepEqual(discrepancies, [])
        console.log({ resolution, rich, rewind: rewinds.length, automatic, automaticRewinds, explicitSend: sent.length, queuedCopies: 1 })
      }
      console.log('PASS', name)
    } catch (error) {
      failures.push(name)
      console.error('FAIL', name, error)
    } finally {
      await context.close()
    }
  }
  assert.deepEqual(failures, [])
} finally {
  await browser?.close()
  await server.close()
}
