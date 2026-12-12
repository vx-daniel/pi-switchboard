/**
 * The admin UI against the Viaanix One UI kit (`docs/design/viaanix-ui-kit.html`), in a real
 * browser: the built proxy (`dist/`) serves the built pages, and Playwright's Chromium draws every
 * page in light and dark, wide and narrow. Run with `pnpm run test:design`, which builds first;
 * not part of the gate (it needs a browser), CI runs it as its own job.
 *
 * Checked on every view: the kit's grounds and type, no sideways scroll, no bar on one edge (the
 * admin UI marks selection with a whole border, never the kit's bar on the left), and the WCAG AA
 * contrast of every piece of text. Then the selected states, and the narrow screen's drawer.
 *
 * Offline like the other suites: a fixture agent dir with the local mock provider, and a sealed
 * session cookie instead of a GitHub sign-in. One chat has its credential refused, so the
 * failing-login banners show over every page and are checked with it. Screenshots land in
 * `test-results/design/`.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { createSealer } from '@proxy/admin/sealed'
import { isRecord } from '@proxy/utils/guards'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test'

import { loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import { freePort } from '../fixtures/local-server'
import {
  finishChunk,
  httpError,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { designChromium, platformEnv } from '../fixtures/platform-env'
import { edgeBars, lowContrast, rgbOf, strongestContrast } from './kit-rules'
import { auditPage, axisPixels } from './page-audit'

/** The built proxy the browser is pointed at. */
const ENTRY = 'dist/index.mjs'
/** The built admin pages; without them the admin listener serves a "not in this build" page. */
const ADMIN_PAGES = 'dist/admin-ui/index.html'
/** Where the screenshots go, for a look when a check fails. */
const SCREENSHOTS = 'test-results/design'
/** The signed-in editor. */
const EDITOR = 'alice'
/** The session key the proxy and the sealed cookie share: at least 32 bytes. */
const SESSION_KEY = 'notarealsecret-design-session-key-0123456789'
/** How long the sealed session lasts. */
const SESSION_MS = 3_600_000
/** How long the proxy gets to answer, polled every {@link READY_POLL_MS}. */
const READY_TIMEOUT_MS = 30_000
const READY_POLL_MS = 100
/** Time for a page's reads to land and its fonts to load after its title shows. */
const SETTLE_MS = 800
/** A browser test's budget: each page loads the built bundle and draws its charts. */
const BROWSER_TEST_MS = 60_000

/**
 * The pages, by the address's hash, each with a text only that page shows once its reads have
 * landed with the seeded data: a populated row or panel, never its empty state.
 */
const PAGES = [
  ['overview', 'Where traffic went'],
  ['requests', 'design/echo'],
  ['router', 'design/echo'],
  ['accounts', 'design-2'],
  ['stats', 'By model'],
  ['doctor', 'Findings'],
  ['connect', 'Base URL'],
  ['activity', 'Audit trail'],
  ['settings', 'Config file']
] as const
/** The seeded chats, and the status each must get: two answered, one failing, one refused. */
const SEED = [
  ['main', 200],
  ['main', 200],
  ['design/broken', 502],
  ['design/locked', 502]
] as const
/** What the failing-login banner says, over every page once the refused chat is seen. */
const BANNER = 'its credential fails'
/** How long the stats get to record the seed: the recorder writes every 5 s. */
const STATS_TIMEOUT_MS = 15_000
/** The kit's colours a page is checked against, per theme, as the browser reports them. */
const KIT = {
  light: { page: 'rgb(244, 246, 251)', surface: 'rgb(255, 255, 255)' },
  dark: { page: 'rgb(10, 14, 26)', surface: 'rgb(15, 20, 36)' }
} as const
/** The rail: navy in both themes, the dark theme's surface. */
const RAIL = KIT.dark.surface
/** The kit's filled primary button, the same in both themes: Blue strong with white text. */
const PRIMARY_BUTTON = { background: '0,112,221', text: '255,255,255' }
/** A 1 px ring (Tailwind's `ring-1`), which the browser may report a hair under 1 px. */
const ONE_PX_RING = /0px 0px 0px (?:0\.9\d*|1)px/u
/** WCAG AA's contrast for normal text: the chart's 10 px labels are normal text. */
const NORMAL_TEXT = 4.5
/** The widths checked: a desktop, and a phone where the rail becomes a drawer. */
const WIDE = 1440
const NARROW = 420
const HEIGHT = 900

