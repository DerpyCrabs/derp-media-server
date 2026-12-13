import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { createWorkspaceE2EContext } from './workspace-e2e-context'

let context: BrowserContext
let page: Page

test.beforeAll(async ({ browser }) => {
  context = await createWorkspaceE2EContext(browser)
})

test.afterAll(async () => {
  await context.close()
})

test.beforeEach(async () => {
  page = await context.newPage()
})

test.afterEach(async () => {
  await page.close()
})

async function seedWorkspace(id: string, windows: unknown[]) {
  const clientId = `hermes-e2e-${id}`
  await page.addInitScript((value) => {
    sessionStorage.setItem('workspace-client-id', value)
  }, clientId)
  const response = await page.request.post('/api/workspaces/open', {
    data: {
      id,
      clientId,
      snapshot: {
        workspaceType: 'desktop',
        windows,
        activeWindowId: (windows.at(-1) as { id?: string } | undefined)?.id ?? null,
        activeTabMap: {},
        nextWindowId: windows.length + 1,
      },
    },
  })
  expect(response.ok()).toBe(true)
}

async function mockHermesEvents() {
  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource
    class ControlledEventSource {
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        ;(window as any).__emitHermesEvent = (value: unknown) =>
          this.onmessage?.({ data: JSON.stringify(value) })
        ;(window as any).__reopenHermesEvents = () => this.onopen?.()
        queueMicrotask(() => {
          if (this.closed) return
          this.onopen?.()
        })
      }
      closed = false
      close() {
        this.closed = true
      }
    }
    Object.defineProperty(window, 'EventSource', {
      configurable: true,
      value: function (url: string, options?: EventSourceInit) {
        return url.includes('/api/hermes/events')
          ? new ControlledEventSource()
          : new NativeEventSource(url, options)
      },
    })
  })
}

