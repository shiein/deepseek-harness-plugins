import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AcpRemoteService } from '../../src/remote/service.ts'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { connectFreshWorkspace, writeComposerDraft } from '#host-support'
import { lanBrowserOptions, launchBrowser, newEnglishPage, type TestBrowser } from './browser.ts'
import { launchAdapterWorld, root, type AdapterWorld } from './scaffold.ts'
import { required } from './required.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import { handoffWorkspaces } from '../../src/host/handoff/destination.ts'
import { dockSessionBeside } from './session-panel.ts'
import { openAcpPluginDetail, returnToConversation } from './plugin-panel.helpers.ts'
import type { Page } from 'playwright'
import { CREATOR_PLAN, type CreatorRecord } from '../mock-agent/creator-turn.ts'
import { OPTIONAL_TOOL_PLAN, type OptionalToolRecord } from '../mock-agent/optional-tools-turn.ts'
import { callResult } from './optional-tool-world.ts'

class HandoffSource extends LlmAdapter {
  summaries = 0
  override providerInfo(provider: string) {
    return { id: provider, name: 'Handoff source' }
  }
  override async listModels(provider: string) {
    return ['source-model', 'other-default'].map((id) => ({ provider, id, name: id }))
  }
  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model, context: { contextWindow: 128000 } }
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const summary = options.messages.some(
      (m) => m.role === 'user' && m.source?.kind === 'acp-handoff' && m.source.part === 'summary',
    )
    if (summary) this.summaries++
    yield {
      type: 'text-delta',
      index: 0,
      text: summary ? 'Generated brief containing SOURCE_ONLY' : 'Source session ready.',
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function prepare(host: AdapterWorld, page: Page, scenario: string, browser: TestBrowser) {
  const provider = 'handoff-fixture'
  const log = join(host.workspaceCwd, 'handoff-target.log')
  const sourceAdapter = new HandoffSource()
  const targetPrompts = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter((line) => line.includes('regression prompt='))
      : []
  host.ctx.effect(() => host.ctx.llm.registerAdapter([provider], sourceAdapter))
  await host.ctx.settings.replace('dsh-acp-adapter', {
    agents: {
      codex: {
        name: 'Handoff target',
        command: process.execPath,
        args: [join(root, 'test/mock-agent/mock-agent.ts')],
        env: {
          HOME: host.workspaceCwd,
          MOCK_PROFILE: 'codex',
          MOCK_SCENARIO: 'regression',
          MOCK_LOG: log,
          ...(scenario === 'search' && { MOCK_OPTIONAL_TOOL_RESULTS: join(host.workspaceCwd, 'handoff-search.jsonl') }),
          ...(scenario.startsWith('history') && {
            MOCK_CREATOR_RESULTS: join(host.workspaceCwd, 'history-reads.jsonl'),
          }),
        },
      },
    },
  })
  await expect.poll(() => host.ctx.llm.listProviders().some((route) => route.id === 'acp-codex')).toBe(true)
  await host.ctx.agentDefaultModel.saveSelection({ provider, model: 'source-model' })
  const trace: string[] = []
  const evidence = process.env.DSH_E2E_EVIDENCE_DIR
  if (evidence) {
    mkdirSync(evidence, { recursive: true })
    page.on('pageerror', (err) => trace.push(err.message))
    page.on('response', (response) => {
      if (!response.url().includes('/api/dshAcp/handoff')) return
      void response
        .json()
        .then((frame) => {
          const result = frame.result
          trace.push(
            JSON.stringify({
              command: response.request().postDataJSON().payload.args.command.kind,
              phase: result?.value?.phase,
              target: result?.value?.destinationSessionId,
              error: result?.error?.code,
              message: result?.error?.message,
            }),
          )
          writeFileSync(join(evidence, `handoff-${scenario}-rpcs.jsonl`), trace.join('\n'))
        })
        .catch(() => {})
    })
  }
  await page.goto(host.authenticatedUrl)
  await connectFreshWorkspace(page, host.workspaceCwd)
  const settled = host.whenTurnSettled()
  await writeComposerDraft(page, page.locator('[data-composer-input]').first(), 'Please discuss SOURCE_ONLY.')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  const sourceId = await settled
  await page.getByText('Source session ready.', { exact: true }).waitFor()
  await writeComposerDraft(page, page.locator('[data-composer-input]').first(), 'My unsent source draft')
  const originalDefault = { provider, model: 'other-default' }
  await host.ctx.agentDefaultModel.saveSelection(originalDefault)
  const defaultSettings = () =>
    required(host.ctx.settings.describe({ redactSecrets: true }).find((entry) => entry.ns === 'agent-default-model'))
  const source = page.locator(`[data-conversation-session="${sourceId}"]:visible`)
  const active = page.locator('[data-conversation-session]:visible').first()
  const dialog = page.getByRole('dialog', { name: /^Switch to .*Mock Model B$/ })
  const blank = dialog.getByRole('button', { name: 'Start blank', exact: true })
  const handoff = dialog.getByRole('button', { name: 'Hand off session', exact: true })
  const editor = page.locator('[data-acp-handoff-editor]')
  const documentField = editor.getByRole('textbox', { name: 'Handoff document', exact: true })
  const choose = async (direct = false) => {
    const revision = defaultSettings().revision
    await source.getByRole('button', { name: /^Select model/ }).click()
    await page.getByRole('menuitem', { name: /^Model/ }).click()
    await page.getByRole('menuitemradio', { name: 'Mock Model B', exact: true }).click()
    const switchBar = source.locator('[data-acp-switch]')
    const nativeInput = source.locator('[data-composer-input]')
    if (direct) {
      if (scenario === 'direct-retry') {
        const recovery = source.locator('[data-acp-switch-recovery]')
        await recovery.getByRole('alert').waitFor({ timeout: 5000 })
        expect(await dialog.count()).toBe(0)
        expect(targetPrompts()).toHaveLength(0)
        await recovery.getByRole('button', { name: 'Retry', exact: true }).click()
      }
      await switchBar.or(dialog).first().waitFor()
      expect(await dialog.count()).toBe(0)
      expect(await switchBar.locator('textarea').count()).toBe(0)
      await expect.poll(() => nativeInput.evaluate((el) => el === document.activeElement)).toBe(true)
    } else {
      await source.getByRole('button', { name: 'Other switch options' }).click()
      await blank.waitFor()
    }
    // The native picker and its compensation each save the profile and reconcile the Loader.
    // A read between those two writes can still see either the initial or provisional default.
    await expect
      .poll(
        () => {
          const saved = defaultSettings()
          return {
            bothWritesObserved: saved.revision >= revision + 2,
            saved: saved.user,
            active: host.ctx.agentDefaultModel.currentSelection(),
          }
        },
        { timeout: 10_000, message: 'native model picker save and restoration' },
      )
      .toEqual({ bothWritesObserved: true, saved: originalDefault, active: originalDefault })
  }
  const expectOriginalDefault = (checkpoint: string) => {
    expect(defaultSettings().user, checkpoint).toEqual(originalDefault)
    expect(host.ctx.agentDefaultModel.currentSelection(), checkpoint).toEqual(originalDefault)
  }
  const backToSource = async () => {
    await page.locator(`[data-row-key="session:${sourceId}"]`).click()
    await source.getByRole('button', { name: /^Select model, current source-model/ }).waitFor()
    expect(await source.locator('[data-composer-input]').innerText()).toBe('My unsent source draft')
  }
  const hasHistoryTool = async (id: string) => {
    const agent = required(host.ctx.agents.get(SessionId(id)))
    return host.ctx.tools.get('read_handoff_history', agent) !== undefined
  }
  const preview = async () => {
    await handoff.click()
    await expect.poll(() => documentField.inputValue({ timeout: 10000 })).toBe('Generated brief containing SOURCE_ONLY')
    expect(await editor.getByRole('checkbox').isChecked()).toBe(false)
    const id = required(await active.getAttribute('data-conversation-session'))
    expect(id).not.toBe(sourceId)
    expect(await hasHistoryTool(id)).toBe(false)
    return id
  }

  return {
    host,
    browser,
    page,
    source,
    active,
    sourceId,
    dialog,
    blank,
    handoff,
    editor,
    documentField,
    sourceAdapter,
    targetPrompts,
    choose,
    backToSource,
    hasHistoryTool,
    preview,
    expectOriginalDefault,
    evidence,
  }
}

async function enterSourceCheckout(host: AdapterWorld, sourceId: string) {
  const registry = required(handoffWorkspaces(host.ctx))
  const project = required(registry.resolveBySession(SessionId(sourceId)))
  const cwd = registry.environments.mainDirectory(project.defaultEnvironmentId)
  const reference = join(host.workspaceCwd, 'handoff-reference')
  mkdirSync(reference)
  await registry.environments.setResources(project.defaultEnvironmentId, [
    { kind: 'dir', path: cwd },
    { kind: 'dir', path: reference },
  ])
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '--quiet')
  git(
    '-c',
    'user.name=DSH Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'base',
  )
  const checkout = join(cwd, 'feature-checkout')
  git('worktree', 'add', '--quiet', '--detach', checkout)
  const agent = required(host.ctx.agents.get(SessionId(sourceId)))
  return { project, cwd, checkout: await host.ctx.workingDirectory.set(agent, checkout) }
}

async function withHandoff(scenario: string, run: (fixture: Awaited<ReturnType<typeof prepare>>) => Promise<void>) {
  const remoteAuthority = scenario === 'blank' && !process.env.DSH_E2E_ELECTRON ? 'acp-lan.test' : undefined
  const host = await launchAdapterWorld({
    remoteAuthority,
    optionalBundles: scenario === 'search' ? ['session-search'] : [],
  })
  let browser: TestBrowser | undefined
  try {
    browser = await launchBrowser({
      headless: true,
      ...lanBrowserOptions(remoteAuthority),
    })
    const page = await newEnglishPage(browser)
    const fixture = await prepare(host, page, scenario, browser)
    if (remoteAuthority)
      expect(await page.evaluate(() => [window.isSecureContext, typeof window.crypto.randomUUID])).toEqual([
        false,
        'undefined',
      ])
    await run(fixture)
  } finally {
    await browser?.close()
    await host.close()
  }
}

