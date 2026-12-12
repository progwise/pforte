import { createServer } from 'node:net'
import { hasDatabase } from '@progwise/pforte-db/testing'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type AdminHarness, createAdminHarness } from '../test/admin-harness.js'

/**
 * The form of a user in a real browser. What the server does with it is tested without one (`users.test.ts`); this
 * is about what only a browser decides: which button the Enter key presses, what a form sends back that nobody
 * touched, and where the heading of the form with its two buttons is while a long list of claims is scrolled.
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

describe.skipIf(!hasDatabase)('the form of a user in a real browser', () => {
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
    await h.app.listen({ port, host: 'localhost' })
    chrome = await chromium.launch({ channel: 'chrome' })
  })

  afterAll(async () => {
    await chrome?.close()
    await h?.close()
  })

  beforeEach(async () => {
    await h.settle()
    h.notifications.length = 0
    await h.database.pool.query('delete from rate_limits')
    await h.database.pool.query('delete from otp_codes')
    await h.database.pool.query(`delete from users where email like 'new.%@example.com'`)
    await h.database.pool.query(`delete from user_claims where claim_type_key = 'team_code'`)
    await h.database.pool.query(`update users set language = 'en' where email = $1`, [ADMIN])
    context = await chrome.newContext()
    page = await context.newPage()

    // Signs the administrator in, as they would: password, then the code from the mail.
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
  })

  afterEach(async () => {
    await context?.close()
  })

  const focused = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute('name') || '')
  const claimsOf = async (email: string) =>
    (await h.database.pool.query(`select value from user_claims where claim_type_key = 'team_code' and user_id = (select id from users where email = $1)`, [email])).rows.map((row) => row.value)

  it('creates a user with a claim with the Enter key: the one button of the form is the one it presses', async () => {
    await page.goto(`${origin}/manage/users/new`)
    await page.fill('#firstName', 'Neo')
    await page.check('input[name="include_team_code"]')
    await page.fill('#claim_team_code', 'MUC')
    await page.fill('#lastName', 'Enter')
    await page.fill('#email', 'new.enter@example.com')
    await page.press('#email', 'Enter')
    await page.waitForURL(/\/manage\/users\/[0-9a-f-]{36}$/)

    expect(await page.textContent('.flash')).toContain('Neo Enter was created.')
    expect(await page.isChecked('input[name="include_team_code"]')).toBe(true)
    expect(await page.inputValue('#claim_team_code')).toBe('MUC')
    expect(await claimsOf('new.enter@example.com')).toEqual(['MUC'])
  })

  it('saves with the Enter key on the page of a user, and removes a claim only when its box was unticked and the form saved', async () => {
    await h.database.pool.query(`insert into users (email, first_name, last_name) values ('new.held@example.com', 'Neo', 'Held')`)
    const id = (await h.database.pool.query(`select id from users where email = 'new.held@example.com'`)).rows[0].id as string
    await h.database.pool.query(`insert into user_claims (user_id, claim_type_key, value) values ($1, 'team_code', 'MUC')`, [id])
    await page.goto(`${origin}/manage/users/${id}`)

    await page.fill('#lastName', 'Kept')
    await page.press('#lastName', 'Enter')
    await page.waitForSelector('.flash')
    expect(await page.textContent('.flash')).toContain('Neo Kept was saved.')
    expect(await claimsOf('new.held@example.com')).toEqual(['MUC'])

    // Unticked, the field keeps what it holds and can still be typed into; nothing has happened yet.
    await page.uncheck('input[name="include_team_code"]')
    expect(await page.inputValue('#claim_team_code')).toBe('MUC')
    expect(await page.isEnabled('#claim_team_code')).toBe(true)
    expect(await claimsOf('new.held@example.com')).toEqual(['MUC'])

    await page.click('form.parts .form-head button[type="submit"]')
    await page.waitForSelector('.flash')
    expect(await claimsOf('new.held@example.com')).toEqual([])
    expect(await page.isChecked('input[name="include_team_code"]')).toBe(false)
    expect(await page.inputValue('#claim_team_code')).toBe('')
  })

  it('sends back untouched what it showed: saving the profile alone leaves every claim as it is, also one changed elsewhere and one with a line break', async () => {
    await h.database.pool.query(`insert into users (email, first_name, last_name) values ('new.stale@example.com', 'Neo', 'Stale')`)
    const id = (await h.database.pool.query(`select id from users where email = 'new.stale@example.com'`)).rows[0].id as string
    // The API takes a value with a line break. A field of one line drops the break, a field of several shows two values.
    await h.database.pool.query(
      `insert into user_claims (user_id, claim_type_key, value) values ($1, 'team_code', 'MUC'), ($1, 'branch_code', E'A\\nB'), ($1, 'partner_no', E'00801\\n00802'), ($1, 'partner_no', '00803')`,
      [id],
    )
    const claims = async () =>
      (await h.database.pool.query(`select claim_type_key, value from user_claims where user_id = $1 order by claim_type_key, value`, [id])).rows.map((row) => `${row.claim_type_key}=${JSON.stringify(row.value)}`)
    await page.goto(`${origin}/manage/users/${id}`)

    // A sync gives the person another team while the page is open.
    await h.database.pool.query(`update user_claims set value = 'BER' where user_id = $1 and claim_type_key = 'team_code'`, [id])
    await page.fill('#lastName', 'Fresh')
    await page.click('form.parts .form-head button[type="submit"]')
    await page.waitForSelector('.flash')

    expect(await page.textContent('.flash')).toContain('Neo Fresh was saved.')
    expect(await claims()).toEqual(['branch_code="A\\nB"', 'partner_no="00801\\n00802"', 'partner_no="00803"', 'team_code="BER"'])

    // The same with one claim edited, and across a form that was refused and came back.
    await h.database.pool.query(`update user_claims set value = 'HAM' where user_id = $1 and claim_type_key = 'team_code'`, [id])
    await page.fill('#claim_branch_code', 'MUC')
    await page.fill('#claim_customer_no', '4711')
    await page.click('form.parts .form-head button[type="submit"]')
    await page.waitForSelector('.flash.error')
    expect(await page.inputValue('#claim_branch_code')).toBe('MUC')
    await page.fill('#claim_customer_no', '')
    await page.click('form.parts .form-head button[type="submit"]')
    await page.waitForSelector('.flash.ok')

    expect(await claims()).toEqual(['branch_code="MUC"', 'partner_no="00801\\n00802"', 'partner_no="00803"', 'team_code="HAM"'])
  })

  describe('with many claim types', () => {
    const MANY = Array.from({ length: 30 }, (_, index) => `zzq_${String(index + 1).padStart(2, '0')}`)
    let id: string

    beforeAll(async () => {
      await h.database.pool.query(`insert into claim_types (key, description) select key, 'A claim type of the test' from unnest($1::text[]) as key on conflict do nothing`, [MANY])
      // A format may be two hundred characters without a place to break. Every row shows its format, ticked or not.
      await h.database.pool.query(`update claim_types set value_pattern = '^' || repeat('a', 198) || '$' where key = 'zzq_01'`)
    })

    afterAll(async () => {
      await h?.database.pool.query(`delete from claim_types where key = any($1::text[])`, [MANY])
    })

    beforeEach(async () => {
      await h.database.pool.query(`insert into users (email, first_name, last_name) values ('new.long@example.com', 'Neo', 'Long')`)
      id = (await h.database.pool.query(`select id from users where email = 'new.long@example.com'`)).rows[0].id as string
    })

    const box = async (selector: string) => (await page.locator(selector).boundingBox())!
    const HEAD = 'form.parts .form-head'
    const SAVE = `${HEAD} button[type="submit"]`

    it('keeps the heading of the form with its buttons in sight while the form is scrolled, and no longer below the form', async () => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.goto(`${origin}/manage/users/${id}`)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      expect((await box(HEAD)).y).toBeGreaterThan(100)

      await page.locator('#claim_zzq_30').scrollIntoViewIfNeeded()
      await page.mouse.wheel(0, 200)
      await page.waitForFunction(() => window.scrollY > 500)
      const head = await box(HEAD)
      expect(head.y).toBe(0)
      expect((await box(SAVE)).y).toBeGreaterThanOrEqual(0)
      expect(await page.textContent(`${HEAD} h2`)).toBe('Edit user')
      // "Cancel" on the left, the button that saves on the right
      expect((await box(`${HEAD} a.button`)).x).toBeLessThan((await box(SAVE)).x)

      // The heading belongs to its form: it does not stay over what follows the form on the page.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      const end = await page.evaluate(() => document.querySelector('form.parts')!.getBoundingClientRect().bottom)
      const after = await box(HEAD)
      expect(after.y + after.height).toBeLessThanOrEqual(Math.max(end, 0) + 1)
    })

    it('does not cover a field the cursor goes to, nor the row a refused form opens at', async () => {
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.goto(`${origin}/manage/users/${id}`)
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await page.focus('#claim_zzq_01')
      await page.waitForFunction(() => document.activeElement?.id === 'claim_zzq_01')
      const head = await box(HEAD)
      expect((await box('#claim_zzq_01')).y).toBeGreaterThanOrEqual(head.y + head.height)

      // A value without its tick, far down the list: the form comes back with the cursor there, in sight.
      await page.fill('#claim_zzq_28', 'forgotten')
      await page.click(SAVE)
      await page.waitForSelector('.flash.error')
      expect(await focused()).toBe('claim_zzq_28')
      const field = await box('#claim_zzq_28')
      const above = await box(HEAD)
      expect(field.y).toBeGreaterThanOrEqual(above.y + above.height)
      expect(field.y + field.height).toBeLessThanOrEqual(720)
      expect(await page.textContent('tr:has(#claim_zzq_28) .field-error')).toContain('Tick "Include"')
      expect(await page.inputValue('#claim_zzq_28')).toBe('forgotten')
    })

    it('on a phone lets the heading scroll away, and puts each field below the name of its claim at the full width', async () => {
      await page.setViewportSize({ width: 390, height: 760 })
      await page.goto(`${origin}/manage/users/${id}`)
      // nothing reaches out of the page to the side, neither the long format nor what is wrong with a value
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      expect(await page.textContent('tr:has(#claim_zzq_01) small.muted:not(th small)')).toContain('a'.repeat(198))
      expect(await fits()).toBe(true)
      const hint = await box('tr:has(#claim_zzq_01) td small.muted')
      expect(hint.x + hint.width).toBeLessThanOrEqual(390)

      const name = await box('label[for="claim_zzq_01"]')
      const tick = await box('input[name="include_zzq_01"]')
      const field = await box('#claim_zzq_01')
      expect(tick.x).toBeLessThan(name.x)
      expect(Math.abs(tick.y + tick.height / 2 - (name.y + name.height / 2))).toBeLessThan(12)
      expect(field.y).toBeGreaterThanOrEqual(name.y + name.height)
      expect(field.width).toBeGreaterThan(300)

      await page.locator('#claim_zzq_30').scrollIntoViewIfNeeded()
      expect((await box(HEAD)).y).toBeLessThan(0)

      // and a value that does not fit the long format: the API names the format in what it says, which wraps as well
      await page.check('input[name="include_zzq_01"]')
      await page.fill('#claim_zzq_01', 'b')
      await page.click(SAVE)
      await page.waitForSelector('.flash.error')
      expect(await page.textContent('tr:has(#claim_zzq_01) .field-error')).not.toBe('')
      expect(await fits()).toBe(true)
    })

    it('shows a row whose box is not ticked stepped back, and as the others once it is ticked', async () => {
      await page.goto(`${origin}/manage/users/${id}`)
      const background = () => page.evaluate(() => getComputedStyle(document.querySelector('#claim_zzq_02')!).backgroundColor)
      const unticked = await background()
      await page.check('input[name="include_zzq_02"]')
      expect(await background()).not.toBe(unticked)
    })
  })
})