test('renders parity controls and native export, then archives read-only', async () => {
  await mockHermesEvents()
  let archived = false
  let archiveRequests = 0
  await page.route('**/api/hermes/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/messages')) {
      await route.fulfill({
        json: {
          messages: [
            {
              id: 'user-1',
              role: 'user',
              content: '@image:C:\\Hermes\\shot.png\n**Inspect** this\n[screenshot]',
            },
            {
              id: 'assistant-1',
              role: 'assistant',
              content: 'Done',
              reasoning_content: 'Inspecting the supplied image.',
              tool_calls: [
                {
                  id: 'tool-1',
                  function: {
                    name: 'unknown.future_tool',
                    arguments: JSON.stringify({ payload: 'x'.repeat(9_000) }),
                  },
                },
                { id: 'image-tool', function: { name: 'image_generate', arguments: '{}' } },
              ],
            },
            {
              id: 'tool-result-1',
              role: 'tool',
              tool_call_id: 'tool-1',
              tool_name: 'unknown.future_tool',
              content: JSON.stringify({ result: 'x'.repeat(9_000) }),
            },
            {
              id: 'image-result',
              role: 'tool',
              tool_call_id: 'image-tool',
              tool_name: 'image_generate',
              content: JSON.stringify({ image_path: '/tmp/generated.png' }),
            },
          ],
        },
      })
      return
    }
    if (url.pathname.endsWith('/export')) {
      await route.fulfill({ json: { format: 'hermes-native', session_id: 'session-1' } })
      return
    }
    if (url.pathname === '/api/hermes/media') {
      await route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><rect width="480" height="320" fill="#398bb8"/></svg>',
      })
      return
    }
    if (url.pathname === '/api/hermes/sessions/session-1') {
      await route.fulfill({ json: { title: 'Hermes E2E', archived, model: 'test-model' } })
      return
    }
    if (url.pathname === '/api/hermes/model-options') {
      await route.fulfill({
        json: {
          provider: 'test-provider',
          model: 'test-model',
          providers: [
            {
              slug: 'test-provider',
              name: 'Test Provider',
              models: ['test-model'],
              capabilities: { 'test-model': { reasoning: true, fast: true } },
            },
          ],
        },
      })
      return
    }
    if (url.pathname === '/api/hermes/capabilities') {
      await route.fulfill({
        json: { compatible: true, transcription: false, playback: false, maxRecordingSeconds: 120 },
      })
      return
    }
    if (url.pathname === '/api/hermes/archive') {
      archiveRequests++
      archived = true
      await route.fulfill({ json: { archived: true } })
      return
    }
    if (url.pathname === '/api/hermes/decision') {
      await route.fulfill({ json: { accepted: true } })
      return
    }
    await route.fulfill({ status: 404, json: { error: `Unhandled Hermes mock: ${url.pathname}` } })
  })
  const workspaceId = `hermes-e2e-${Date.now()}`
  await seedWorkspace(workspaceId, [
    {
      id: 'hermes-window',
      type: 'hermes',
      title: '20260808_212600_f9c4f6',
      source: { kind: 'local' },
      initialState: {},
      hermes: { sessionId: 'session-1', readOnly: false },
      layout: { bounds: { x: 40, y: 40, width: 760, height: 620 }, zIndex: 1 },
    },
  ])
  await page.goto(`/workspace?ws=${workspaceId}`)

  const chat = page.getByTestId('hermes-chat-pane')
  await expect(chat).toBeVisible()
  await expect(chat.getByText('Inspect this')).toBeVisible()
  await expect(chat.getByText(/@image:/)).toHaveCount(0)
  await expect(chat.getByAltText('Hermes attachment')).toBeVisible()
  expect((await chat.getByAltText('Hermes attachment').boundingBox())!.width).toBeLessThanOrEqual(
    144,
  )
  await chat.getByAltText('Hermes attachment').click()
  const imagePreview = chat.getByRole('dialog', { name: 'Hermes image preview' })
  await expect(imagePreview).toBeVisible()
  const viewport = page.viewportSize()!
  const chatBox = (await chat.boundingBox())!
  const previewBox = (await imagePreview.boundingBox())!
  expect(previewBox.width).toBeLessThanOrEqual(viewport.width)
  expect(previewBox.x).toBeGreaterThanOrEqual(0)
  expect(previewBox.height).toBeLessThanOrEqual(viewport.height)
  expect(previewBox.y).toBeGreaterThanOrEqual(0)
  await imagePreview.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(chat.locator('.cm-md-strong').filter({ hasText: 'Inspect' })).toBeVisible()
  await expect(page.locator('.workspace-tab-strip').getByText('Hermes E2E')).toBeVisible()
  expect((await chat.getByPlaceholder('Message Hermes…').boundingBox())!.height).toBeLessThan(60)
  expect((await chat.getByTestId('hermes-composer').boundingBox())!.height).toBeLessThan(55)
  await expect(chat.getByTestId('hermes-composer')).toHaveCSS('border-top-left-radius', '10px')
  const composerInputBox = (await chat.getByPlaceholder('Message Hermes…').boundingBox())!
  const sendButtonBox = (await chat.getByRole('button', { name: 'Send' }).boundingBox())!
  expect(
    Math.abs(
      composerInputBox.y +
        composerInputBox.height / 2 -
        (sendButtonBox.y + sendButtonBox.height / 2),
    ),
  ).toBeLessThan(1)
  await expect(chat.getByPlaceholder('Message Hermes…')).toHaveCSS('scrollbar-width', 'none')
  expect(
    await chat
      .getByPlaceholder('Message Hermes…')
      .evaluate((element) => element.scrollHeight <= element.clientHeight),
  ).toBe(true)
  expect(
    await chat.getByTestId('hermes-composer').locator(':scope > div.flex > button').count(),
  ).toBeLessThanOrEqual(3)
  expect(
    (await chat
      .getByRole('button', { name: /Reasoning/ })
      .first()
      .boundingBox())!.height,
  ).toBeLessThan(36)
  await expect(
    chat
      .getByTestId('hermes-message-actions')
      .last()
      .getByRole('button', { name: 'Message actions' }),
  ).toHaveCSS('opacity', '0')
  const transcriptBeforeActions = await chat
    .getByTestId('hermes-transcript')
    .evaluate((element) => ({ scrollHeight: element.scrollHeight, scrollTop: element.scrollTop }))
  await chat
    .getByTestId('hermes-message-actions')
    .last()
    .getByRole('button', { name: 'Message actions' })
    .click()
  await expect
    .poll(() =>
      chat
        .getByTestId('hermes-transcript')
        .evaluate((element) => ({
          scrollHeight: element.scrollHeight,
          scrollTop: element.scrollTop,
        })),
    )
    .toEqual(transcriptBeforeActions)
  const actionsBox = (await chat.getByTestId('hermes-message-actions').last().boundingBox())!
  expect(actionsBox.x).toBeGreaterThanOrEqual(chatBox.x)
  expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(chatBox.x + chatBox.width)
  expect(
    await chat
      .getByTestId('hermes-transcript')
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true)
  await chat.getByPlaceholder('Message Hermes…').click()
  await expect(chat.getByTestId('hermes-message-actions').last()).not.toHaveAttribute('open', '')
  await expect(chat.getByRole('button', { name: 'Rename' })).toBeHidden()
  await expect(page.locator('.workspace-tab-strip svg.text-violet-500')).toBeVisible()
  await expect(chat.getByText('unknown.future_tool')).toHaveCount(1)
  await chat
    .getByText(/Reasoning/)
    .first()
    .click()
  await chat.getByText('image_generate', { exact: true }).click()
  const toolImage = chat.getByRole('img', { name: 'image_generate', exact: true })
  await expect(toolImage).toBeVisible()
  const imageBox = (await toolImage.boundingBox())!
  const imageButton = toolImage.locator('..')
  const buttonBox = (await imageButton.boundingBox())!
  expect(imageBox.height).toBeGreaterThan(100)
  expect(buttonBox.height).toBeGreaterThanOrEqual(imageBox.height)
  await expect(imageButton).toHaveCSS('padding-left', '0px')
  await chat.getByText('unknown.future_tool').click()
  await expect(chat.getByRole('button', { name: 'Expand full output' })).toBeVisible()
  await chat.getByRole('button', { name: 'Expand full output' }).click()
  await expect(chat.getByRole('button', { name: 'Collapse output' })).toBeVisible()
  await chat.getByRole('button', { name: 'Chat options', exact: true }).click()
  await expect(chat.getByRole('button', { name: 'Hermes model' })).toBeVisible()
  await expect(chat.getByRole('button', { name: 'Toggle Fast mode' })).toBeVisible()
  await chat.getByRole('button', { name: 'Chat options', exact: true }).click()
  await expect(chat.getByRole('button', { name: 'Record voice prompt' })).toHaveCount(0)
  await expect(chat.getByRole('button', { name: 'Refresh' })).toHaveCount(0)

  await chat
    .locator('input[type=file]')
    .setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Hermes attachment'),
    })
  await expect(chat.getByLabel('Attachments').getByText('notes.txt')).toBeVisible()
  await page.evaluate(() => {
    ;(window as any).__emitHermesEvent({
      params: {
        durable_session_id: 'session-1',
        type: 'approval.request',
        payload: { description: 'Allow safe action?', choices: ['once', 'deny'] },
      },
    })
  })
  await expect(chat.getByText('Allow safe action?')).toBeVisible()
  await chat.getByRole('button', { name: 'once' }).click()
  await expect(chat.getByText('Allow safe action?')).toHaveCount(0)

  const download = page.waitForEvent('download')
  await chat.getByRole('button', { name: 'Chat options', exact: true }).click()
  await chat.getByRole('button', { name: 'Export' }).click()
  expect((await download).suggestedFilename()).toBe('Hermes-E2E.json')

  await chat.getByRole('button', { name: 'Archive' }).click()
  await expect.poll(() => archiveRequests).toBe(1)
  await expect(chat.getByText('Archived session — read only')).toBeVisible()
  await expect(chat.getByRole('button', { name: 'Restore' })).toBeVisible()
})