it('retries a failed excerpt in place and switches models within the same ACP without a dialog', async () => {
  await withHandoff('direct-retry', async ({ page, host, choose, targetPrompts, sourceAdapter, hasHistoryTool }) => {
    let fail = true
    await page.route('**/api/dshAcp/handoff', async (route) => {
      if (fail && route.request().postDataJSON()?.payload?.args?.command?.kind === 'excerpt') {
        fail = false
        return route.abort()
      }
      return route.continue()
    })
    await choose(true)
    const switchBar = page.locator('[data-acp-switch]')
    const composer = page.locator('[data-composer-input]').first()
    expect(await switchBar.locator('textarea').count()).toBe(0)
    await writeComposerDraft(page, composer, 'First instruction to B')
    const first = host.whenTurnSettled()
    await composer.press('Enter')
    const b = await first
    await page.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
    await page
      .locator('[data-acp-switch-notice]')
      .getByText('Switched Agent: Handoff source → Handoff target', { exact: true })
      .waitFor()
    await page.getByRole('button', { name: /^Select model/ }).click()
    await page.getByRole('menuitem', { name: /^Model/ }).click()
    await page.getByRole('menuitemradio', { name: 'Mock Model A', exact: true }).click()
    await switchBar.waitFor({ timeout: 5000 })
    expect(await switchBar.locator('textarea').count()).toBe(0)
    expect(await page.getByRole('dialog').count()).toBe(0)
    expect(targetPrompts()).toHaveLength(1)
    await writeComposerDraft(page, composer, 'Next instruction to A')
    const second = host.whenTurnSettled()
    await composer.press('Enter')
    const a = await second
    expect(a).not.toBe(b)
    await page.getByText('E2E_DONE mock-model-a', { exact: true }).waitFor()
    await page
      .locator('[data-acp-switch-notice]')
      .getByText('Switched model: Mock Model B → Mock Model A', { exact: true })
      .waitFor()
    expect(targetPrompts()).toHaveLength(2)
    expect(targetPrompts()[1]).toContain('First instruction to B')
    expect(targetPrompts()[1]).toContain('Next instruction to A')
    expect(targetPrompts()[1]).toContain('E2E_DONE mock-model-b')
    expect(await hasHistoryTool(a)).toBe(false)
    expect(sourceAdapter.summaries).toBe(0)
  })
})

it.each([false, true])('honors a second pick during delayed preparation (lost cancel receipt: %s)', async (drop) => {
  await withHandoff(
    drop ? 'direct-retarget-lost' : 'direct-retarget',
    async ({ page, host, source, targetPrompts, sourceAdapter }) => {
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      let hold = true
      let cancelled = 0
      await page.route('**/api/dshAcp/handoff', async (route) => {
        const kind = route.request().postDataJSON()?.payload?.args?.command?.kind
        if (hold && kind === 'excerpt') {
          hold = false
          started.resolve()
          await resume.promise
        }
        if (kind === 'cancel') {
          cancelled++
          if (drop) {
            const response = await route.fetch()
            expect((await response.json()).result.value.phase).toBe('cancelled')
            return route.abort('connectionreset')
          }
        }
        return route.continue()
      })
      const pick = async (model: string) => {
        await source.getByRole('button', { name: /^Select model/ }).click({ timeout: 4000 })
        await page.getByRole('menuitem', { name: /^Model/ }).click({ timeout: 4000 })
        await page.getByRole('menuitemradio', { name: model, exact: true }).click({ timeout: 4000 })
      }
      const composer = source.locator('[data-composer-input]')
      try {
        await pick('Mock Model B')
        await started.promise
        expect(await composer.isEditable()).toBe(false)
        await pick('Mock Model A')
      } finally {
        resume.resolve()
      }
      await source
        .locator('[data-acp-switch]')
        .getByText(/Mock Model A/)
        .waitFor({ timeout: 5000 })
      await expect.poll(() => composer.isEditable()).toBe(true)
      expect(cancelled).toBe(1)
      expect(await page.getByRole('dialog').count()).toBe(0)
      expect(await composer.innerText()).toBe('My unsent source draft')
      expect(targetPrompts()).toHaveLength(0)
      await writeComposerDraft(page, composer, 'Only A should receive this')
      const done = host.whenTurnSettled()
      await composer.press('Enter')
      await page.getByText('E2E_DONE mock-model-a', { exact: true }).waitFor({ timeout: 8000 })
      await done
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).toContain('Only A should receive this')
      expect(sourceAdapter.summaries).toBe(0)
    },
  )
})

it('reconciles a lost inline send receipt without replaying or restoring the sent draft after reload', async () => {
  await withHandoff(
    'direct-lost-receipt',
    async ({ page, host, choose, source, sourceId, targetPrompts, hasHistoryTool }) => {
      await choose(true)
      let sends = 0
      let queued = false
      await page.route('**/api/dshAcp/handoff', async (route) => {
        if (route.request().postDataJSON()?.payload?.args?.command?.kind !== 'send') return route.continue()
        sends++
        const response = await route.fetch()
        queued = (await response.json()).result.value.phase === 'queued'
        return route.abort('connectionreset')
      })
      const composer = source.locator('[data-composer-input]')
      await writeComposerDraft(page, composer, 'Accepted without a reply frame')
      const done = host.whenTurnSettled()
      await source.getByRole('button', { name: 'Send message', exact: true }).click()
      await page.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor({ timeout: 10000 })
      const target = await done
      expect(queued).toBe(true)
      expect(target).not.toBe(sourceId)
      expect(await hasHistoryTool(target)).toBe(false)
      await page.reload()
      const divider = page.locator('[data-acp-switch-notice]')
      await divider
        .getByText('Switched Agent: Handoff source → Handoff target', { exact: true })
        .waitFor({ timeout: 10000 })
      expect(await divider.count()).toBe(1)
      await page.locator(`[data-row-key="session:${sourceId}"]`).click()
      await composer.waitFor({ timeout: 6000 })
      expect((await composer.innerText()).trim()).toBe('')
      expect(await source.locator('[data-acp-switch]').count()).toBe(0)
      expect(sends).toBe(1)
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).toContain('Accepted without a reply frame')
    },
  )
})

it('switches from native DSH to ACP and back on the next normal message without any dialog', async () => {
  await withHandoff(
    'native-direct',
    async ({ page, host, source, sourceId, choose, sourceAdapter, targetPrompts, hasHistoryTool }) => {
      await page.evaluate(() => {
        new MutationObserver((records) => {
          for (const record of records)
            for (const el of record.addedNodes)
              if (
                el instanceof Element &&
                (el.matches('dialog,[role=dialog]') || el.querySelector('dialog,[role=dialog]'))
              )
                performance.mark('unexpected-dialog')
        }).observe(document.body, { childList: true, subtree: true })
      })
      await choose(true)
      const switchBar = page.locator('[data-acp-switch]')
      const composer = page.locator('[data-composer-input]').first()
      expect(await switchBar.locator('textarea').count()).toBe(0)
      expect(await composer.innerText()).toBe('My unsent source draft')
      await source.getByRole('button', { name: /^Select model, current Mock Model B/ }).waitFor()
      expect(sourceAdapter.summaries).toBe(0)
      expect(targetPrompts()).toHaveLength(0)
      // Picking the original model back cancels the inline switch and keeps the unsent draft.
      await source.getByRole('button', { name: /^Select model, current Mock Model B/ }).click()
      await page.getByRole('menuitem', { name: /^Model/ }).click()
      await page.getByRole('menuitemradio', { name: 'source-model', exact: true }).click()
      await switchBar.waitFor({ state: 'hidden' })
      await source.getByRole('button', { name: /^Select model, current source-model/ }).waitFor()
      expect(await composer.innerText()).toBe('My unsent source draft')

      await choose(true)
      await writeComposerDraft(page, composer, 'Continue with Codex')
      const settled = host.whenTurnSettled()
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
      const target = await settled
      expect(target).not.toBe(sourceId)
      await page.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
      await page
        .locator('[data-acp-switch-notice]')
        .getByText('Switched Agent: Handoff source → Handoff target', { exact: true })
        .waitFor()
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).toContain('SOURCE_ONLY')
      expect(targetPrompts()[0]).toContain('Continue with Codex')
      expect(targetPrompts()[0]).not.toContain('My unsent source draft')
      expect(await hasHistoryTool(target)).toBe(false)
      await page.getByRole('button', { name: /^Select model/ }).click()
      await page.getByRole('menuitem', { name: /^Model/ }).click()
      await page.getByRole('menuitemradio', { name: 'source-model', exact: true }).click()
      await switchBar.waitFor()
      expect(await page.getByRole('dialog').count()).toBe(0)
      await writeComposerDraft(page, composer, 'Return to native')
      const returned = host.whenTurnSettled()
      await composer.press('Enter')
      expect(await returned).toBe(sourceId)
      await page
        .locator('[data-acp-switch-notice][data-returned]')
        .getByText('Switched Agent: Handoff target → Handoff source', { exact: true })
        .waitFor()
      expect(await page.evaluate(() => performance.getEntriesByName('unexpected-dialog').length)).toBe(0)
      await source.getByRole('button', { name: /^Select model, current source-model/ }).waitFor()
      expect((await source.locator('[data-composer-input]').innerText()).trim()).toBe('')
      expect(sourceAdapter.summaries).toBe(0)
      expect(targetPrompts()).toHaveLength(1)
    },
  )
})

it('preserves a Devin draft through cancel and blank before delivering only the edited handoff to Codex', () =>
  switchToCodex(false))
it('switches Devin to Codex with one local excerpt and no source summary request', () => switchToCodex(true))

it('returns only the new Codex answer to the original Devin conversation', () => switchToCodex(true, true))

it('switches inline without a modal and sends only the new turn on return', () => switchToCodex(true, true, true))
it('uses the Devin checkpoint after an inline Codex and Grok turn', () => switchToCodex(true, true, true, true))
it('recovers an unconfirmed inline send with unsaved text and no automatic retry', () =>
  switchToCodex(true, true, true, false, true))