let browser: Browser
let adminUrl: string
let proxyOutput = ''
/** What the suite started, undone in reverse order after it, however far `beforeAll` got. */
const cleanups: (() => Promise<void> | void)[] = []
const cookie = createSealer(SESSION_KEY).seal(
  'session',
  { sid: 'design-check', login: EDITOR, id: 1, role: 'editor', team: null, iat: Date.now() },
  Date.now() + SESSION_MS
)

/**
 * Waits until a URL answers 200, or fails with what the proxy printed.
 *
 * @param url - the address to poll
 */
async function waitUntilServed(url: string): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // Not listening yet.
    }
    await sleep(READY_POLL_MS)
  }
  throw new Error(`${url} did not answer within ${String(READY_TIMEOUT_MS)} ms:\n${proxyOutput}`)
}

/**
 * Sends one chat through the proxy, so the pages have requests, stats and a failure to show.
 *
 * @param apiUrl - the API listener's origin
 * @param model - the model or alias to ask
 * @returns the HTTP status the proxy answered with
 */
async function chat(apiUrl: string, model: string): Promise<number> {
  const response = await fetch(`${apiUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-switchboard-project': 'webapp' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] })
  })
  // Read to its end, so the request is over before the pages load.
  await response.arrayBuffer()
  return response.status
}

/**
 * Waits until the stats hold the seeded chats, so Stats and Overview show them, not their empty
 * state.
 *
 * @param apiUrl - the API listener's origin
 * @param count - how many requests the stats must hold
 */
async function waitForStats(apiUrl: string, count: number): Promise<void> {
  const deadline = Date.now() + STATS_TIMEOUT_MS
  while (Date.now() < deadline) {
    const usage: unknown = await (await fetch(`${apiUrl}/v1/switchboard/usage`)).json()
    const timeline = isRecord(usage) && Array.isArray(usage['timeline']) ? usage['timeline'] : []
    const requests = timeline.reduce<number>(
      (sum, bucket) =>
        sum + (isRecord(bucket) && typeof bucket['requests'] === 'number' ? bucket['requests'] : 0),
      0
    )
    if (requests >= count) return
    await sleep(READY_POLL_MS)
  }
  throw new Error(
    `the stats did not record ${String(count)} requests within ${String(STATS_TIMEOUT_MS)} ms`
  )
}

/**
 * Opens a browser context signed in as the editor, in a colour scheme and width.
 *
 * @param scheme - the system's preferred colour scheme
 * @param width - the viewport's width
 * @returns the context and its page
 */
async function signedIn(
  scheme: 'light' | 'dark',
  width: number
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    colorScheme: scheme,
    viewport: { width, height: HEIGHT }
  })
  await context.addCookies([
    {
      name: 'pi_switchboard_admin',
      value: cookie,
      domain: '127.0.0.1',
      path: '/admin',
      httpOnly: true
    }
  ])
  return { context, page: await context.newPage() }
}

/**
 * Opens a page of the admin UI, and waits for its seeded content, the failing-login banner and
 * the fonts.
 *
 * @param page - the browser page
 * @param hash - the address's hash, without `#/`
 * @param landmark - a text the page shows once its reads have landed, if any to wait for
 */
async function open(page: Page, hash: string, landmark?: string): Promise<void> {
  // A new query each time: the hash alone would keep the page that is open.
  await page.goto(`${adminUrl}/admin/?v=${String(Date.now())}#/${hash}`)
  await page.getByRole('button', { name: 'Sign out' }).waitFor()
  if (landmark !== undefined) {
    // Visible only: a filter's `<option>` carries the same text, hidden in its closed list.
    await page.locator('main').getByText(landmark).filter({ visible: true }).first().waitFor()
  }
  await page.getByText(BANNER).first().waitFor()
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  // Charts and transitions settle after the data lands.
  await page.waitForTimeout(SETTLE_MS)
}

/**
 * The strongest contrast the traffic chart's axis labels reach against the panel: their solid
 * strokes, where a label is drawn at full colour.
 *
 * @param page - the browser page, showing a chart
 * @param scheme - the theme the panel is drawn in
 * @returns the ratio
 */
async function axisLabelContrast(page: Page, scheme: 'light' | 'dark'): Promise<number> {
  return strongestContrast(await page.evaluate(axisPixels), rgbOf(KIT[scheme].surface))
}

/**
 * Reads a CSS colour as the page draws it, as `r,g,b` bytes.
 *
 * @param page - the browser page
 * @param selector - the element
 * @param property - `backgroundColor` or `color`
 * @returns the colour's bytes
 */
async function drawnColor(
  page: Page,
  selector: string,
  property: 'backgroundColor' | 'color'
): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((element, name) => {
      const canvas = document.createElement('canvas').getContext('2d')
      if (canvas === null) throw new Error('no 2D canvas')
      canvas.fillStyle = getComputedStyle(element)[name]
      canvas.fillRect(0, 0, 1, 1)
      return canvas.getImageData(0, 0, 1, 1).data.slice(0, 3).join(',')
    }, property)
}

beforeAll(async () => {
  if (!existsSync(ENTRY) || !existsSync(ADMIN_PAGES)) {
    throw new Error('the build is missing: run `pnpm run test:design`, which builds first')
  }
  mkdirSync(SCREENSHOTS, { recursive: true })
  const mock = await startMockProvider({
    echo: sse([...textChunks('hello'), finishChunk('stop')]),
    broken: httpError(500, { error: { message: 'down' } }),
    locked: httpError(401, { error: { message: 'invalid api key' } })
  })
  cleanups.push(async () => mock.close())
  const provider = mock.provider()
  const agentDir = await loadFixtureAgentDir({
    // `design-2` is a second login of `design`, so Accounts has two rows to select between.
    modelsJson: { providers: { 'design': provider, 'design-2': { baseUrl: provider['baseUrl'] } } },
    authJson: { 'design-2': { type: 'api_key', key: 'notarealsecret-design-2' } }
  })
  cleanups.push(() => {
    agentDir.remove()
  })
  writeProxyConfig(agentDir.path, {
    aliases: { main: { targets: ['design/echo'], fallbackOn: ['rate_limit'] } },
    budgets: { webapp: { week: 50 } }
  })
  const home = mkdtempSync(join(tmpdir(), 'pi-proxy-design-home-'))
  cleanups.push(() => {
    rmSync(home, { recursive: true, force: true })
  })
  const [apiPort, adminPort] = [await freePort(), await freePort()]
  const proxy: ChildProcess = spawn(process.execPath, [ENTRY], {
    env: {
      HOME: home,
      PI_SWITCHBOARD_AGENT_DIR: agentDir.path,
      PI_SWITCHBOARD_PORT: String(apiPort),
      PI_SWITCHBOARD_ADMIN_UI: 'true',
      PI_SWITCHBOARD_ADMIN_PORT: String(adminPort),
      PI_SWITCHBOARD_ADMIN_EDITORS: EDITOR,
      PI_SWITCHBOARD_GITHUB_CLIENT_ID: 'notarealsecret-client-id',
      PI_SWITCHBOARD_GITHUB_CLIENT_SECRET: 'notarealsecret-client-secret',
      PI_SWITCHBOARD_ADMIN_SESSION_KEY: SESSION_KEY,
      PI_SWITCHBOARD_LOG_FORMAT: 'json',
      ...platformEnv(home)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  cleanups.push(async () => {
    if (proxy.exitCode !== null || proxy.signalCode !== null) return
    const exited = once(proxy, 'exit')
    proxy.kill()
    await exited
  })
  proxy.stdout?.on('data', (data: Buffer) => (proxyOutput += data.toString()))
  proxy.stderr?.on('data', (data: Buffer) => (proxyOutput += data.toString()))
  const apiUrl = `http://127.0.0.1:${String(apiPort)}`
  adminUrl = `http://127.0.0.1:${String(adminPort)}`
  await waitUntilServed(`${apiUrl}/healthz`)
  await waitUntilServed(`${adminUrl}/admin/`)
  // Two answered, one the upstream fails, and one it refuses the credential of: a banner over every page.
  const statuses: number[] = []
  for (const [model] of SEED) statuses.push(await chat(apiUrl, model))
  // A seed that went wrong would turn every populated check below into an empty-state check.
  const expected = SEED.map(([, status]) => status)
  if (statuses.join() !== expected.join()) {
    throw new Error(`the seeded chats answered ${statuses.join()}, not ${expected.join()}`)
  }
  await waitForStats(apiUrl, SEED.length)
  browser = await chromium.launch(designChromium())
  cleanups.push(async () => browser.close())
}, READY_TIMEOUT_MS * 2)

afterAll(async () => {
  for (const cleanup of cleanups.toReversed()) await cleanup()
})

describe.each(['light', 'dark'] as const)('the %s theme', (scheme) => {
  describe.each([WIDE, NARROW])('at %i px', (width) => {
    let page: Page
    /** What went wrong on the wire while the pages loaded: failed requests and 4xx/5xx answers. */
    const failed: string[] = []
    const closeContext: (() => Promise<void>)[] = []

    beforeAll(async () => {
      const opened = await signedIn(scheme, width)
      closeContext.push(async () => opened.context.close())
      page = opened.page
      page.on('pageerror', (error) => failed.push(`page error: ${error.message}`))
      page.on('response', (response) => {
        if (response.status() >= 400) failed.push(`${String(response.status())} ${response.url()}`)
      })
      page.on('requestfailed', (request) => {
        // Leaving a page cuts its live requests stream; that is not a failure.
        if (request.failure()?.errorText !== 'net::ERR_ABORTED') failed.push(request.url())
      })
    })

    afterAll(async () => {
      for (const close of closeContext) await close()
    })

    // Catches a page that leaves the kit: the wrong ground, panel or rail colour (a theme not
    // applied, a light panel left in dark), the wrong type, a sideways scroll, a selection or banner
    // marked by a bar on one edge, text too faint to read, or a request that failed.
    test.each(PAGES)(
      '#/%s follows the kit',
      async (hash, landmark) => {
        failed.length = 0
        await open(page, hash, landmark)
        await page.screenshot({ path: `${SCREENSHOTS}/${scheme}-${String(width)}-${hash}.png` })
        const audit = await page.evaluate(auditPage)

        expect({
          page: audit.pageBackground,
          panels: audit.panelBackgrounds,
          rail: audit.railBackground
        }).toEqual({ page: KIT[scheme].page, panels: [KIT[scheme].surface], rail: RAIL })
        expect(audit.bodyFont).toMatch(/^Inter\b/u)
        expect(audit.titleFont).toMatch(/^"?Plus Jakarta Sans\b/u)
        expect(audit.loadedFonts).toEqual(expect.arrayContaining(['Inter', 'Plus Jakarta Sans']))
        expect(audit.overflowX).toBeLessThanOrEqual(0)
        expect(audit.squeezedHeadings).toEqual([])
        expect(edgeBars(audit.elements)).toEqual([])
        expect(lowContrast(audit.elements)).toEqual([])
        expect(failed).toEqual([])
      },
      BROWSER_TEST_MS
    )
  })

  // Catches selection drawn as the kit's bar on one edge, or not drawn at all: the open login's
  // row, the rail's current page, the palette's current item and a setting opened by its address
  // each take a tint and a whole 1 px border in their colour.
  test(
    'selection is a tint with a whole border',
    async () => {
      const { context, page } = await signedIn(scheme, WIDE)
      try {
        await open(page, 'accounts')
        const row = page.locator('tbody tr', { hasText: 'design-2' }).first()
        await row.getByText('design-2', { exact: true }).first().click()
        await expect
          .poll(async () => row.evaluate((tr) => getComputedStyle(tr).outlineStyle))
          .toBe('solid')
        expect(await row.evaluate((tr) => getComputedStyle(tr).outlineWidth)).toBe('1px')
        expect(await drawnColor(page, 'tbody tr[class*="outline"]', 'backgroundColor')).not.toBe(
          KIT[scheme].surface.replaceAll(/[^\d,]/gu, '')
        )
        await page.screenshot({ path: `${SCREENSHOTS}/${scheme}-selected-row.png` })
        await page.keyboard.press('Escape')

        const railItem = await page.locator('aside a[aria-current="page"]').evaluate((link) => {
          const style = getComputedStyle(link)
          return {
            widths: new Set([
              style.borderLeftWidth,
              style.borderRightWidth,
              style.borderTopWidth,
              style.borderBottomWidth
            ]).size,
            width: style.borderLeftWidth,
            sameColor: style.borderLeftColor === style.borderTopColor
          }
        })
        expect(railItem).toEqual({ widths: 1, width: '1px', sameColor: true })

        await page.keyboard.press('Control+k')
        await page.keyboard.press('ArrowDown')
        const paletteItem = page.locator('[role="dialog"] [aria-current="true"]')
        // daisyUI's menu items animate their box shadow (0.2 s), so the ring is read once it settles.
        await expect
          .poll(async () => paletteItem.evaluate((item) => getComputedStyle(item).boxShadow))
          .toMatch(ONE_PX_RING)
        await page.screenshot({ path: `${SCREENSHOTS}/${scheme}-palette.png` })
        await page.keyboard.press('Escape')

        await open(page, 'settings/port')
        const setting = page.locator('[aria-current="location"]')
        await expect
          .poll(async () => setting.evaluate((named) => getComputedStyle(named).boxShadow))
          .toMatch(ONE_PX_RING)
      } finally {
        await context.close()
      }
    },
    BROWSER_TEST_MS
  )

  // Catches the traffic chart's axis labels too faint to read (the canvas is out of the DOM text
  // check's reach), or left in the old theme's colours when the system switches scheme with the
  // chart open: a canvas keeps the colours it was drawn with until it is drawn again.
  test(
    'the traffic chart’s labels are readable, and follow a change of scheme',
    async () => {
      const other = scheme === 'light' ? 'dark' : 'light'
      const { context, page } = await signedIn(scheme, WIDE)
      try {
        await open(page, 'overview', 'Where traffic went')
        expect(await axisLabelContrast(page, scheme)).toBeGreaterThanOrEqual(NORMAL_TEXT)
        await page.emulateMedia({ colorScheme: other })
        await expect
          .poll(async () => axisLabelContrast(page, other))
          .toBeGreaterThanOrEqual(NORMAL_TEXT)
        await page.screenshot({ path: `${SCREENSHOTS}/${scheme}-to-${other}-chart.png` })
      } finally {
        await context.close()
      }
    },
    BROWSER_TEST_MS
  )

  // Catches the kit's filled button lost to daisyUI's theme colour (an ink shade in light, a pale
  // blue in dark), or its white text.
  test(
    'a filled primary button is the kit’s strong blue with white text',
    async () => {
      const { context, page } = await signedIn(scheme, WIDE)
      try {
        await open(page, 'router')
        const button = '.btn-primary:not(.btn-active, .btn-soft, .btn-ghost)'
        expect({
          background: await drawnColor(page, button, 'backgroundColor'),
          text: await drawnColor(page, button, 'color')
        }).toEqual(PRIMARY_BUTTON)
      } finally {
        await context.close()
      }
    },
    BROWSER_TEST_MS
  )

  // Catches the narrow screen's rail left off screen, or opened outside the viewport.
  test(
    'a narrow screen opens the rail as a drawer from the menu button',
    async () => {
      const { context, page } = await signedIn(scheme, NARROW)
      try {
        await open(page, 'overview')
        await page.getByLabel('Open the pages').click()
        const rail = page.locator('aside[data-theme]')
        await expect.poll(async () => (await rail.boundingBox())?.x).toBe(0)
        expect((await rail.boundingBox())?.width).toBeGreaterThan(0)
        await page.screenshot({ path: `${SCREENSHOTS}/${scheme}-narrow-drawer.png` })
      } finally {
        await context.close()
      }
    },
    BROWSER_TEST_MS
  )
})