test('matches Hermes Desktop optimistic, streaming, and stick-to-bottom behavior', async () => {
  let historyRequests = 0
  let releaseTurn!: () => void
  const turnGate = new Promise<void>((resolve) => {
    releaseTurn = resolve
  })
  await page.route('**/api/hermes/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/messages')) {
      historyRequests++
      await route.fulfill({
        json: {
          messages: [
            ...Array.from({ length: 30 }, (_, index) => ({
              id: `message-${index}`,
              role: 'assistant',
              content: `Transcript row ${index}\n${'content '.repeat(12)}`,
            })),
          ],
        },
      })
      return
    }
    if (url.pathname === '/api/hermes/sessions/session-stable') {
      await route.fulfill({ json: { title: 'Stable session', archived: false } })
      return
    }
    if (url.pathname === '/api/hermes/capabilities') {
      await route.fulfill({ json: { compatible: true, transcription: false, playback: false } })
      return
    }
    if (url.pathname === '/api/hermes/model-options') {
      await route.fulfill({ json: { providers: [] } })
      return
    }
    if (url.pathname === '/api/hermes/turn') {
      await turnGate
      await route.fulfill({ json: { sessionId: 'session-stable', accepted: true } })
      return
    }
    await route.fulfill({ status: 404, json: { error: `Unhandled Hermes mock: ${url.pathname}` } })
  })
  const workspaceId = `hermes-stable-${Date.now()}`
  await seedWorkspace(workspaceId, [
    {
      id: 'hermes-stable',
      type: 'hermes',
      title: 'session-stable',
      source: { kind: 'local' },
      initialState: {},
      hermes: { sessionId: 'session-stable', readOnly: false },
      layout: { bounds: { x: 20, y: 20, width: 680, height: 520 }, zIndex: 1 },
    },
  ])
  await mockHermesEvents()
  await page.goto(`/workspace?ws=${workspaceId}`)
  const chat = page.getByTestId('hermes-chat-pane')
  const transcript = chat.getByTestId('hermes-transcript')
  await expect(chat.getByText('Transcript row 29')).toBeVisible()
  const initialHistoryRequests = historyRequests
  await transcript.evaluate((element) => {
    let mutations = 0
    const observer = new MutationObserver((records) => {
      mutations += records.length
    })
    observer.observe(element, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    })
    ;(window as any).__hermesTranscriptMutations = () => mutations
    ;(window as any).__stopHermesTranscriptObserver = () => observer.disconnect()
  })
  await page.evaluate(() => (window as any).__reopenHermesEvents())
  await expect.poll(() => historyRequests).toBeGreaterThan(initialHistoryRequests)
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => (window as any).__hermesTranscriptMutations())).toBe(0)
  await page.evaluate(() => (window as any).__stopHermesTranscriptObserver())
  const historyRequestsAfterRefresh = historyRequests
  const composer = chat.getByPlaceholder('Message Hermes…')
  await composer.fill('Immediate optimistic prompt')
  await chat.getByRole('button', { name: 'Send' }).click()
  await expect(chat.getByText('Immediate optimistic prompt', { exact: true })).toBeVisible()
  await expect(chat.getByTestId('hermes-awaiting-response')).toBeVisible()

  await page.evaluate(() =>
    (window as any).__emitHermesEvent({
      params: {
        durable_session_id: 'session-rotated',
        previous_durable_session_id: 'session-stable',
        type: 'session.info',
        payload: { running: true },
      },
    }),
  )
  releaseTurn()
  const emit = (type: string, payload: Record<string, unknown> = {}) =>
    page.evaluate(
      ({ type, payload }) =>
        (window as any).__emitHermesEvent({
          params: { durable_session_id: 'session-rotated', type, payload },
        }),
      { type, payload },
    )
  await emit('message.start')
  await expect(chat.getByTestId('hermes-awaiting-response')).toBeVisible()
  await emit('session.info', { running: true })
  await emit('message.delta', { text: 'First streamed chunk' })
  const streamMessage = chat.locator('[id^="hermes-msg-assistant-stream-"]')
  await expect(streamMessage).toContainText('First streamed chunk')
  await expect(streamMessage.getByLabel('Hermes is working')).toBeVisible()
  await streamMessage.evaluate((element) => {
    ;(window as any).__stableHermesStreamNode = element
  })

  await transcript.dispatchEvent('wheel', { deltaY: -100 })
  await transcript.evaluate((element) => {
    element.scrollTop = 0
  })
  await emit('tool.start', {
    tool_id: 'tool-1',
    name: 'vision_analyze',
    args: { path: 'image.png' },
  })
  await emit('tool.complete', { tool_id: 'tool-1', name: 'vision_analyze', result: { ok: true } })
  await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBeLessThan(3)
  expect(
    await streamMessage.evaluate((element) => element === (window as any).__stableHermesStreamNode),
  ).toBe(true)

  await transcript.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  await emit('message.delta', { text: ' and more text' })
  await expect(streamMessage).toContainText('First streamed chunk and more text')
  await expect
    .poll(() =>
      transcript.evaluate(
        (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(3)
  await emit('session.info', { running: true })
  await emit('message.complete', { text: 'Final streamed answer' })
  await expect(streamMessage).toContainText('Final streamed answer')
  await expect(streamMessage.getByLabel('Hermes is working')).toHaveCount(0)
  await expect(chat.getByText('Immediate optimistic prompt', { exact: true })).toBeVisible()
  expect(historyRequests).toBe(historyRequestsAfterRefresh)

  await expect
    .poll(() =>
      page.evaluate(async (id) => {
        const clientId = sessionStorage.getItem('workspace-client-id')
        const response = await fetch(
          `/api/workspaces?clientId=${encodeURIComponent(clientId ?? '')}`,
        )
        const registry = (await response.json()) as {
          records?: Record<
            string,
            { snapshot?: { windows?: Array<{ hermes?: { sessionId?: string } }> } }
          >
        }
        return registry.records?.[id]?.snapshot?.windows?.[0]?.hermes?.sessionId
      }, workspaceId),
    )
    .toBe('session-rotated')
})

test('pages older history and opens externally active sessions in observer mode', async () => {
  await mockHermesEvents()
  const offsets: string[] = []
  await page.route('**/api/hermes/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/messages')) {
      offsets.push(url.searchParams.get('offset') ?? '')
      const offset = Number(url.searchParams.get('offset'))
      await route.fulfill({
        json: {
          data:
            offset === 0
              ? Array.from({ length: 100 }, (_, index) => ({
                  id: `recent-${index}`,
                  role: 'assistant',
                  content: `Recent ${index}`,
                }))
              : [{ id: 'oldest', role: 'user', content: 'Oldest paged message' }],
        },
      })
      return
    }
    if (url.pathname === '/api/hermes/sessions/session-paged') {
      await route.fulfill({
        json: {
          title: 'Paged session',
          archived: false,
          externallyActive: true,
          source: 'desktop',
        },
      })
      return
    }
    if (url.pathname === '/api/hermes/capabilities') {
      await route.fulfill({ json: { compatible: true, transcription: false, playback: false } })
      return
    }
    if (url.pathname === '/api/hermes/model-options') {
      await route.fulfill({ json: { providers: [] } })
      return
    }
    if (url.pathname === '/api/hermes/events') {
      await route.fulfill({
        contentType: 'text/event-stream',
        body: 'data: {"type":"connected"}\n\n',
      })
      return
    }
    await route.fulfill({ status: 404, json: { error: `Unhandled Hermes mock: ${url.pathname}` } })
  })
  const workspaceId = `hermes-paging-${Date.now()}`
  await seedWorkspace(workspaceId, [
    {
      id: 'hermes-paged',
      type: 'hermes',
      title: 'session-paged',
      source: { kind: 'local' },
      initialState: {},
      hermes: { sessionId: 'session-paged', readOnly: false },
      layout: { bounds: { x: 20, y: 20, width: 760, height: 620 }, zIndex: 1 },
    },
  ])
  await page.goto(`/workspace?ws=${workspaceId}`)
  const chat = page.getByTestId('hermes-chat-pane')
  await expect(chat.getByText('Active in desktop — observer mode')).toBeVisible()
  await expect(chat.getByRole('button', { name: 'Take over' })).toBeVisible()
  await expect(chat.getByText('Oldest paged message')).toHaveCount(0)
  await chat.getByRole('button', { name: 'Load older messages' }).click()
  await expect(chat.getByText('Oldest paged message')).toHaveCount(1)
  expect(offsets).toContain('100')
  await expect(chat.getByRole('button', { name: 'Load older messages' })).toHaveCount(0)
  const historyRefresh = page.waitForResponse('**/api/hermes/sessions/session-paged/messages?*')
  await page.evaluate(() => (window as any).__reopenHermesEvents())
  await historyRefresh
  await expect(chat.getByText('Oldest paged message')).toHaveCount(1)
  await chat.getByRole('button', { name: 'Take over' }).click()
  await expect(chat.getByPlaceholder('Message Hermes…')).toBeEnabled()
  const refreshed = page.waitForResponse('**/api/hermes/sessions/session-paged')
  await page.evaluate(() => (window as any).__reopenHermesEvents())
  await refreshed
  await expect(chat.getByPlaceholder('Message Hermes…')).toBeEnabled()
})