async function switchToCodex(local: boolean, roundTrip = false, inline = false, third = false, offline = false) {
  const host = await launchAdapterWorld()
  let browser: TestBrowser | undefined
  try {
    const evidence = process.env.DSH_E2E_EVIDENCE_DIR
    if (evidence) mkdirSync(evidence, { recursive: true })
    const log = (profile: string) => join(host.workspaceCwd, profile + '-handoff.log')
    const prompts = (profile: string) =>
      existsSync(log(profile))
        ? readFileSync(log(profile), 'utf8')
            .split('\n')
            .filter((line) => line.includes('regression prompt='))
        : []
    const fixture = (id: 'devin' | 'codex' | 'grok') => ({
      name: id === 'devin' ? 'Devin' : id === 'codex' ? 'Codex' : 'Grok',
      command: process.execPath,
      args: [join(root, 'test/mock-agent/mock-agent.ts')],
      env: {
        HOME: host.workspaceCwd,
        MOCK_PROFILE: id,
        MOCK_SCENARIO: 'regression',
        MOCK_UNIQUE_SESSION_IDS: '1',
        MOCK_LOG: log(id),
      },
    })
    await host.ctx.settings.replace('dsh-acp-adapter', {
      agents: { devin: fixture('devin'), codex: fixture('codex'), ...(third && { grok: fixture('grok') }) },
    })
    await expect
      .poll(() => host.ctx.llm.listProviders().map((row) => row.id))
      .toEqual(expect.arrayContaining(['acp-devin', 'acp-codex']))
    const original = { provider: 'acp-devin', model: 'mock-model-a' }
    await host.ctx.agentDefaultModel.saveSelection(original)
    browser = await launchBrowser({ headless: true, channel: process.env.DSH_E2E_BROWSER_CHANNEL })
    const page = await newEnglishPage(browser)
    const capture = async (name: string) => {
      if (evidence)
        await page.screenshot({
          path: join(evidence, (local ? 'excerpt-' : 'handoff-') + name + '.png'),
          animations: 'disabled',
        })
    }
    await page.goto(host.authenticatedUrl)
    await connectFreshWorkspace(page, host.workspaceCwd)
    const active = page.locator('[data-conversation-session]:visible').first()
    const input = active.locator('[data-composer-input]')
    await writeComposerDraft(page, input, 'Review the patch marked SOURCE_ONLY.')
    const settled = host.whenTurnSettled()
    await active.getByRole('button', { name: 'Send message', exact: true }).click()
    const source = await settled
    await active.getByText('E2E_DONE mock-model-a', { exact: true }).waitFor()
    await writeComposerDraft(page, input, 'DRAFT-A')
    const dialog = page.getByRole('dialog', { name: /^Switch to .*Mock Model B$/ })
    const checkSource = async (expectedDraft = 'DRAFT-A') => {
      await active.getByRole('button', { name: /^Select model, current Mock Model A/ }).waitFor()
      expect(await active.getAttribute('data-conversation-session')).toBe(source)
      await expect.poll(() => input.innerText().then((text) => text.trim())).toBe(expectedDraft)
      expect(await input.isEditable()).toBe(true)
      await expect.poll(() => host.ctx.agentDefaultModel.currentSelection()).toEqual(original)
    }
    const compact = page.locator('[data-acp-switch]')
    const options = compact.getByRole('button', { name: 'Other switch options' })
    if (inline)
      await page.evaluate(() => {
        window.document.addEventListener(
          'click',
          (event) => {
            if (event.target instanceof Element && event.target.closest('[role=menuitemradio]'))
              performance.mark('agent-choice')
          },
          true,
        )
        window.document.addEventListener(
          'focusin',
          (event) => {
            if (
              event.target instanceof Element &&
              event.target.matches('[data-composer-input]') &&
              performance.getEntriesByName('agent-choice').length
            )
              performance.measure('switch-focus', 'agent-choice')
          },
          true,
        )
      })
    const focusTime = () => page.evaluate(() => performance.getEntriesByName('switch-focus').at(-1)?.duration)
    let start = 0
    const choose = async () => {
      await active.getByRole('button', { name: /^Select model/ }).click()
      await page.getByRole('menuitem', { name: /^Model/ }).click()
      start = performance.now()
      await page
        .getByRole('menuitemradio', { name: 'Mock Model B', exact: true })
        .filter({ has: page.locator('[data-provider-id="acp-codex"]') })
        .click()
      if (inline) return
      await options.click({ timeout: 4000 })
      await dialog.waitFor()
    }
    const restore = async () => {
      await page.locator('[data-row-key="session:' + source + '"]').click()
      await checkSource()
    }
    await choose()
    if (inline) {
      await compact.waitFor({ timeout: 4000 })
      const readyMs = performance.now() - start
      await expect.poll(() => input.evaluate((el) => el === el.ownerDocument.activeElement)).toBe(true)
      const focusMs = await focusTime()
      expect(focusMs).toBeDefined()
      expect(await dialog.count()).toBe(0)
      expect(await compact.locator('textarea').count()).toBe(0)
      expect(await input.innerText()).toBe('DRAFT-A')
      await active.getByRole('button', { name: /^Select model, current Mock Model B/ }).waitFor()
      await page.locator('[data-sidebar-toggle]:visible').first().click({ timeout: 4000 })
      await page.setViewportSize({ width: 390, height: 844 })
      await input.click({ trial: true, timeout: 4000 })
      await capture('inline-mobile')
      await expect.poll(() => compact.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.setViewportSize({ width: 1680, height: 1000 })
      await active.getByRole('button', { name: 'Send message', exact: true }).click({ trial: true, timeout: 4000 })
      expect(prompts('codex')).toHaveLength(0)
      expect(prompts('devin')).toHaveLength(1)
      await capture('inline')
      if (offline) {
        const prototype: AcpRemoteService = Object.getPrototypeOf(host.ctx.get('dshAcp'))
        const handoff = prototype.handoff
        const unavailable = vi.spyOn(prototype, 'handoff').mockImplementation(async function (
          this: AcpRemoteService,
          id,
          command,
        ) {
          if (command.kind === 'send' || command.kind === 'status') throw new Error('simulated transport outage')
          return handoff.call(this, id, command)
        })
        try {
          await writeComposerDraft(page, input, 'NEW_TASK_B')
          await input.press('Enter')
          await compact.getByText(/Check the handoff status after reconnecting/).waitFor({ timeout: 4000 })
          expect(await input.isEditable()).toBe(false)
        } finally {
          unavailable.mockRestore()
        }
        await compact.getByRole('button', { name: 'Check delivery status' }).click()
        await expect.poll(() => input.isEditable()).toBe(true)
        expect(await input.innerText()).toBe('NEW_TASK_B')
        expect(prompts('codex')).toHaveLength(0)
      } else await writeComposerDraft(page, input, 'NEW_TASK_B')
      const done = host.whenTurnSettled()
      start = performance.now()
      await input.press('Enter')
      await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor({ timeout: 8000 })
      const visibleMs = performance.now() - start
      const destination = await done
      await active.getByText('NEW_TASK_B', { exact: true }).waitFor({ timeout: 3000 })
      await active
        .locator('[data-acp-switch-notice]')
        .getByText('Switched Agent: Devin → Codex', { exact: true })
        .waitFor()
      if (!third && !offline && evidence) {
        await host.ctx.settings.replace('ui-theme', { preference: 'dark' })
        await host.ctx.settings.replace('locale', { preference: 'zh' })
        await active
          .locator('[data-acp-switch-notice]')
          .getByText('已切换 Agent：Devin → Codex', { exact: true })
          .waitFor()
        await capture('divider-zh-dark')
        await host.ctx.settings.replace('locale', { preference: 'en' })
        await host.ctx.settings.replace('ui-theme', { preference: 'light' })
        await active
          .locator('[data-acp-switch-notice]')
          .getByText('Switched Agent: Devin → Codex', { exact: true })
          .waitFor()
      }
      expect(prompts('codex')).toHaveLength(1)
      expect(prompts('codex')[0]).toContain('SOURCE_ONLY')
      expect(prompts('codex')[0]).not.toMatch(/DRAFT-A|read_handoff_history/)
      expect(host.ctx.tools.get('read_handoff_history', required(host.ctx.agents.get(destination)))).toBeUndefined()
      if (third) {
        // First pick Devin, then retarget directly to Grok without cancelling first.
        await writeComposerDraft(page, input, 'NEW_TASK_C')
        await active.getByRole('button', { name: /^Select model/ }).click()
        await page.getByRole('menuitem', { name: /^Model/ }).click()
        await page
          .getByRole('menuitemradio', { name: 'Mock Model A', exact: true })
          .filter({ has: page.locator('[data-provider-id="acp-devin"]') })
          .click({ timeout: 5000 })
        await compact.waitFor({ timeout: 4000 })
        expect(await input.innerText()).toBe('NEW_TASK_C')
        await active.getByRole('button', { name: /^Select model, current Mock Model A/ }).click()
        await page.getByRole('menuitem', { name: /^Model/ }).click()
        await page
          .getByRole('menuitemradio', { name: 'Mock Model A', exact: true })
          .filter({ has: page.locator('[data-provider-id="acp-grok"]') })
          .click({ timeout: 5000 })
        await compact.getByText(/Grok/).waitFor({ timeout: 4000 })
        expect(await input.innerText()).toBe('NEW_TASK_C')
        const settled = host.whenTurnSettled()
        await input.press('Enter')
        await settled
        await active.getByText('NEW_TASK_C', { exact: true }).waitFor({ timeout: 4000 })
        await active
          .locator('[data-acp-switch-notice]')
          .getByText('Switched Agent: Codex → Grok', { exact: true })
          .waitFor()
        expect(prompts('grok')).toHaveLength(1)
        expect(prompts('grok')[0]).toContain('SOURCE_ONLY')
        expect(prompts('grok')[0]).toContain('NEW_TASK_B')
        expect(prompts('grok')[0]).not.toMatch(/DRAFT-A|read_handoff_history/)
      }
      await active.getByRole('button', { name: /^Select model/ }).click()
      await page.getByRole('menuitem', { name: /^Model/ }).click()
      start = performance.now()
      await page
        .getByRole('menuitemradio', { name: 'Mock Model A', exact: true })
        .filter({ has: page.locator('[data-provider-id="acp-devin"]') })
        .click()
      await compact.waitFor({ timeout: 4000 })
      const backReadyMs = performance.now() - start
      await expect.poll(() => input.evaluate((el) => el === el.ownerDocument.activeElement)).toBe(true)
      const backFocusMs = await focusTime()
      expect(backFocusMs).toBeDefined()
      expect(await page.getByRole('dialog').count()).toBe(0)
      expect(await compact.innerText()).toContain('Resume with')
      await writeComposerDraft(page, input, 'NEW_TASK_A')
      const back = host.whenTurnSettled()
      start = performance.now()
      await input.press('Enter')
      expect(await back).toBe(source)
      await active.getByText('NEW_TASK_A', { exact: true }).waitFor({ timeout: 3000 })
      await active.getByText('E2E_DONE mock-model-a', { exact: true }).nth(1).waitFor({ timeout: 4000 })
      await active
        .locator('[data-acp-switch-notice][data-returned]')
        .getByText(third ? 'Switched Agent: Grok → Devin' : 'Switched Agent: Codex → Devin', { exact: true })
        .waitFor()
      const returnMs = performance.now() - start
      await checkSource('')
      const logs = prompts('devin')
      expect(logs).toHaveLength(2)
      expect(logs[1]).toContain('NEW_TASK_B')
      expect(logs[1]).toContain('E2E_DONE mock-model-b')
      expect(logs[1]).not.toMatch(/DRAFT-A|SOURCE_ONLY|read_handoff_history/)
      const ids = logs.map((line) => / session=(\S+)/.exec(line)?.[1])
      expect(ids[0]).toBeTruthy()
      expect(ids[0]).toBe(ids[1])
      if (third) {
        expect(logs[1]).toContain('NEW_TASK_C')
        expect(logs[1]?.match(/NEW_TASK_B/g)).toHaveLength(1)
        return
      }
      await choose()
      await compact.waitFor({ timeout: 4000 })
      expect(await compact.innerText()).toContain('Resume with')
      await writeComposerDraft(page, input, 'NEXT_B')
      const again = host.whenTurnSettled()
      await input.press('Enter')
      expect(await again).toBe(destination)
      await active.getByText('NEXT_B', { exact: true }).waitFor({ timeout: 4000 })
      const second = prompts('codex')
      expect(second).toHaveLength(2)
      expect(second[1]).toContain('NEW_TASK_A')
      expect(second[1]).not.toMatch(/SOURCE_ONLY|DRAFT-A|NEW_TASK_B|read_handoff_history/)
      expect(/ session=(\S+)/.exec(second[1]!)?.[1]).toBe(/ session=(\S+)/.exec(second[0]!)?.[1])
      if (evidence)
        writeFileSync(
          join(evidence, 'inline.json'),
          JSON.stringify({ readyMs, visibleMs, backReadyMs, returnMs, focusMs, backFocusMs }),
        )
      return
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await checkSource()
    await capture('cancel')
    await choose()
    const toBlank = performance.now()
    await dialog.getByRole('button', { name: 'Start blank', exact: true }).click()
    await active.getByRole('button', { name: /^Select model, current Mock Model B/ }).waitFor()
    await expect.poll(() => input.isEditable()).toBe(true)
    const blankMs = performance.now() - toBlank
    const blank = required(await active.getAttribute('data-conversation-session'))
    expect(blank).not.toBe(source)
    expect((await input.innerText()).trim()).toBe('')
    expect(await active.getByText(/SOURCE_ONLY|DRAFT-A/).count()).toBe(0)
    expect(prompts('codex')).toHaveLength(0)
    expect(prompts('devin')).toHaveLength(1)
    await capture('blank')
    await restore()
    await choose()
    const toPreview = performance.now()
    await dialog
      .getByRole('button', { name: local ? 'Edit excerpt manually' : 'Hand off session', exact: true })
      .click()
    const editor = page.locator('[data-acp-handoff-editor]')
    const document = editor.getByRole('textbox', { name: 'Handoff document', exact: true })
    await document.waitFor()
    await expect.poll(() => document.inputValue(), { timeout: 15_000 }).toContain('E2E_DONE mock-model-a')
    await expect.poll(() => document.isEditable()).toBe(true)
    const previewMs = performance.now() - toPreview
    const previewBytes = Buffer.byteLength(await document.inputValue())
    const previewSession = required(await active.getAttribute('data-conversation-session'))
    expect(previewSession === source).toBe(local)
    await document.fill('SUMMARY-B')
    expect(await editor.getByRole('checkbox').isChecked()).toBe(false)
    expect(prompts('codex')).toHaveLength(0)
    await capture('edited')
    const targetSettled = host.whenTurnSettled()
    const toDone = performance.now()
    await editor.getByRole('button', { name: 'Send', exact: true }).click()
    await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
    const visibleMs = performance.now() - toDone
    const destination = SessionId(required(await active.getAttribute('data-conversation-session')))
    expect(destination).not.toBe(source)
    expect(await targetSettled).toBe(destination)
    await expect.poll(() => input.isEditable()).toBe(true)
    const doneMs = performance.now() - toDone
    expect(host.ctx.tools.get('read_handoff_history', required(host.ctx.agents.get(destination)))).toBeUndefined()
    if (roundTrip) {
      await active.getByRole('button', { name: /^Select model/ }).click()
      await page.getByRole('menuitem', { name: /^Model/ }).click()
      await page
        .getByRole('menuitemradio', { name: 'Mock Model A', exact: true })
        .filter({ has: page.locator('[data-provider-id="acp-devin"]') })
        .click()
      await options.click()
      await page.getByRole('button', { name: 'Edit excerpt manually', exact: true }).click()
      await document.waitFor({ timeout: 8000 })
      expect(await document.inputValue()).toContain('E2E_DONE mock-model-b')
      expect(await document.inputValue()).not.toMatch(/SUMMARY-B|SOURCE_ONLY|DRAFT-A/)
      const back = editor.getByRole('button', { name: 'Send to original chat', exact: true })
      await editor.getByRole('checkbox').check()
      expect(await back.isDisabled()).toBe(true)
      await editor.getByRole('checkbox').uncheck()
      await page.setViewportSize({ width: 390, height: 844 })
      await back.scrollIntoViewIfNeeded()
      expect(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
      await capture('back')
      await page.setViewportSize({ width: 1680, height: 1000 })
      const returned = host.whenTurnSettled()
      const startReturn = performance.now()
      await back.click()
      await expect.poll(() => prompts('devin').length, { timeout: 8000 }).toBe(2)
      expect(await returned).toBe(source)
      await checkSource()
      const sessionIds = prompts('devin').map((line) => / session=(\S+)/.exec(line)?.[1])
      expect(sessionIds[0]).toBeTruthy()
      expect(sessionIds[1]).toBe(sessionIds[0])
      if (evidence)
        writeFileSync(
          join(evidence, 'round-trip.json'),
          JSON.stringify({ returnMs: performance.now() - startReturn, sameAcpSession: true }),
        )
      expect(prompts('devin')[1]).toContain('E2E_DONE mock-model-b')
      expect(prompts('devin')[1]).not.toMatch(/SUMMARY-B|SOURCE_ONLY|DRAFT-A|read_handoff_history/)
      expect(prompts('codex')).toHaveLength(1)
      return
    }
    await restore()
    await capture('returned')
    expect(prompts('devin')).toHaveLength(local ? 1 : 2)
    expect(prompts('devin').join('')).not.toContain('DRAFT-A')
    const received = prompts('codex')
    expect(received).toHaveLength(1)
    expect(received[0]?.match(/SUMMARY-B/g)).toHaveLength(1)
    expect(received[0]).not.toMatch(/DRAFT-A|SOURCE_ONLY|E2E_DONE mock-model-a|read_handoff_history/)
    if (evidence)
      writeFileSync(
        join(evidence, local ? 'excerpt-switch.json' : 'handoff-result.json'),
        JSON.stringify(
          {
            blankMs,
            previewMs,
            previewBytes,
            visibleMs,
            doneMs,
            originalCalls: prompts('devin').length,
            blankCalls: 0,
            acceptedSummaries: received.length,
            draftPreserved: (await input.innerText()) === 'DRAFT-A',
            editable: await input.isEditable(),
            historyGranted: false,
            draftSent: false,
            sourceTextSent: false,
          },
          null,
          2,
        ),
      )
  } finally {
    await browser?.close()
    await host.close()
  }
}

it('explicitly creates a blank session without requesting source content or changing the default model', async () => {
  await withHandoff(
    'blank',
    async ({
      host,
      page,
      active,
      source,
      sourceId,
      dialog,
      blank,
      choose,
      backToSource,
      targetPrompts,
      sourceAdapter,
      hasHistoryTool,
      expectOriginalDefault,
      evidence,
    }) => {
      const { project, cwd } = await enterSourceCheckout(host, sourceId)
      await choose()
      expect(sourceAdapter.summaries).toBe(0)
      expect(targetPrompts()).toHaveLength(0)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      expect(await source.locator('[data-composer-input]').innerText()).toBe('My unsent source draft')
      await choose()
      await expect.poll(() => blank.evaluate((element) => element === window.document.activeElement)).toBe(true)
      expect(await dialog.getByText(/may use quota/).isVisible()).toBe(true)
      if (evidence) await page.screenshot({ path: join(evidence, 'handoff-blank-default.png'), animations: 'disabled' })
      const original = required(page.viewportSize())
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      if (evidence) await page.screenshot({ path: join(evidence, 'handoff-blank-390.png'), animations: 'disabled' })
      await host.ctx.settings.replace('ui-theme', { preference: 'dark' })
      await host.ctx.settings.replace('locale', { preference: 'zh' })
      await expect.poll(() => page.evaluate(() => document.documentElement.style.colorScheme)).toBe('dark')
      await page
        .getByRole('dialog')
        .getByText(/可能消耗额度/)
        .waitFor()
      if (evidence) await page.screenshot({ path: join(evidence, 'handoff-choice-zh.png'), animations: 'disabled' })
      await host.ctx.settings.replace('locale', { preference: 'en' })
      await host.ctx.settings.replace('ui-theme', { preference: 'light' })
      await blank.waitFor()
      await page.setViewportSize(original)
      await blank.focus()
      await page.keyboard.press('Enter')
      await dialog.waitFor({ state: 'hidden' })
      await active.getByRole('button', { name: /^Select model, current Mock Model B/ }).waitFor()
      const blankId = required(await active.getAttribute('data-conversation-session'))
      expect(blankId).not.toBe(sourceId)
      const blankAgent = required(host.ctx.agents.get(SessionId(blankId)))
      expect(host.ctx.workingDirectory.get(blankAgent.session)).toBe(cwd)
      expect(project.sessionIds).toContain(blankAgent.id)
      expect(await active.getAttribute('data-content-phase')).toBe('hero')
      expect(await active.getByText(/SOURCE_ONLY/).count()).toBe(0)
      expect((await active.locator('[data-composer-input]').innerText()).trim()).toBe('')
      expect(sourceAdapter.summaries).toBe(0)
      expect(targetPrompts()).toHaveLength(0)
      expectOriginalDefault('after creating the blank destination, before its first message')
      const blankTurn = host.whenTurnSettled()
      await writeComposerDraft(page, active.locator('[data-composer-input]'), 'Please handle this standalone task.')
      await active.getByRole('button', { name: 'Send message', exact: true }).click()
      expect(await blankTurn).toBe(blankId)
      await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
      expectOriginalDefault('after the first independent user message in the blank destination')
      expect(await hasHistoryTool(blankId)).toBe(false)
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).not.toMatch(/SOURCE_ONLY|My unsent source draft|read_handoff_history/)
      await backToSource()
    },
  )
})

async function captureHandoffClipboard(page: Page) {
  const clipboard: string[] = []
  await page.exposeFunction('captureHandoff', (text: string) => clipboard.push(text))
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) =>
          (window as unknown as { captureHandoff: (text: string) => Promise<void> }).captureHandoff(text),
      },
    })
  })
  return clipboard
}

