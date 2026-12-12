import { hasDatabase } from '@progwise/pforte-db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { sign, unsign } from '../interaction/signed-cookie.js'
import { type AdminHarness, createAdminHarness } from '../test/admin-harness.js'
import { Browser } from '../test/browser.js'
import { driveSignIn } from '../test/manage-session.js'

const COOKIE_KEYS = ['k'.repeat(40)]
/** Two people of the seed. Whatever one of them does must never be the other's. */
const A = { email: 'anna.schmidt@example.com' }
const B = { email: 'ben.keller@example.com' }
const PAGE = '/account/language'

describe.skipIf(!hasDatabase)('the language of a person', () => {
  let h: AdminHarness

  beforeAll(async () => {
    h = await createAdminHarness()
  })

  afterAll(async () => {
    await h?.close()
  })

  beforeEach(async () => {
    await h.settle()
    h.notifications.length = 0
    await h.database.pool.query('delete from rate_limits')
    await h.database.pool.query('delete from otp_codes')
    await h.database.pool.query(`delete from audit_events where action like 'login.%' or action in ('user.language.change', 'user.update')`)
    await h.database.pool.query(`update users set status = 'active', language = 'en', language_set_by_user_at = null where email in ($1, $2)`, [A.email, B.email])
  })

  const userOf = async (email: string) => (await h.database.pool.query(`select id, language, language_set_by_user_at from users where email = $1`, [email])).rows[0] as { id: string; language: string; language_set_by_user_at: Date | null }

  /** A browser in which this person is signed in to their account pages, a moment ago. */
  const signedIn = async (email: string) => {
    const browser = new Browser(h.app)
    const { response } = await driveSignIn(h, browser, '/account', email)
    expect(response.statusCode, response.body).toBe(200)
    return browser
  }
  /** Makes the sign-in of this browser look as if it happened so many seconds ago. */
  const age = (browser: Browser, seconds: number) => {
    const session = unsign<{ authTime: number }>(COOKIE_KEYS, browser.cookies.get('pforte_account'))!
    browser.cookies.set('pforte_account', sign(COOKIE_KEYS, { ...session, authTime: session.authTime - seconds }))
  }
  const sameOrigin = { 'sec-fetch-site': 'same-origin' }
  const choose = (browser: Browser, language: string) => browser.request('POST', PAGE, { form: { language }, headers: sameOrigin })
  const follow = async (browser: Browser, response: { headers: Record<string, unknown> }) => browser.request('GET', response.headers.location as string)
  /** The page without its stylesheet, which is part of every page and has words of its own. */
  const plain = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, '')

  describe('the overview', () => {
    it('names the language of the person and leads to the page that changes it', async () => {
      const page = await (await signedIn(A.email)).request('GET', '/account')

      expect(page.body).toContain(`<dt>Language</dt><dd>English<br><a href="${PAGE}">Change language</a></dd>`)
      expect(page.body).not.toContain('your language. If one of them is wrong')
    })
  })

  describe('the page', () => {
    it('offers the languages of the installation, each in its own words, with the one the person has chosen', async () => {
      const page = plain((await (await signedIn(A.email)).request('GET', PAGE)).body)

      expect(page).toContain('<h1>Your language</h1>')
      expect(page).toContain(`<form method="post" action="${PAGE}">`)
      expect(page).toContain('<option value="en" lang="en" selected>English</option>')
      expect(page).toContain('<option value="de" lang="de">Deutsch</option>')
      expect(page).toContain('<option value="fr" lang="fr">français</option>')
      expect(page).toContain('<option value="hu" lang="hu">magyar</option>')
      expect(page.match(/<option /g)).toHaveLength(4)
      expect(page).toContain('<a class="button secondary" href="/account">Cancel</a>')
    })

    it('keeps a language in the list that the person has and the installation has no texts for, and says what that means before it is saved', async () => {
      await h.database.pool.query(`update users set language = 'it' where email = $1`, [A.email])
      const browser = await signedIn(A.email)
      const page = plain((await browser.request('GET', PAGE)).body)

      // Marked in the list, and the page says what follows: another language now, and no correction by a sync once it is saved.
      expect(page).toContain('<option value="it" lang="it" selected>italiano (not available here)</option>')
      expect(page.match(/<option /g)).toHaveLength(5)
      expect(page.match(/not available here/g)).toHaveLength(1)
      expect(page).toContain(
        '<p class="error">Your language is italiano, and there are no texts in it here: pages and messages reach you in another language. Choose one of the others. If you save italiano, it counts as your own choice, and a later correction from the records of your organisation is no longer applied.</p>',
      )
      // The warning comes before the form that saves.
      expect(page.indexOf('<p class="error">')).toBeLessThan(page.indexOf(`<form method="post" action="${PAGE}">`))

      // Saved as it is, it is the person's, as the page said: a sync that names a language with texts is not followed.
      expect((await choose(browser, 'it')).headers.location).toBe('/account')
      expect((await userOf(A.email)).language_set_by_user_at).not.toBeNull()
      expect((await h.api('PUT', `/users/by-email/${A.email}`, { body: { firstName: 'Anna', lastName: 'Schmidt', language: 'de' } })).json()).toMatchObject({ outcome: 'unchanged', user: { language: 'it' } })

      // Somebody who chooses a language with texts gets no warning any more, and "it" is not offered again.
      await choose(browser, 'de')
      const after = plain((await browser.request('GET', PAGE)).body)
      expect(after).not.toContain('class="error"')
      expect(after).not.toContain('value="it"')
    })

    it('has no warning for a person whose language has texts', async () => {
      const page = plain((await (await signedIn(A.email)).request('GET', PAGE)).body)

      expect(page).not.toContain('class="error"')
      expect(page).not.toContain('not available here')
    })

    it('is closed to somebody who is not signed in, and asks for a new sign-in when the last one is older than five minutes', async () => {
      const stranger = await new Browser(h.app).request('GET', PAGE)
      expect(stranger.statusCode).toBe(303)
      expect(stranger.headers.location).toMatch(/^\/account\/login/)

      const browser = await signedIn(A.email)
      age(browser, 6 * 60)
      const page = await browser.request('GET', PAGE)
      expect(page.statusCode).toBe(303)
      expect(page.headers.location).toBe(`/account/login?again=1&next=${encodeURIComponent(PAGE)}`)
    })
  })

  describe('choosing', () => {
    it('stores the language for the person as their own, and the pages speak it from the next one on', async () => {
      const browser = await signedIn(A.email)
      const before = Date.now()

      const response = await choose(browser, 'de')

      expect(response.statusCode).toBe(303)
      expect(response.headers.location).toBe('/account')
      const overview = await follow(browser, response)
      expect(overview.body).toContain('Ihre Sprache wurde gespeichert.')
      expect(overview.body).toContain(`<dt>Sprache</dt><dd>Deutsch<br><a href="${PAGE}">Sprache ändern</a></dd>`)
      expect(overview.body).toContain('<html lang="de"')
      const anna = await userOf(A.email)
      expect(anna.language).toBe('de')
      expect(anna.language_set_by_user_at!.getTime()).toBeGreaterThanOrEqual(before - 1000)
      // Nobody else's.
      expect(await userOf(B.email)).toMatchObject({ language: 'en', language_set_by_user_at: null })
    })

    it('records the change as the person\'s own doing, with the language they had', async () => {
      const browser = await signedIn(A.email)
      await choose(browser, 'fr')

      const { id } = await userOf(A.email)
      const [event] = await h.audit('user.language.change', id)
      expect(event).toMatchObject({ actor_type: 'user', actor_id: id })
      expect(event.details).toMatchObject({ self: true, email: A.email, changes: { language: { from: 'en', to: 'fr' } } })
    })

    it('makes the language the person\'s own also when they choose the one they have, and writes nothing when they choose it again', async () => {
      const browser = await signedIn(A.email)

      expect((await choose(browser, 'en')).headers.location).toBe('/account')
      const first = await userOf(A.email)
      expect(first.language_set_by_user_at).not.toBeNull()
      expect(await h.audit('user.language.change', first.id)).toHaveLength(1)

      await choose(browser, 'en')
      expect((await userOf(A.email)).language_set_by_user_at).toEqual(first.language_set_by_user_at)
      expect(await h.audit('user.language.change', first.id)).toHaveLength(1)
    })

    it('sends the mails to the person in the language they chose', async () => {
      const browser = await signedIn(A.email)
      await choose(browser, 'de')
      h.notifications.length = 0

      // The next sign-in sends its code in German.
      await driveSignIn(h, new Browser(h.app), '/account', A.email)

      expect(h.notifications.find((notification) => notification.kind === 'login-code')?.user.language).toBe('de')
    })

    it('refuses a language that is not in the list, says so, and changes nothing', async () => {
      const browser = await signedIn(A.email)

      for (const language of ['xx', 'EN', 'de-AT', '', '<script>']) {
        const response = await choose(browser, language)
        expect(response.statusCode, language).toBe(422)
        expect(response.body).toContain('Choose one of the languages in the list.')
        expect(response.body).not.toContain('<script>')
      }
      expect(await userOf(A.email)).toMatchObject({ language: 'en', language_set_by_user_at: null })
    })

    it('asks for a new sign-in when the last one is older than five minutes, and changes nothing', async () => {
      const browser = await signedIn(A.email)
      age(browser, 6 * 60)

      const response = await choose(browser, 'de')

      expect(response.headers.location).toBe(`/account/login?again=1&next=${encodeURIComponent(PAGE)}`)
      expect((await userOf(A.email)).language).toBe('en')
    })

    it('refuses a form that another site sends', async () => {
      const browser = await signedIn(A.email)

      const response = await browser.request('POST', PAGE, { form: { language: 'de' }, headers: { 'sec-fetch-site': 'cross-site' } })

      expect(response.statusCode).toBe(403)
      expect((await userOf(A.email)).language).toBe('en')
    })
  })

  describe('a sync and the administration', () => {
    const upsert = (body: Record<string, unknown>, query = '') => h.api('PUT', `/users/by-email/${A.email}${query}`, { body: { firstName: 'Anna', lastName: 'Schmidt', ...body } })

    it('a sync sets the language of a person who has not chosen one', async () => {
      const response = await upsert({ language: 'fr' })

      expect(response.json()).toMatchObject({ outcome: 'updated', user: { language: 'fr', languageSetByUserAt: null } })
    })

    it('a sync leaves the language alone that a person chose, says "unchanged", and still applies the rest', async () => {
      await choose(await signedIn(A.email), 'de')

      const same = await upsert({ language: 'en' })
      expect(same.json()).toMatchObject({ outcome: 'unchanged', user: { language: 'de' } })
      expect(typeof same.json().user.languageSetByUserAt).toBe('string')

      const dry = await upsert({ language: 'en' }, '?dryRun=true')
      expect(dry.json()).toMatchObject({ dryRun: true, outcome: 'unchanged', changes: { profile: {} } })

      const renamed = await upsert({ language: 'en', lastName: 'Schmidt-Meier' })
      expect(renamed.json()).toMatchObject({ outcome: 'updated', user: { language: 'de', lastName: 'Schmidt-Meier' } })
      await upsert({ lastName: 'Schmidt' })
    })

    it('an administrator can still correct the language, and it stays the person\'s', async () => {
      await choose(await signedIn(A.email), 'de')
      const { id } = await userOf(A.email)

      const patched = await h.api('PATCH', `/users/${id}`, { body: { language: 'hu' } })

      expect(patched.json()).toMatchObject({ language: 'hu' })
      expect(typeof patched.json().languageSetByUserAt).toBe('string')
      expect((await upsert({ language: 'en' })).json()).toMatchObject({ outcome: 'unchanged', user: { language: 'hu' } })
    })
  })
})