test('keeps the Hermes project dialog compact inside its browser window', async () => {
  let gatewayRequests = 0
  await page.route('**/api/files?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('dir') !== 'Hermes Sessions') {
      await route.continue()
      return
    }
    await route.fulfill({
      json: {
        files: [],
        virtualDirectory: {
          provider: 'hermes',
          kind: 'root',
          path: 'Hermes Sessions',
          capabilities: ['createFile', 'createFolder'],
          offset: 0,
          pageSize: 200,
          total: 0,
        },
        virtualEntries: {},
      },
    })
  })
  await page.route('**/api/virtual-directory/fs?*', (route) => {
    gatewayRequests += 1
    return route.fulfill({ json: { entries: [] } })
  })
  const workspaceId = `hermes-project-dialog-${Date.now()}`
  await seedWorkspace(workspaceId, [
    {
      id: 'hermes-browser',
      type: 'browser',
      title: 'Hermes Sessions',
      source: { kind: 'local' },
      initialState: { dir: 'Hermes Sessions' },
      layout: { bounds: { x: 30, y: 30, width: 760, height: 560 }, zIndex: 1 },
    },
  ])
  await page.goto(`/workspace?ws=${workspaceId}`)
  const createProject = page.getByRole('button', { name: 'Create new project' })
  await expect(createProject).toBeVisible()
  expect(gatewayRequests).toBe(0)
  await createProject.click()
  await expect.poll(() => gatewayRequests).toBe(1)
  const dialog = page.getByRole('dialog', { name: 'Create Hermes project' })
  await expect(dialog).toBeVisible()
  const browser = dialog.locator(
    'xpath=ancestor::div[contains(@class,"workspace-window-content")][1]',
  )
  await dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished))
  })
  const browserBox = (await browser.boundingBox())!
  const dialogBox = (await dialog.boundingBox())!
  expect(dialogBox.height).toBeLessThan(400)
  expect(dialogBox.y).toBeGreaterThanOrEqual(browserBox.y)
  expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(browserBox.y + browserBox.height)
  await expect(dialog.getByText('Additional directories')).toBeVisible()
  await expect(dialog.locator('textarea')).toBeHidden()
})