it('keeps legacy SSH delivery manual and copies the edited draft without history or active references', async () => {
  await withHandoff(
    'legacy-ssh',
    async ({ host, page, choose, preview, editor, documentField, targetPrompts, hasHistoryTool, evidence }) => {
      await choose()
      const id = await preview()
      const agent = required(host.ctx.agents.get(SessionId(id)))
      const cwd = host.ctx.workingDirectory.get(agent.session)
      const legacy = { cwd, environment: { id: 'legacy-test-host', cwd } }
      agent.session.append('workspace-root/change', legacy)
      const clipboard = await captureHandoffClipboard(page)
      const document = 'Edited draft @[source](dsh-session:Ingi) with /review example'
      const instruction = 'Verify /review with pnpm --filter @scope/app test and check dsh-session:Ingi'
      await documentField.fill(document)
      await editor.getByRole('textbox', { name: /What should happen next/ }).fill(instruction)
      await editor.getByRole('checkbox').check()
      await editor.getByRole('button', { name: 'Send', exact: true }).click()
      const copy = editor.getByRole('button', { name: 'Copy handoff', exact: true })
      await copy.waitFor()
      expect(clipboard).toHaveLength(0)
      await copy.click()
      await editor.getByText(/Document and task copied/).waitFor()
      expect(clipboard).toHaveLength(1)
      expect(clipboard[0]).toContain('Decode each JSON object once.')
      const blocks = clipboard[0]!.split(/\r?\n\r?\n/u)
      expect(JSON.parse(blocks[1]!)).toEqual({ document })
      expect(JSON.parse(blocks[3]!)).toEqual({ instruction })
      expect(clipboard[0]).not.toMatch(/SOURCE_ONLY|dsh-session:|@|read_handoff_history|\s\/review\s/)
      expect(targetPrompts()).toHaveLength(0)
      expect(await hasHistoryTool(id)).toBe(false)
      if (evidence) await page.screenshot({ path: join(evidence, 'handoff-manual-copy.png'), animations: 'disabled' })
      const originalSize = required(page.viewportSize())
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => editor.evaluate((form) => form.scrollWidth <= form.clientWidth + 1)).toBe(true)
      await documentField.focus()
      expect(await documentField.evaluate((field) => field.closest('label')?.firstChild?.textContent?.trim())).toBe(
        'Handoff document',
      )
      await page.keyboard.press('Tab')
      const task = editor.getByRole('textbox', { name: /What should happen next/ })
      expect(await task.evaluate((field) => window.document.activeElement === field)).toBe(true)
      await copy.scrollIntoViewIfNeeded()
      if (evidence)
        await page.screenshot({ path: join(evidence, 'handoff-manual-copy-390.png'), animations: 'disabled' })
      await page.setViewportSize(originalSize)
      await editor.getByRole('button', { name: 'Discard handoff', exact: true }).click()
      await page
        .getByRole('dialog', { name: 'Discard this handoff draft?' })
        .getByRole('button', { name: 'Discard handoff', exact: true })
        .click()
      await editor.waitFor({ state: 'hidden' })
      const migration = page.locator('[data-acp-legacy-tool-environment]:visible')
      await migration.waitFor()
      if (evidence) await page.screenshot({ path: join(evidence, 'handoff-legacy-host.png'), animations: 'disabled' })
      agent.session.append('workspace-root/change', { cwd })
      await migration.waitFor({ state: 'hidden' })
      expect(targetPrompts()).toHaveLength(0)
    },
  )
})

