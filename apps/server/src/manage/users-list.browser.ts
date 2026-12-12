import { createServer } from 'node:net'
import { hasDatabase } from '@progwise/pforte-db/testing'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type AdminHarness, createAdminHarness } from '../test/admin-harness.js'

/**
 * The list of users in a real browser. What the server makes of an address is tested without one
 * (`users-list.test.ts`); this is about what the script of the list does, and what the page does without it: filters
 * that apply as they are chosen, the cursor that stays where it was, and the list that stands where it stood when
 * somebody comes back from a user.
 */

const ADMIN = 'admin@example.com'

/** A port nobody listens on. pforte has to know its own address before it starts. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, 'localhost', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

describe.skipIf(!hasDatabase)('the list of users in a real browser', () => {
  let h: AdminHarness
  let origin: string
  let chrome: Browser
  let context: BrowserContext
  let page: Page

  beforeAll(async () => {
    const port = await freePort()
    origin = `http://localhost:${port}`
    h = await createAdminHarness({ issuer: origin })
    await h.database.pool.query(`insert into claim_types (key, description, value_pattern, multi_valued) values ('team_code', 'The team', '^[A-Z]{3}$', false) on conflict do nothing`)
    // Thirty people named Zed, so that a list of them has pages and is longer than the window. Every third is locked,
    // every second has a team, and the teams alternate.
    for (let n = 1; n <= 30; n++) {
      const number = String(n).padStart(2, '0')
      const { rows } = await h.database.pool.query(`insert into users (email, first_name, last_name, status) values ($1, 'Zed', $2, $3) returning id`, [`zz${number}@example.com`, `Person${number}`, n % 3 === 0 ? 'locked' : 'active'])
      if (n % 2 === 0) await h.database.pool.query(`insert into user_claims (user_id, claim_type_key, value) values ($1, 'team_code', $2)`, [rows[0].id, n % 4 === 0 ? 'MUC' : 'BER'])
    }
    await h.app.listen({ port, host: 'localhost' })
    chrome = await chromium.launch({ channel: 'chrome' })
  })

  afterAll(async () => {
    await chrome?.close()
    await h?.close()
  })

  /** Signs the administrator in, as they would: password, then the code from the mail. */
  const signIn = async (options: Parameters<Browser['newContext']>[0] = {}) => {
    context = await chrome.newContext({ viewport: { width: 1100, height: 600 }, ...options })
    page = await context.newPage()
    await page.goto(`${origin}/manage`)
    await page.fill('#email', ADMIN)
    await page.fill('#password', 'dev-password')
    await page.click('form[action$="/login"] button[type="submit"]')
    await page.waitForURL(/\/interaction\/[^/]+\/code$/)
    await page.fill('#code', h.notifications.findLast((notification) => notification.kind === 'login-code' && notification.user.email === ADMIN)!.code!)
    await page.click('form[action$="/code"] button[type="submit"]')
    await page.waitForURL((url) => url.pathname === '/manage' || url.pathname.endsWith('/passkey-offer'))
    if (page.url().endsWith('/passkey-offer')) await page.click('form[action$="/passkey-offer/skip"] button')
    await page.waitForURL(`${origin}/manage`)
  }

  beforeEach(async () => {
    await h.settle()
    h.notifications.length = 0
    await h.database.pool.query('delete from rate_limits')
    await h.database.pool.query('delete from otp_codes')
    await h.database.pool.query(`update users set language = 'en' where email = $1`, [ADMIN])
    await h.database.pool.query(`update users set last_name = 'Person' || substring(email from 3 for 2) where email like 'zz%@example.com'`)
  })

  afterEach(async () => {
    await context?.close()
  })

  const names = () => page.$$eval('table.users tbody td a', (links) => links.map((link) => link.textContent))
  const query = () => new URL(page.url()).search
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('name') ?? '')
  /** Waits until the page shows the list of this address. */
  const shows = (search: string) => page.waitForURL((url) => url.pathname === '/manage/users' && url.search === search)

  it('applies a filter as it is chosen, an exact value after a pause in typing, and an emptied search at once', async () => {
    await signIn()
    await page.goto(`${origin}/manage/users`)

    // No claim is chosen: there is no condition to choose and no value to type.
    expect(await page.isDisabled('select[name="claimMode"]')).toBe(true)
    expect(await page.isDisabled('input[name="claimValue"]')).toBe(true)

    await page.fill('input[name="search"]', 'zed')
    await page.press('input[name="search"]', 'Enter')
    await shows('?search=zed')
    expect(await focused()).toBe('search')
    expect(await page.textContent('.pagination .range')).toBe('1–10 of 30')

    await page.selectOption('select[name="status"]', 'locked')
    await shows('?search=zed&status=locked')
    expect(await focused()).toBe('status')
    expect(await page.textContent('.pagination .range')).toBe('1–10 of 10')

    // A claim that is chosen is asked for as "Set" at first, and now the condition can be chosen.
    await page.selectOption('select[name="claimType"]', 'team_code')
    await shows('?search=zed&status=locked&claimType=team_code&claimMode=set')
    expect(await names()).toEqual(['Zed Person06', 'Zed Person12', 'Zed Person18', 'Zed Person24', 'Zed Person30'])
    expect(await page.isDisabled('select[name="claimMode"]')).toBe(false)
    expect(await page.isDisabled('input[name="claimValue"]')).toBe(true)

    await page.selectOption('select[name="claimMode"]', 'notSet')
    await shows('?search=zed&status=locked&claimType=team_code&claimMode=notSet')
    expect(await names()).toEqual(['Zed Person03', 'Zed Person09', 'Zed Person15', 'Zed Person21', 'Zed Person27'])

    // "Equals" opens the field for the value, with the cursor in it. Without a value it narrows nothing.
    await page.selectOption('select[name="claimMode"]', 'equals')
    await shows('?search=zed&status=locked&claimType=team_code&claimMode=equals')
    expect(await focused()).toBe('claimValue')
    expect(await page.textContent('.pagination .range')).toBe('1–10 of 10')

    // Typing is not sending: the list waits until the typing pauses, and the cursor is at the end of the value then.
    await page.keyboard.type('MU', { delay: 40 })
    expect(query()).toBe('?search=zed&status=locked&claimType=team_code&claimMode=equals')
    await page.keyboard.type('C', { delay: 40 })
    await shows('?search=zed&status=locked&claimType=team_code&claimMode=equals&claimValue=MUC')
    expect(await names()).toEqual(['Zed Person12', 'Zed Person24'])
    expect(await focused()).toBe('claimValue')
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).selectionStart)).toBe(3)

    // Taking the claim away takes its condition and its value along.
    await page.selectOption('select[name="claimType"]', '')
    await shows('?search=zed&status=locked')

    await page.fill('input[name="search"]', '')
    await shows('?status=locked')
    expect(await page.inputValue('input[name="search"]')).toBe('')
  })

  it('pages with the bar below the table: a choice is enough, and another page size starts at the first page', async () => {
    await signIn()
    await page.goto(`${origin}/manage/users?search=zed&sort=email&dir=desc&page=2`)
    expect(await names()).toEqual(Array.from({ length: 10 }, (_, index) => `Zed Person${20 - index}`))
    // The buttons that send a choice are for a page without script.
    expect(await page.locator('.pagination button').evaluateAll((buttons) => buttons.every((button) => (button as HTMLElement).hidden))).toBe(true)

    await page.selectOption('.pagination select[name="page"]', '3')
    await shows('?search=zed&sort=email&dir=desc&page=3')
    expect(await page.textContent('.pagination .range')).toBe('21–30 of 30')

    await page.selectOption('.pagination select[name="size"]', '25')
    await shows('?search=zed&sort=email&dir=desc&size=25')
    expect(await page.textContent('.pagination .range')).toBe('1–25 of 30')

    await page.click('.pagination a[rel="next"]')
    await shows('?search=zed&sort=email&dir=desc&size=25&page=2')
    expect(await names()).toEqual(['Zed Person05', 'Zed Person04', 'Zed Person03', 'Zed Person02', 'Zed Person01'])
    expect(await page.locator('.pagination a[rel="next"]').count()).toBe(0)

    // A filter starts at the first page again, and keeps the order and the page size.
    await page.selectOption('select[name="status"]', 'locked')
    await shows('?search=zed&status=locked&sort=email&dir=desc&size=25')
  })

  it('keeps the columns as wide as they are, whatever the list is sorted by and whichever page it shows', async () => {
    await signIn()
    const widths = () => page.$$eval('table.users th', (cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width)))
    await page.goto(`${origin}/manage/users`)
    const before = await widths()

    for (const address of ['?sort=email', '?sort=status&dir=desc', '?sort=lastSignIn&dir=desc&page=2', '?search=zed&status=locked&page=1', '?search=nobody-at-all']) {
      await page.goto(`${origin}/manage/users${address}`)
      expect(await widths()).toEqual(before)
    }
  })

  it('comes back from a user to the list as it was left: filters, order, page size, page, and where it stood, also after saving', async () => {
    await signIn()
    const list = '?search=zed&status=active&sort=email&dir=desc&size=25'
    /** Opens a user whose row is in the window, so that the click does not move the list, and says who it was. */
    const openFrom = async (top: number) => {
      await page.evaluate((y) => window.scrollTo(0, y), top)
      const name = await page.$$eval('table.users tbody td a', (links) => links.find((link) => link.getBoundingClientRect().top > 150 && link.getBoundingClientRect().bottom < window.innerHeight - 150)!.textContent!)
      await page.click(`table.users a:has-text("${name}")`)
      await page.waitForURL(/\/manage\/users\/[0-9a-f-]{36}\?/)
      return name
    }
    await page.goto(`${origin}/manage/users${list}`)

    await openFrom(420)
    await page.click('main a:has-text("Back to the list")')
    await shows(list)
    // Not where the browser goes by itself, which is the row of the user at the top of the window.
    await page.waitForFunction(() => window.scrollY === 420)

    // The same after the user was changed and saved, and after an action on them.
    const name = await openFrom(300)
    await page.fill('#lastName', `${name.split(' ')[1]}a`)
    await page.click('form.parts .form-head button[type="submit"]')
    await page.waitForSelector('.flash')
    expect(await page.textContent('.flash')).toContain(`${name}a was saved.`)
    await page.click('a:has-text("Sign out everywhere")')
    await page.click('main form button[type="submit"]')
    await page.waitForSelector('.flash')
    await page.click('main a:has-text("Back to the list")')
    await shows(list)
    await page.waitForFunction(() => window.scrollY === 300)
    expect(await page.textContent('.pagination .range')).toBe('1–20 of 20')
    expect(await page.inputValue('.pagination select[name="size"]')).toBe('25')
    expect(await names()).toContain(`${name}a`)

    // Opening the list anew is not coming back: it starts at its top.
    await page.goto(`${origin}/manage/users${list}`)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })

  it('works without the script: the Enter key and the buttons send the forms, and the way back leads to the row of the user', async () => {
    await signIn({ javaScriptEnabled: false })
    await page.goto(`${origin}/manage/users`)

    // Nothing is disabled that only a script could enable again.
    expect(await page.isDisabled('select[name="claimMode"]')).toBe(false)
    expect(await page.isDisabled('input[name="claimValue"]')).toBe(false)

    await page.fill('input[name="search"]', 'zed')
    await page.selectOption('select[name="claimType"]', 'team_code')
    await page.selectOption('select[name="claimMode"]', 'equals')
    await page.fill('input[name="claimValue"]', 'BER')
    await page.press('input[name="claimValue"]', 'Enter')
    await page.waitForURL(/claimValue=BER/)
    expect(await names()).toEqual(['Zed Person02', 'Zed Person06', 'Zed Person10', 'Zed Person14', 'Zed Person18', 'Zed Person22', 'Zed Person26', 'Zed Person30'])

    await page.selectOption('select[name="claimMode"]', 'notSet')
    await page.click('.filters .search button')
    await page.waitForURL(/claimMode=notSet/)
    expect(await page.textContent('.pagination .range')).toBe('1–10 of 15')

    await page.selectOption('.pagination select[name="page"]', '2')
    await page.click('.pagination form:has(select[name="page"]) button')
    await page.waitForURL(/page=2/)
    expect(await names()).toEqual(['Zed Person21', 'Zed Person23', 'Zed Person25', 'Zed Person27', 'Zed Person29'])

    await page.selectOption('.pagination select[name="size"]', '100')
    await page.click('.pagination form:has(select[name="size"]) button')
    await page.waitForURL(/size=100/)
    expect(await page.textContent('.pagination .range')).toBe('1–15 of 15')

    await page.click('table.users a:has-text("Zed Person29")')
    await page.waitForURL(/\/manage\/users\/[0-9a-f-]{36}\?/)
    await page.click('main a:has-text("Back to the list")')
    await page.waitForURL(/\/manage\/users\?.*#user-[0-9a-f-]{36}$/)
    expect(await page.locator('table.users tr:target a').textContent()).toBe('Zed Person29')
    expect(await page.locator('table.users tr:target').evaluate((row) => row.getBoundingClientRect().top >= 0 && row.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true)
  })

  it('runs the one script of the list and no other', async () => {
    await signIn()
    const refused: string[] = []
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) refused.push(message.text())
    })
    await page.goto(`${origin}/manage/users`)
    expect(refused).toEqual([])

    await page.evaluate(() => {
      const other = document.createElement('script')
      other.textContent = 'document.title = "run"'
      document.body.append(other)
    })
    await expect.poll(() => refused.length).toBe(1)
    expect(await page.title()).not.toBe('run')
  })
})