test('uses in-window Hermes project actions with gateway-backed choices', async () => {
  const actions: Array<Record<string, unknown>> = []
  const files = [
    {
      name: 'Project Alpha',
      path: 'Hermes Sessions/project/project-a',
      type: 'folder',
      size: 0,
      extension: '',
      isDirectory: true,
      isVirtual: true,
    },
    {
      name: 'Loose session',
      path: 'Hermes Sessions/session/session-loose',
      type: 'other',
      size: 0,
      extension: '',
      isDirectory: false,
      isVirtual: true,
    },
  ]
  const virtualEntries = {
    'Hermes Sessions/project/project-a': {
      provider: 'hermes',
      kind: 'project',
      id: 'project-a',
      capabilities: [
        'open',
        'addProjectFolder',
        'removeProjectFolder',
        'setPrimaryFolder',
        'setAppearance',
      ],
      metadata: {
        primary_path: 'C:/work/alpha',
        folders: [{ path: 'C:/work/alpha', is_primary: true }],
      },
      appearance: { icon: 'Folder', tone: 'indigo' },
    },
    'Hermes Sessions/session/session-loose': {
      provider: 'hermes',
      kind: 'session',
      id: 'session-loose',
      capabilities: ['open', 'moveToProject'],
      appearance: { icon: 'agent-session', tone: 'violet' },
    },
  }
  await page.route('**/api/files?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('dir') !== 'Hermes Sessions') return route.continue()
    await route.fulfill({
      json: {
        files,
        virtualDirectory: {
          provider: 'hermes',
          kind: 'root',
          path: 'Hermes Sessions',
          capabilities: ['createFile', 'createFolder'],
          offset: 0,
          pageSize: 200,
          total: files.length,
        },
        virtualEntries,
      },
    })
  })
  await page.route('**/api/virtual-directory/action', async (route) => {
    actions.push(route.request().postDataJSON())
    await route.fulfill({ json: {} })
  })
  const workspaceId = `hermes-actions-${Date.now()}`
  await seedWorkspace(workspaceId, [
    {
      id: 'hermes-browser',
      type: 'browser',
      title: 'Hermes Sessions',
      source: { kind: 'local' },
      initialState: { dir: 'Hermes Sessions' },
      layout: { bounds: { x: 30, y: 30, width: 760, height: 560 }, zIndex: 1 },
    },
  ])
  await page.goto(`/workspace?ws=${workspaceId}`)

  await page.getByText('Loose session', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Move to project/ }).click()
  const moveDialog = page.getByRole('dialog', { name: 'Move to Hermes project' })
  await expect(moveDialog).toBeVisible()
  await expect(moveDialog.getByRole('button', { name: 'Project' })).toContainText('Project Alpha')
  await moveDialog.getByRole('button', { name: 'Move' }).click()
  await expect.poll(() => actions.length).toBe(1)
  expect(actions[0]).toMatchObject({ action: 'moveToProject', name: 'Project Alpha' })
  await expect(moveDialog).toBeHidden()

  await page
    .getByRole('rowgroup')
    .getByText('Project Alpha', { exact: true })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Appearance/ }).click()
  const appearanceDialog = page.getByRole('dialog', { name: 'Project appearance' })
  await expect(appearanceDialog).toBeVisible()
  await appearanceDialog.getByRole('button', { name: 'Star' }).click()
  await appearanceDialog.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => actions.length).toBe(2)
  expect(actions[1]).toMatchObject({ action: 'setAppearance', metadata: { icon: 'Star' } })
})