it('discards a handoff preview without delivering content or granting access to history', async () => {
  await withHandoff(
    'discard',
    async ({ page, choose, preview, editor, targetPrompts, sourceAdapter, hasHistoryTool, backToSource, evidence }) => {
      await choose()
      const discardedId = await preview()
      await editor.getByRole('button', { name: 'Discard handoff', exact: true }).click()
      const confirm = page.getByRole('dialog', { name: 'Discard this handoff draft?' })
      await expect
        .poll(() =>
          confirm.getByRole('button', { name: 'Continue editing' }).evaluate((el) => el === document.activeElement),
        )
        .toBe(true)
      if (evidence) await page.screenshot({ path: join(evidence, 'handoff-discard.png'), animations: 'disabled' })
      await page.keyboard.press('Escape')
      await confirm.waitFor({ state: 'hidden' })
      expect(await editor.isVisible()).toBe(true)
      expect(sourceAdapter.summaries).toBe(1)
      expect(targetPrompts()).toHaveLength(0)
      await editor.getByRole('button', { name: 'Discard handoff', exact: true }).click()
      await page
        .getByRole('dialog', { name: 'Discard this handoff draft?' })
        .getByRole('button', { name: 'Discard handoff', exact: true })
        .click()
      await editor.waitFor({ state: 'hidden' })
      expect(await hasHistoryTool(discardedId)).toBe(false)
      expect(targetPrompts()).toHaveLength(0)
      await backToSource()
    },
  )
})

it('renders a truncated switch divider in the chat stream when inline history exceeds budget', async () => {
  await withHandoff('inline-truncated', async ({ host, page, sourceId, choose, active, evidence }) => {
    const agent = required(host.ctx.agents.get(SessionId(sourceId)))
    for (let turn = 2; turn <= 12; turn++) {
      const settled = host.whenTurnSettled()
      const text = 'Turn ' + turn + ' ' + '长历史内容 '.repeat(260)
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      expect(await settled).toBe(sourceId)
    }
    await choose(true)
    const composer = active.locator('[data-composer-input]')
    await writeComposerDraft(page, composer, 'Continue after truncation')
    const settled = host.whenTurnSettled()
    await composer.press('Enter')
    const targetId = await settled
    expect(targetId).not.toBe(sourceId)
    await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
    const divider = active.locator('[data-acp-switch-notice][data-truncated]')
    await divider
      .getByText('Switched Agent: Handoff source → Handoff target (earlier history truncated for length)', {
        exact: true,
      })
      .waitFor()
    await host.ctx.settings.replace('ui-theme', { preference: 'dark' })
    await host.ctx.settings.replace('locale', { preference: 'zh' })
    await divider
      .getByText('已切换 Agent：Handoff source → Handoff target（较早历史因长度限制已截断）', { exact: true })
      .waitFor()
    if (evidence)
      await page.screenshot({ path: join(evidence, 'switch-divider-truncated-zh-dark.png'), animations: 'disabled' })
    const sidebar = page.getByRole('button', { name: '收起侧边栏', exact: true })
    if (await sidebar.isVisible()) await sidebar.click()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => divider.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    if (evidence)
      await page.screenshot({
        path: join(evidence, 'switch-divider-truncated-390-zh-dark.png'),
        animations: 'disabled',
      })
  })
})

it('delivers a bounded 100-turn excerpt without a summary or an extra history grant', async () => {
  await withHandoff(
    'excerpt-long',
    async ({
      host,
      sourceId,
      choose,
      dialog,
      documentField,
      sourceAdapter,
      editor,
      active,
      targetPrompts,
      hasHistoryTool,
      evidence,
    }) => {
      const agent = required(host.ctx.agents.get(SessionId(sourceId)))
      for (let turn = 2; turn <= 100; turn++) {
        const settled = host.whenTurnSettled()
        const text = 'Revision ' + turn + ' · ' + '已完成测试 '.repeat(24)
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
        expect(await settled).toBe(sourceId)
      }
      await choose()
      const start = performance.now()
      await dialog.getByRole('button', { name: 'Edit excerpt manually', exact: true }).click()
      await documentField.waitFor({ timeout: 10000 })
      const document = await documentField.inputValue()
      expect(await documentField.isEditable()).toBe(true)
      const previewMs = performance.now() - start
      expect(document).toContain('Please discuss SOURCE_ONLY.')
      expect(document).toContain('Revision 100')
      expect(document).not.toMatch(/Revision 2 ·|My unsent source draft/)
      const previewBytes = Buffer.byteLength(document)
      expect(previewBytes).toBeLessThan(32768)
      expect(sourceAdapter.summaries).toBe(0)
      expect(targetPrompts()).toHaveLength(0)
      expect(await active.getAttribute('data-conversation-session')).toBe(sourceId)
      expect(await editor.getByRole('checkbox').isChecked()).toBe(false)
      const settled = host.whenTurnSettled()
      const send = performance.now()
      await editor.getByRole('button', { name: 'Send', exact: true }).click()
      await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor({ timeout: 12000 })
      const id = required(await active.getAttribute('data-conversation-session'))
      expect(id).not.toBe(sourceId)
      expect(await settled).toBe(id)
      await expect.poll(() => active.locator('[data-composer-input]').isEditable()).toBe(true)
      const doneMs = performance.now() - send
      expect(await hasHistoryTool(id)).toBe(false)
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).toContain('Please discuss SOURCE_ONLY.')
      expect(targetPrompts()[0]).toContain('Revision 100')
      expect(targetPrompts()[0]).not.toMatch(/Revision 2 ·|My unsent source draft|read_handoff_history/)
      expect(sourceAdapter.summaries).toBe(0)
      if (evidence)
        writeFileSync(
          join(evidence, 'excerpt-long.json'),
          JSON.stringify({
            previewMs,
            previewBytes,
            doneMs,
            summaries: sourceAdapter.summaries,
            target: targetPrompts().length,
          }),
        )
    },
  )
})

