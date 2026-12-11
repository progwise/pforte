import { createServer } from 'node:net'
import { hasDatabase } from '@progwise/pforte-db/testing'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type AdminHarness, createAdminHarness } from '../test/admin-harness.js'

/**
 * The form of a user in a real browser. What the server does with it is tested without one (`users.test.ts`); this
 * is about what only a browser decides: which button the Enter key presses in a form that has several, where the
 * cursor is after "Add claim", and that the buttons which only change the form do not wait for the form to be complete.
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

  it('adds a claim to the form of a new user before the form is complete, and the Enter key creates the user with it', async () => {
    await page.goto(`${origin}/manage/users/new`)
    await page.fill('#firstName', 'Neo')

    // Last name and e-mail are required and still empty: "Add claim" does not wait for them.
    await page.selectOption('select[name="claimToAdd"]', 'team_code')
    await page.click('button[name="addClaim"]')
    await page.waitForSelector('#claim_team_code')
    expect(await focused()).toBe('claim_team_code')
    expect(await page.inputValue('#firstName')).toBe('Neo')
    expect(await page.title()).toContain('New user')

    await page.keyboard.type('MUC')
    await page.fill('#lastName', 'Enter')
    await page.fill('#email', 'new.enter@example.com')
    // Before the button that saves there are others in the form ("Add claim", "Remove"). Enter is not one of them.
    await page.press('#email', 'Enter')
    await page.waitForURL(/\/manage\/users\/[0-9a-f-]{36}$/)

    expect(await page.textContent('.flash')).toContain('Neo Enter was created.')
    expect(await page.inputValue('#claim_team_code')).toBe('MUC')
    expect(await claimsOf('new.enter@example.com')).toEqual(['MUC'])
  })

  it('saves with the Enter key on the page of a user, and removes a claim only when "Remove" was pressed and the form saved', async () => {
    await h.database.pool.query(`insert into users (email, first_name, last_name) values ('new.held@example.com', 'Neo', 'Held')`)
    const id = (await h.database.pool.query(`select id from users where email = 'new.held@example.com'`)).rows[0].id as string
    await h.database.pool.query(`insert into user_claims (user_id, claim_type_key, value) values ($1, 'team_code', 'MUC')`, [id])
    await page.goto(`${origin}/manage/users/${id}`)

    await page.fill('#lastName', 'Kept')
    await page.press('#lastName', 'Enter')
    await page.waitForSelector('.flash')
    expect(await page.textContent('.flash')).toContain('Neo Kept was saved.')
    expect(await claimsOf('new.held@example.com')).toEqual(['MUC'])

    await page.click('button[name="removeClaim"][value="team_code"]')
    await page.waitForSelector('input[name="removed_team_code"]', { state: 'attached' })
    expect(await page.$('#claim_team_code')).toBeNull()
    expect(await focused()).toBe('claimToAdd')
    expect(await claimsOf('new.held@example.com')).toEqual(['MUC'])

    await page.click('form.parts .submit button[type="submit"]')
    await page.waitForSelector('.flash')
    expect(await claimsOf('new.held@example.com')).toEqual([])
  })

  it('does not show the button the Enter key presses, and the Tab key does not stop at it', async () => {
    await page.goto(`${origin}/manage/users/new`)
    const box = await page.locator('form.parts .default-submit').boundingBox()
    expect(box!.width).toBeLessThanOrEqual(1)
    expect(box!.height).toBeLessThanOrEqual(1)

    await page.focus('#firstName')
    await page.keyboard.press('Shift+Tab')
    expect(await page.evaluate(() => document.activeElement?.classList.contains('default-submit'))).toBe(false)
  })
})