test('opens Hermes sessions from Media Center in a fullscreen chat dialog', async () => {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__INITIAL_DATA__', {
      configurable: true,
      get: () => undefined,
      set: () => {},
    })
  })
  await page.route('**/api/files?*', async (route) => {
    const url = new URL(route.request().url())
    const dir = url.searchParams.get('dir') ?? ''
    if (dir === '') {
      await route.fulfill({
        json: {
          files: [
            {
              name: 'Hermes Sessions',
              path: 'Hermes Sessions',
              type: 'folder',
              size: 0,
              extension: '',
              isDirectory: true,
              isVirtual: true,
            },
          ],
          virtualEntries: {
            'Hermes Sessions': {
              provider: 'hermes',
              kind: 'root',
              capabilities: ['open'],
              appearance: { icon: 'agent-directory', tone: 'violet' },
            },
          },
        },
      })
      return
    }
    if (dir === 'Hermes Sessions') {
      await route.fulfill({
        json: {
          files: [
            {
              name: 'Media Hermes',
              path: 'Hermes Sessions/session/session-media',
              type: 'other',
              size: 0,
              extension: '',
              isDirectory: false,
              isVirtual: true,
            },
          ],
          virtualDirectory: {
            provider: 'hermes',
            kind: 'root',
            path: 'Hermes Sessions',
            capabilities: ['createFile', 'createFolder'],
            offset: 0,
            pageSize: 200,
            total: 1,
          },
          virtualEntries: {
            'Hermes Sessions/session/session-media': {
              provider: 'hermes',
              kind: 'session',
              id: 'session-media',
              capabilities: ['open'],
              openTarget: {
                provider: 'hermes',
                type: 'hermesSession',
                sessionId: 'session-media',
                readOnly: false,
              },
            },
          },
        },
      })
      return
    }
    await route.continue()
  })
  await page.route('**/api/hermes/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/messages')) {
      await route.fulfill({
        json: { messages: [{ id: 'assistant-1', role: 'assistant', content: 'Media chat ready' }] },
      })
      return
    }
    if (url.pathname === '/api/hermes/sessions/session-media') {
      await route.fulfill({ json: { title: 'Media Hermes', archived: false } })
      return
    }
    if (url.pathname === '/api/hermes/model-options') {
      await route.fulfill({ json: { providers: [] } })
      return
    }
    if (url.pathname === '/api/hermes/capabilities') {
      await route.fulfill({ json: {} })
      return
    }
    await route.fulfill({ status: 404, json: { error: `Unhandled Hermes mock: ${url.pathname}` } })
  })
  await page.route('**/api/virtual-directory/action', async (route) => {
    const body = route.request().postDataJSON() as { action?: string }
    if (body.action === 'createFile') {
      await route.fulfill({
        json: {
          openTarget: {
            provider: 'hermes',
            type: 'hermesDraft',
            projectPath: null,
            readOnly: false,
          },
        },
      })
      return
    }
    await route.fulfill({ status: 400, json: { error: `Unexpected action: ${body.action}` } })
  })

  await page.goto('/')
  await page.getByText('Hermes Sessions', { exact: true }).click()
  await page.getByText('Media Hermes', { exact: true }).click()

  const dialog = page.getByRole('dialog').filter({ hasText: 'Media Hermes' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Close Hermes chat' })).toBeFocused()
  await expect(dialog.getByTestId('hermes-chat-pane')).toBeVisible()
  await expect(dialog.getByText('Media chat ready')).toBeVisible()
  await page.keyboard.press('Control+f')
  await expect(dialog.getByPlaceholder('Find in chat')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog.getByPlaceholder('Find in chat')).toBeHidden()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await page.getByRole('button', { name: 'Create new session' }).click()
  const draftDialog = page.getByRole('dialog').filter({ hasText: 'Untitled session' })
  await expect(draftDialog).toBeVisible()
  const composer = draftDialog.getByPlaceholder('Message Hermes…')
  await expect(composer).toBeEnabled()
  await composer.fill('Keep this unsent prompt')
  await draftDialog.getByRole('button', { name: 'Close Hermes chat' }).click()

  const discardDialog = page.getByRole('alertdialog', { name: 'Discard unsent draft?' })
  await expect(discardDialog).toBeVisible()
  await discardDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(draftDialog).toBeVisible()
  await expect(composer).toHaveValue('Keep this unsent prompt')

  await draftDialog.getByRole('button', { name: 'Close Hermes chat' }).click()
  await discardDialog.getByRole('button', { name: 'Discard' }).click()
  await expect(draftDialog).toBeHidden()
})