it('previews local excerpts without a source model call and sends just the reviewed text once', async () => {
  await withHandoff(
    'excerpt',
    async ({
      host,
      page,
      choose,
      dialog,
      editor,
      documentField,
      sourceAdapter,
      active,
      targetPrompts,
      hasHistoryTool,
      backToSource,
      evidence,
    }) => {
      await choose()
      const quick = dialog.getByRole('button', { name: 'Edit excerpt manually', exact: true })
      await quick.focus()
      if (evidence) await page.screenshot({ path: join(evidence, 'excerpt-choice.png') })
      const start = performance.now()
      await quick.press('Enter')
      await documentField.waitFor({ timeout: 10000 })
      const previewMs = performance.now() - start
      const initial = await documentField.inputValue()
      expect(initial).toContain('Please discuss SOURCE_ONLY.')
      expect(initial).toContain('Source session ready.')
      expect(initial).not.toContain('My unsent source draft')
      expect(sourceAdapter.summaries).toBe(0)
      expect(targetPrompts()).toHaveLength(0)
      const previewSession = required(await active.getAttribute('data-conversation-session'))
      const consent = editor.getByRole('checkbox')
      expect(await consent.isChecked()).toBe(false)
      await consent.check()
      await documentField.fill('REVIEWED_TEXT')
      expect(await consent.isChecked()).toBe(false)
      await editor.getByRole('textbox', { name: /what should happen next/i }).fill('Continue locally.')
      await editor.getByText('Draft saved', { exact: true }).waitFor()
      await page.reload()
      await expect.poll(() => documentField.inputValue()).toBe('REVIEWED_TEXT')
      await host.ctx.settings.replace('ui-theme', { preference: 'dark' })
      await host.ctx.settings.replace('locale', { preference: 'zh' })
      await page.setViewportSize({ width: 390, height: 844 })
      await editor.getByText(/本地摘录最初选入/).waitFor()
      const sidebar = page.getByRole('button', { name: '收起侧边栏', exact: true })
      if (await sidebar.isVisible()) await sidebar.click()
      await editor.getByRole('textbox', { name: '交接文档', exact: true }).click({ trial: true, timeout: 5000 })
      expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      if (evidence) await page.screenshot({ path: join(evidence, 'excerpt-mobile.png'), animations: 'disabled' })
      expect(await consent.isChecked()).toBe(false)
      const sent = performance.now()
      await editor.getByRole('button', { name: '发送', exact: true }).click()
      await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor({ timeout: 12000 })
      const doneMs = performance.now() - sent
      expect(sourceAdapter.summaries).toBe(0)
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).toContain('REVIEWED_TEXT')
      expect(targetPrompts()[0]).toContain('Continue locally.')
      expect(targetPrompts()[0]).not.toMatch(/SOURCE_ONLY|My unsent source draft|read_handoff_history/)
      const id = required(await active.getAttribute('data-conversation-session'))
      expect(id).not.toBe(previewSession)
      expect(await hasHistoryTool(id)).toBe(false)
      await host.ctx.settings.replace('locale', { preference: 'en' })
      await page.getByRole('button', { name: 'Open sidebar', exact: true }).click()
      await backToSource()
      if (evidence)
        writeFileSync(
          join(evidence, 'excerpt.json'),
          JSON.stringify({ previewMs, doneMs, summaries: sourceAdapter.summaries, target: targetPrompts().length }),
        )
    },
  )
})

it('sends only the edited handoff once when history access is off, including after a lost acknowledgement', async () => {
  await withHandoff(
    'edited',
    async ({
      host,
      choose,
      preview,
      page,
      active,
      editor,
      documentField,
      targetPrompts,
      hasHistoryTool,
      backToSource,
      expectOriginalDefault,
      evidence,
    }) => {
      await choose()
      const destinationId = await preview()
      expect(targetPrompts()).toHaveLength(0)
      const consent = editor.getByRole('checkbox')
      await editor.getByText(/DSH session search has separate permissions/).waitFor()
      await consent.check()
      await documentField.fill('SHARED_BRIEF')
      expect(await consent.isChecked()).toBe(false)
      await consent.check()
      await editor.getByText(/details you removed/).waitFor()
      const task = editor.getByRole('textbox', { name: /what should happen next/i })
      const saved = page.waitForResponse(
        (response) =>
          response.url().includes('/api/dshAcp/handoff') &&
          response.request().postDataJSON()?.payload?.args?.command?.kind === 'save' &&
          response.request().postDataJSON()?.payload?.args?.command?.instruction === 'Only review the tests.',
      )
      await task.fill('Only review the tests.')
      expect(await consent.isChecked()).toBe(false)
      expect((await (await saved).json()).result.value).toMatchObject({ document: 'SHARED_BRIEF', allowHistory: false })
      await editor.getByText('Draft saved', { exact: true }).waitFor()
      await consent.check()
      await host.ctx.settings.replace('ui-theme', { preference: 'dark' })
      await host.ctx.settings.replace('locale', { preference: 'zh' })
      await page.setViewportSize({ width: 390, height: 844 })
      await editor.getByText(/接收方能查到从摘要中删去的内容/).waitFor()
      await editor.getByText(/另行批准 DSH 搜索后/).waitFor()
      expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      if (evidence) await page.screenshot({ path: join(evidence, 'handoff-consent-zh.png'), animations: 'disabled' })
      await page.setViewportSize({ width: 1680, height: 1000 })
      await host.ctx.settings.replace('locale', { preference: 'en' })
      await host.ctx.settings.replace('ui-theme', { preference: 'light' })
      await editor.getByText('Draft saved', { exact: true }).waitFor()
      await page.reload()
      await expect.poll(() => documentField.inputValue()).toBe('SHARED_BRIEF')
      expect(await editor.getByRole('checkbox').isChecked()).toBe(false)
      expect(await task.inputValue()).toBe('Only review the tests.')
      expect(targetPrompts()).toHaveLength(0)
      if (evidence)
        await page.screenshot({ path: join(evidence, 'handoff-edited-preview.png'), animations: 'disabled' })
      // The server accepts Send but the browser misses its response. Refresh must not resubmit it.
      let dropped = false
      await page.route('**/api/dshAcp/handoff', async (route) => {
        if (dropped || route.request().postDataJSON()?.payload?.args?.command?.kind !== 'send') return route.continue()
        const response = await route.fetch()
        expect((await response.json()).result.value.phase).toBe('queued')
        dropped = true
        return route.abort('connectionreset')
      })
      await editor.getByRole('button', { name: 'Send', exact: true }).click()
      await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
      expect(dropped).toBe(true)
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).toContain('SHARED_BRIEF')
      expect(targetPrompts()[0]).toContain('Only review the tests.')
      expect(targetPrompts()[0]).not.toMatch(/SOURCE_ONLY|My unsent source draft|read_handoff_history/)
      expect(await hasHistoryTool(destinationId)).toBe(false)
      expect(
        host.ctx.tools.get('session_search', required(host.ctx.agents.get(SessionId(destinationId)))),
      ).toBeUndefined()
      expectOriginalDefault('after delivering the edited handoff')
      await backToSource()
    },
  )
})

it('keeps an independently approved DSH search separate from a handoff without history', async () => {
  await withHandoff('search', async (f) => {
    const { host, page, sourceId, active, editor, evidence } = f
    await f.choose()
    const id = await f.preview()
    await f.documentField.fill('SHARED_BRIEF')
    const [delivered] = await Promise.all([
      host.whenTurnSettled(),
      editor.getByRole('button', { name: 'Send', exact: true }).click(),
    ])
    expect(delivered).toBe(id)
    expect(await f.hasHistoryTool(id)).toBe(false)
    expect(f.targetPrompts()[0]).toContain('SHARED_BRIEF')
    expect(f.targetPrompts()[0]).not.toMatch(/SOURCE_ONLY|My unsent source draft|read_handoff_history/)
    const plan = { label: 'SEPARATESEARCH', calls: [{ name: 'session_search', arguments: { query: 'SOURCE_ONLY' } }] }
    const records = () =>
      readFileSync(join(host.workspaceCwd, 'handoff-search.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as OptionalToolRecord)
    await writeComposerDraft(
      page,
      active.locator('[data-composer-input]').first(),
      OPTIONAL_TOOL_PLAN + JSON.stringify(plan),
    )
    const settled = host.whenTurnSettled(30_000)
    void settled.catch(() => {})
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    const approval = page.locator('[data-approval-key]').filter({ hasText: 'SOURCE_ONLY' })
    await approval.getByText(/separate permissions from handoff history/).waitFor()
    expect(await approval.innerText()).toContain('Search for "SOURCE_ONLY"')
    expect(await approval.innerText()).not.toContain('Allow once: Allow this operation')
    expect(records().some((entry) => entry.kind === 'call')).toBe(false)
    if (evidence) await page.screenshot({ path: join(evidence, 'handoff-search-approval.png'), animations: 'disabled' })
    await approval.getByRole('button', { name: 'Allow once', exact: true }).click()
    expect(await settled).toBe(id)
    const result = callResult(records(), 'session_search')
    expect(result.isError).toBe(false)
    expect(result.text).toContain(sourceId)
    expect(result.text).not.toContain('My unsent source draft')
    expect(await f.hasHistoryTool(id)).toBe(false)
  })
})

it('changes optional tools from plugin details and hands off only the summary', async () => {
  await withHandoff('optional-tools', async (f) => {
    const { host, page, editor } = f
    const sourceAgent = required(host.ctx.agents.get(SessionId(f.sourceId)))
    const canCreate = () => Boolean(host.ctx.tools.get('create_agent_session', sourceAgent))
    const detail = await openAcpPluginDetail(page)
    await detail.getByText('Sessions and collaboration', { exact: true }).click()
    const create = detail.getByRole('switch', { name: 'Allow models to start Agent chats' })
    const history = detail.getByRole('switch', { name: 'Offer the option to share chat history at handoff' })
    expect(await create.getAttribute('aria-checked')).toBe('true')
    expect(await history.getAttribute('aria-checked')).toBe('true')
    expect(canCreate()).toBe(true)
    await create.click()
    await expect.poll(canCreate).toBe(false)
    expect(await history.getAttribute('aria-checked')).toBe('true')
    await history.click()
    await expect.poll(() => history.getAttribute('aria-checked')).toBe('false')
    if (f.evidence)
      await page.screenshot({ path: join(f.evidence, 'optional-session-tools.png'), animations: 'disabled' })

    await returnToConversation(page, f.sourceId)
    await f.choose()
    await f.handoff.click()
    await expect.poll(() => f.documentField.inputValue()).toBe('Generated brief containing SOURCE_ONLY')
    expect(await editor.getByRole('checkbox').count()).toBe(0)
    await editor.getByText(/DSH session search has separate permissions/).waitFor()
    const targetId = required(await f.active.getAttribute('data-conversation-session'))
    await editor.getByRole('button', { name: 'Send', exact: true }).click()
    await f.active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
    expect(f.targetPrompts()).toHaveLength(1)
    expect(f.targetPrompts()[0]).toContain('Generated brief containing SOURCE_ONLY')
    expect(f.targetPrompts()[0]).not.toContain('read_handoff_history')
    expect(await f.hasHistoryTool(targetId)).toBe(false)

    const settings = await openAcpPluginDetail(page)
    const heading = settings.getByText('Sessions and collaboration', { exact: true })
    await heading.waitFor()
    if (!(await create.isVisible())) await heading.click()
    await create.click()
    await expect.poll(canCreate).toBe(true)
    await history.click()
    await expect.poll(() => history.getAttribute('aria-checked')).toBe('true')
    expect(await f.hasHistoryTool(targetId)).toBe(false)
  })
}, 120000)

it('grants history access only after the handoff is explicitly sent', async () => {
  await withHandoff(
    'history',
    async ({
      host,
      page,
      sourceId,
      choose,
      preview,
      active,
      editor,
      hasHistoryTool,
      targetPrompts,
      expectOriginalDefault,
      backToSource,
    }) => {
      const { project, checkout } = await enterSourceCheckout(host, sourceId)
      await choose()
      const grantedId = await preview()
      await editor.getByRole('checkbox').check()
      expect(await hasHistoryTool(grantedId)).toBe(false)
      const target = required(host.ctx.agents.get(SessionId(grantedId)))
      expect(host.ctx.workingDirectory.get(target.session)).toBe(checkout)
      expect(project.sessionIds).toContain(target.id)
      expect(targetPrompts()).toHaveLength(0)
      const [deliveredTo] = await Promise.all([
        host.whenTurnSettled(),
        editor.getByRole('button', { name: 'Send', exact: true }).click(),
      ])
      expect(deliveredTo).toBe(grantedId)
      await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()
      expect(targetPrompts()).toHaveLength(1)
      expect(targetPrompts()[0]).toContain('Generated brief containing SOURCE_ONLY')
      expect(targetPrompts()[0]).toContain('read_handoff_history')
      expect(targetPrompts()[0]).not.toContain('My unsent source draft')
      expect(await hasHistoryTool(grantedId)).toBe(true)
      expectOriginalDefault('after delivering the handoff with history access')
      const name = 'read_handoff_history'
      const calls = [
        { name, arguments: { query: 'source_only', role: 'user' } },
        // The handoff summary was produced after the source cut, and an unsent draft is never a turn.
        { name, arguments: { query: 'source_only', role: 'assistant' } },
        { name, arguments: { query: 'unsent source draft' } },
      ]
      const plan = { label: 'history-search', fixtureAvailable: false, requiredTools: [name], calls }
      const settled = host.whenTurnSettled()
      await writeComposerDraft(page, active.locator('[data-composer-input]'), CREATOR_PLAN + JSON.stringify(plan))
      await active.getByRole('button', { name: 'Send message', exact: true }).click()
      expect(await settled).toBe(grantedId)
      await active.getByText(`E2E_CREATOR_DONE ${plan.label}`, { exact: true }).waitFor()
      const reads: CreatorRecord[] = readFileSync(join(host.workspaceCwd, 'history-reads.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      expect(reads.filter((row) => row.kind === 'failure')).toEqual([])
      expect(reads.filter((row) => row.kind === 'call').map((row) => JSON.parse(row.text!))).toEqual([
        { messages: [{ role: 'user', text: 'Please discuss SOURCE_ONLY.' }], nextCursor: null },
        { messages: [], nextCursor: null },
        { messages: [], nextCursor: null },
      ])
      await backToSource()
    },
  )
})

it('rechecks an issued history cursor after the native workspace archive action', async () => {
  await withHandoff('history-archive', async ({ host, page, active, sourceId, choose, preview, editor, evidence }) => {
    const registry = required(handoffWorkspaces(host.ctx))
    const project = required(registry.resolveBySession(SessionId(sourceId)))
    const composer = active.locator('[data-composer-input]')
    const sendButton = active.getByRole('button', { name: 'Send message', exact: true })
    const send = async (text: string, continuation = '') => {
      await writeComposerDraft(page, composer, text)
      if (continuation) {
        // The prefix establishes Lexical's selection; insert the pagination fixture in one edit.
        await page.keyboard.insertText(continuation)
        expect(await composer.innerText()).toBe(text + continuation)
      }
      const [sessionId] = await Promise.all([host.whenTurnSettled(), sendButton.click()])
      return sessionId
    }
    const tail = 'ARCHIVE_SECOND_PAGE'
    expect(await send('ARCHIVE_FIRST_PAGE ', 'a'.repeat(9000) + tail)).toBe(sourceId)
    await choose()
    const target = await preview()
    await editor.getByRole('checkbox').check()
    const [deliveredTo] = await Promise.all([
      host.whenTurnSettled(),
      editor.getByRole('button', { name: 'Send', exact: true }).click(),
    ])
    expect(deliveredTo).toBe(target)
    await active.getByText('E2E_DONE mock-model-b', { exact: true }).waitFor()

    const history = 'read_handoff_history'
    const read = async (label: string, args: Record<string, unknown>) => {
      const plan = { label, fixtureAvailable: false, requiredTools: [], calls: [{ name: history, arguments: args }] }
      expect(await send(CREATOR_PLAN + JSON.stringify(plan))).toBe(target)
      const records: CreatorRecord[] = readFileSync(join(host.workspaceCwd, 'history-reads.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row))
      return records.filter((row) => row.label === label)
    }
    const first = await read('first', { role: 'user' })
    expect(first.find((row) => row.kind === 'complete')).toBeDefined()
    const firstText = required(first.find((row) => row.kind === 'call')?.text)
    expect(firstText).toContain('ARCHIVE_FIRST_PAGE')
    expect(firstText).not.toContain(tail)
    const cursor = JSON.parse(firstText).nextCursor
    expect(typeof cursor).toBe('string')
    const access = await read('before-archive', { cursor })
    expect(access.find((row) => row.kind === 'call')?.text).toContain(tail)

    const archive = async () => {
      await page.locator(`[data-row-key="workspace:${project.id}"]`).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Archive all sessions', exact: true }).click()
    }
    await writeComposerDraft(page, composer, 'E2E_STOP')
    await sendButton.click()
    await active.getByText('E2E_RUNNING', { exact: true }).waitFor()
    await archive()
    await page.getByText('1 session is still running. Stop it and try again.', { exact: true }).waitFor()
    expect(registry.archivedSessionIds).not.toContain(SessionId(sourceId))
    expect(registry.archivedSessionIds).not.toContain(SessionId(target))
    if (evidence) await page.screenshot({ path: join(evidence, 'archive-active.png'), animations: 'disabled' })
    const [stoppedId] = await Promise.all([
      host.whenTurnSettled(),
      page.getByRole('button', { name: 'Stop generating', exact: true }).click(),
    ])
    expect(stoppedId).toBe(target)
    await archive()
    await expect.poll(() => registry.archivedSessionIds).toEqual(expect.arrayContaining([sourceId, target]))
    if (evidence) await page.screenshot({ path: join(evidence, 'archive-idle.png'), animations: 'disabled' })

    // Reopen only the recipient so it can actually present the same cursor over MCP.
    await host.ctx.workspaceController.unarchiveSession({ sessionId: SessionId(target) })
    await page.locator(`[data-row-key="session:${target}"]`).click()
    expect(registry.archivedSessionIds).toContain(SessionId(sourceId))
    const firstPageDenied = await read('after-archive-first-page', { role: 'user' })
    const nextPageDenied = await read('after-archive-next-page', { cursor })
    for (const refused of [firstPageDenied, nextPageDenied]) {
      expect(refused.find((row) => row.kind === 'directory')?.names).not.toContain(history)
      expect(refused.find((row) => row.kind === 'call')?.text).toBe('ACP_TEAM_TOOL_UNAVAILABLE')
      expect(refused.find((row) => row.kind === 'failure')).toBeDefined()
      expect(refused.find((row) => row.kind === 'complete')).toBeUndefined()
    }
    if (evidence)
      writeFileSync(
        join(evidence, 'archive-handoff.json'),
        JSON.stringify(
          {
            sourceId,
            target,
            cursor,
            secondPageContainedTailBeforeArchive: true,
            sourceRemainsArchived: true,
            firstPageDenied,
            nextPageDenied,
          },
          null,
          2,
        ),
      )
  })
})

it.each(['blank', 'handoff'] as const)(
  'keeps a sidebar-only %s transition in the pane that chose it',
  async (choice) => {
    await withHandoff(
      'sidebar-' + choice,
      async ({
        page,
        choose,
        sourceId,
        blank,
        handoff,
        targetPrompts,
        sourceAdapter,
        editor,
        hasHistoryTool,
        evidence,
      }) => {
        await page.getByRole('button', { name: 'New session', exact: true }).last().click()
        const main = page.locator('[data-conversation-session]:visible').first()
        await expect.poll(() => main.getAttribute('data-conversation-session')).not.toBe(sourceId)
        const mainId = await main.getAttribute('data-conversation-session')
        const sourcePane = await dockSessionBeside(page, sourceId)
        const pane = page.locator('[data-dockkit-pane]').filter({ has: sourcePane })
        const paneId = required(await pane.getAttribute('data-dockkit-pane'))
        await choose()
        if (choice === 'blank') await blank.click()
        else {
          await handoff.click()
          await editor.waitFor()
        }
        const destination = page.locator(
          `[data-dockkit-pane="${paneId}"] [data-sidebar-chat] [data-conversation-session]:visible`,
        )
        await expect.poll(() => destination.getAttribute('data-conversation-session')).not.toBe(sourceId)
        const id = required(await destination.getAttribute('data-conversation-session'))
        expect(await main.getAttribute('data-conversation-session')).toBe(mainId)
        expect(sourceAdapter.summaries).toBe(choice === 'blank' ? 0 : 1)
        if (evidence)
          await page.screenshot({ path: join(evidence, 'sidebar-' + choice + '.png'), animations: 'disabled' })
        expect(targetPrompts()).toEqual([])
        expect(await hasHistoryTool(id)).toBe(false)
        if (choice === 'handoff') {
          expect(await editor.getByRole('textbox', { name: 'Handoff document' }).inputValue()).toContain('SOURCE_ONLY')
        } else {
          expect(await destination.locator('[data-composer-input]').innerText()).not.toContain('SOURCE_ONLY')
        }
      },
    )
  },
)

it('checks an unknown delivery before retry and retains edits made just before a disconnect', async () => {
  await withHandoff('offline', async ({ choose, preview, editor, page, documentField, targetPrompts, evidence }) => {
    await choose()
    await preview()
    let offline = false
    let sends = 0
    await page.route('**/api/dshAcp/handoff', async (route) => {
      const command = route.request().postDataJSON()?.payload?.args?.command
      if (command?.kind === 'send') {
        sends++
        offline = true
      }
      if (offline) return route.abort('connectionreset')
      return route.continue()
    })
    await documentField.fill('Last edit before disconnect')
    const consent = editor.getByRole('checkbox')
    await consent.check()
    await editor.getByRole('button', { name: 'Send', exact: true }).click()
    const verify = editor.getByRole('button', { name: 'Check status' })
    await verify.waitFor()
    expect(await consent.isChecked()).toBe(false)
    expect(await editor.getByRole('button', { name: 'Send', exact: true }).count()).toBe(0)
    expect(await editor.getByRole('button', { name: 'Copy handoff' }).isEnabled()).toBe(true)
    if (evidence) await page.screenshot({ path: join(evidence, 'handoff-offline.png'), animations: 'disabled' })
    offline = false
    await verify.click()
    await editor.getByText('Draft saved', { exact: true }).waitFor()
    expect(await consent.isChecked()).toBe(false)
    await page.reload()
    await expect.poll(() => documentField.inputValue()).toBe('Last edit before disconnect')
    expect(sends).toBe(1)
    expect(targetPrompts()).toHaveLength(0)
  })
})

it('protects local edits when another window has already saved a different handoff', async () => {
  await withHandoff(
    'conflict',
    async ({ browser, host, choose, preview, page, editor, documentField, targetPrompts, evidence }) => {
      await choose()
      const id = await preview()
      const other = await newEnglishPage(browser)
      try {
        await other.goto(host.authenticatedUrl)
        await other.locator(`[data-row-key="session:${id}"]`).click()
        const otherEditor = other.locator('[data-acp-handoff-editor]')
        const otherField = otherEditor.getByRole('textbox', { name: 'Handoff document', exact: true })
        await otherField.waitFor()
        await page.bringToFront()
        await documentField.fill('Draft from the first window')
        await editor.getByText('Draft saved', { exact: true }).waitFor()
        // The second editor may learn of this through focus or a refused save.
        await otherField.fill('Edits in the second window')
        await other.bringToFront()
        await otherEditor.getByText(/Another window changed/).waitFor()
        expect(await otherField.inputValue()).toBe('Edits in the second window')
        expect(await otherEditor.getByRole('button', { name: 'Send', exact: true }).count()).toBe(0)
        expect(await otherEditor.getByRole('button', { name: 'Copy handoff' }).isEnabled()).toBe(true)
        if (evidence) await other.screenshot({ path: join(evidence, 'handoff-conflict.png'), animations: 'disabled' })
        await otherEditor.getByRole('button', { name: 'Load saved draft' }).click()
        await expect.poll(() => otherField.inputValue()).toBe('Draft from the first window')
        expect(await otherEditor.getByRole('checkbox').isChecked()).toBe(false)
        expect(targetPrompts()).toHaveLength(0)

        // A newer save can also arrive while the other window is about to discard.
        const originalSize = required(other.viewportSize())
        await other.setViewportSize({ width: 390, height: 540 })
        await otherEditor.getByRole('button', { name: 'Discard handoff', exact: true }).click()
        const discard = other.getByRole('dialog', { name: 'Discard this handoff draft?' })
        await discard.getByRole('button', { name: 'Discard handoff', exact: true }).focus()
        await page.bringToFront()
        await documentField.fill('Updated while confirming discard')
        await editor.getByText('Draft saved', { exact: true }).waitFor()
        await other.bringToFront()
        // Headless windows can both retain focus. Trigger the same refresh as switching windows.
        await other.evaluate(() => window.dispatchEvent(new Event('focus')))
        const conflict = otherEditor.getByRole('alert').filter({ hasText: /Another window changed/ })
        await conflict.waitFor()
        expect(await discard.isVisible()).toBe(false)
        expect(
          await conflict.evaluate((alert) => {
            const box = alert.getBoundingClientRect()
            const editor = alert.closest('form')!.getBoundingClientRect()
            return alert === document.activeElement && box.top >= editor.top - 1 && box.bottom <= editor.bottom + 1
          }),
        ).toBe(true)
        await other.keyboard.press('Enter')
        expect(await otherField.inputValue()).toBe('Draft from the first window')
        await other.keyboard.press('Tab')
        const reload = otherEditor.getByRole('button', { name: 'Load saved draft' })
        expect(await reload.evaluate((el) => el === document.activeElement)).toBe(true)
        await other.keyboard.press('Enter')
        await expect.poll(() => otherField.inputValue()).toBe('Updated while confirming discard')
        await other.setViewportSize(originalSize)

        // Hold B's autosave behind A's final action. Its late reply contains A's
        // terminal state, never an acknowledgement of B's pending text.
        const clipboard = await captureHandoffClipboard(other)
        const resume = Promise.withResolvers<void>()
        let saves = 0
        await other.route('**/api/dshAcp/handoff', async (route) => {
          if (route.request().postDataJSON()?.payload?.args?.command?.kind === 'save') {
            saves++
            await resume.promise
          }
          return route.continue()
        })
        const task = otherEditor.getByRole('textbox', { name: /What should happen next/ })
        try {
          await otherEditor.getByRole('checkbox').check()
          await task.fill('Unsaved task /review')
          await expect.poll(() => saves).toBe(1)
          await page.bringToFront()
          await editor.getByRole('button', { name: 'Discard handoff', exact: true }).click()
          await page
            .getByRole('dialog', { name: 'Discard this handoff draft?' })
            .getByRole('button', { name: 'Discard handoff', exact: true })
            .click()
          await editor.waitFor({ state: 'hidden' })
        } finally {
          resume.resolve()
        }
        await other.bringToFront()
        await otherEditor.getByText(/Another window discarded/).waitFor()
        expect(await task.inputValue()).toBe('Unsaved task /review')
        expect(await task.isEditable()).toBe(false)
        expect(await otherField.isEditable()).toBe(false)
        expect(await otherEditor.getByRole('checkbox').count()).toBe(0)
        expect(await otherEditor.getByRole('button').allTextContents()).toEqual(['Close copy', 'Copy handoff'])
        await otherEditor.getByRole('button', { name: 'Copy handoff' }).click()
        await otherEditor.getByText(/Document and task copied/).waitFor()
        expect(clipboard).toHaveLength(1)
        expect(clipboard[0]).toContain('Unsaved task')
        expect(clipboard[0]).not.toMatch(/read_handoff_history|\/review/)
        if (evidence) await other.screenshot({ path: join(evidence, 'handoff-local-copy.png'), animations: 'disabled' })
        await otherEditor.getByRole('button', { name: 'Close copy' }).click()
        await otherEditor.waitFor({ state: 'hidden' })
        expect(saves).toBe(1)
        expect(targetPrompts()).toHaveLength(0)
      } finally {
        await other.close()
      }
    },
  )
})

it('shows the transfer choice only in the window that used the model picker', async () => {
  await withHandoff(
    'two-windows',
    async ({ browser, host, sourceId, choose, page, dialog, targetPrompts, sourceAdapter }) => {
      const observer = await newEnglishPage(browser)
      try {
        await observer.goto(host.authenticatedUrl)
        await observer.locator(`[data-row-key="session:${sourceId}"]`).click()
        const sameSource = observer.locator(`[data-conversation-session="${sourceId}"]:visible`)
        await sameSource.getByText('Source session ready.', { exact: true }).waitFor()
        await page.bringToFront()
        await choose()
        await sameSource.getByRole('button', { name: /^Select model, current source-model/ }).waitFor()
        expect(await observer.getByRole('dialog', { name: /^Switch to / }).count()).toBe(0)
        expect(await dialog.isVisible()).toBe(true)
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        expect(targetPrompts()).toHaveLength(0)
        expect(sourceAdapter.summaries).toBe(0)
      } finally {
        await observer.close()
      }
    },
  )
})