test('reports failed slash commands without losing the draft or raising unhandled errors', async () => {
  await mockHermesEvents()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/api/hermes/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/messages')) return route.fulfill({ json: { messages: [] } })
    if (path === '/api/hermes/sessions/command-errors')
      return route.fulfill({ json: { title: 'Command errors', archived: false } })
    if (path.endsWith('/export') || path.endsWith('/rename') || path.endsWith('/branch'))
      return route.fulfill({ status: 503, json: { error: `Failed ${path.split('/').at(-1)}` } })
    return route.fulfill({ json: { providers: [], items: [] } })
  })
  const id = `hermes-command-errors-${Date.now()}`
  await seedWorkspace(id, [
    {
      id: 'hermes-command-errors-window',
      type: 'hermes',
      title: 'Command errors',
      source: { kind: 'local' },
      initialState: {},
      hermes: { sessionId: 'command-errors', readOnly: false },
      layout: { bounds: { x: 40, y: 40, width: 760, height: 620 }, zIndex: 1 },
    },
  ])
  await page.goto(`/workspace?ws=${id}`)
  const chat = page.getByTestId('hermes-chat-pane')
  const composer = chat.getByPlaceholder('Message Hermes…')
  await expect(composer).toBeEnabled()
  for (const [command, operation] of [
    ['/title New title', 'rename'],
    ['/branch New branch', 'branch'],
    ['/export', 'export'],
  ]) {
    await composer.fill(command!)
    await chat.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(chat.getByText(`Failed ${operation}`, { exact: true })).toBeVisible()
    await expect(composer).toHaveValue(command!)
  }
  expect(errors).toEqual([])
})
