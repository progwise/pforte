import { hasDatabase } from '@progwise/pforte-db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type AdminHarness, createAdminHarness } from '../test/admin-harness.js'
import { Browser } from '../test/browser.js'
import { signedInToManage } from '../test/manage-session.js'

describe.skipIf(!hasDatabase)('the administration: users', () => {
  let h: AdminHarness
  let browser: Browser
  let adminId: string
  /** The lines of the request log, for the test that reads them. */
  const log: string[] = []

  beforeAll(async () => {
    h = await createAdminHarness({ logStream: { write: (line) => void log.push(line) } })
    await h.database.pool.query(`insert into claim_types (key, description, value_pattern, multi_valued) values ('team_code', 'The team', '^[A-Z]{3}$', false) on conflict do nothing`)
    h.notifier.smsAvailable = false
  })

  afterAll(async () => {
    await h?.close()
  })

  beforeEach(async () => {
    h.notifications.length = 0
    await h.database.pool.query('delete from rate_limits')
    await h.database.pool.query('delete from otp_codes')
    await h.database.pool.query(`delete from users where email like 'zz%@example.com' or email like 'new.%@example.com'`)
    await h.database.pool.query(
      `update users set first_name = 'Ada', last_name = 'Admin', is_admin = true, status = 'active', language = 'en', last_login_at = null where email = 'admin@example.com'`,
    )
    await h.database.pool.query(`update users set status = 'active', is_admin = false, language = 'en', phone = '+4915100000002', phone_verified_at = null, first_name = 'Ben', last_name = 'Keller', email = 'ben.keller@example.com' where email = 'ben.keller@example.com' or first_name = 'Benedikt'`)
    await h.database.pool.query(`update users set status = 'active', is_admin = false, language = 'en', phone = '+4915100000001', phone_verified_at = null, email_verified_at = null where email = 'anna.schmidt@example.com'`)
    await h.database.pool.query(`delete from user_claims where claim_type_key = 'team_code'`)
    browser = await signedInToManage(h, Browser)
    adminId = (await h.database.pool.query(`select id from users where email = 'admin@example.com'`)).rows[0].id
  })

  const get = (url: string, headers: Record<string, string> = {}) => browser.request('GET', url, { headers })
  const post = (url: string, form: Record<string, string>, headers: Record<string, string> = {}) => browser.request('POST', url, { form, headers })
  const userId = async (email: string) => (await h.database.pool.query(`select id from users where email = $1`, [email])).rows[0].id as string
  /** Follows the redirect after an action and returns the page with its message. */
  const follow = async (response: { statusCode: number; headers: Record<string, unknown> }) => {
    expect(response.statusCode).toBe(303)
    return get(response.headers.location as string)
  }
  const plain = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, '')

  it('is closed to somebody who is not signed in', async () => {
    const response = await new Browser(h.app).request('GET', '/manage/users')
    expect(response.statusCode).toBe(303)
    expect(response.headers.location).toBe('/manage/login?next=%2Fmanage%2Fusers')
  })

  describe('one person', () => {
    it('shows the facts, the profile in a form, and the claims', async () => {
      const anna = await userId('anna.schmidt@example.com')
      await h.database.pool.query(`insert into user_claims (user_id, claim_type_key, value) values ($1, 'team_code', 'MUC')`, [anna])
      await h.database.pool.query(`update users set phone = '+4915112345678', phone_verified_at = now(), email_verified_at = now() where id = $1`, [anna])
      const page = await get(`/manage/users/${anna}`)

      expect(page.statusCode).toBe(200)
      expect(page.body).toContain('<h1>Anna Schmidt</h1>')
      expect(page.body).toContain('<span class="badge active">Active</span>')
      expect(page.body).toContain(`action="/manage/users/${anna}"`)
      expect(page.body).toContain('name="firstName" type="text" value="Anna"')
      expect(page.body).toContain('value="+4915112345678"')
      expect(page.body).toMatch(/<option value="en" selected>en<\/option>/)
      // profile and claims are one form, with "Cancel" and its one button beside its heading, and none at its end
      expect(page.body).not.toContain(`action="/manage/users/${anna}/claims"`)
      expect(page.body.match(/<form class="parts"/g)).toHaveLength(1)
      expect(page.body).toMatch(
        new RegExp(`<form class="parts" method="post" action="/manage/users/${anna}">\\s*<div class="form-head"><h2>Edit user</h2><div class="buttons"><a class="button secondary" href="/manage/users#user-${anna}">Cancel</a> <button type="submit">Save changes</button></div></div>`),
      )
      expect(page.body.match(/>Save changes<\/button>/g)).toHaveLength(1)
      expect(page.body.split('<form class="parts"')[1]!.split('</form>')[0]!.match(/<button/g)).toHaveLength(1)
      expect(page.body).not.toContain('Save claims')
      expect(page.body).toContain('name="include_team_code" aria-label="Include team_code" checked>')
      expect(page.body).toContain('name="claim_team_code" type="text" value="MUC"')
      expect(page.body).toContain('Format: ^[A-Z]{3}$')
      // the form carries what the field showed, to tell afterwards what was edited
      expect(page.body).toContain('<input type="hidden" name="was_team_code" value="MUC">')
      expect(page.body).toContain('href="/manage/users"')
      // Nobody chose that number but the back office.
      expect(page.body).not.toContain('Phone chosen by the person')
    })

    it('says since when a person is locked and who locked them: an administrator by name, an application by its id', async () => {
      const ben = await userId('ben.keller@example.com')
      const facts = async () => plain((await get(`/manage/users/${ben}`)).body)
      expect(await facts()).not.toContain('Locked since')

      await follow(await post(`/manage/users/${ben}/lock`, {}))
      expect(await facts()).toMatch(/<dt>Locked since<\/dt><dd>[^<]+\d{4}[^<]+<br><span class="muted">By Ada Admin, in the administration\.<\/span><\/dd>/)

      // Another administrator than the one who looks, and one who was deleted since: what is left of them is their id.
      await h.database.pool.query(`update users set locked_by_id = $2 where id = $1`, [ben, await userId('anna.schmidt@example.com')])
      expect(await facts()).toContain('By Anna Schmidt, in the administration.')
      await h.database.pool.query(`update users set locked_by_id = '019aaaaa-0000-7000-8000-000000000009' where id = $1`, [ben])
      expect(await facts()).toContain('By 019aaaaa-0000-7000-8000-000000000009, in the administration.')

      // A sync locks through the admin API, as the application it is.
      expect((await h.api('POST', `/users/${ben}/unlock`)).statusCode).toBe(200)
      expect(await facts()).not.toContain('Locked since')
      expect((await h.api('POST', `/users/${ben}/lock`, { token: h.directoryToken })).statusCode).toBe(200)
      expect(await facts()).toContain('<span class="muted">By the application demo-import, through the admin API.</span>')

      // A lock from before pforte noted who set it.
      await h.database.pool.query(`update users set locked_by_type = null, locked_by_id = null where id = $1`, [ben])
      expect(await facts()).toContain('<span class="muted">Who locked was not noted.</span>')
      expect((await h.api('POST', `/users/${ben}/unlock`)).statusCode).toBe(200)
    })

    it('shows the id of an application that locked as text and never as markup', async () => {
      const ben = await userId('ben.keller@example.com')
      await h.database.pool.query(`update users set status = 'locked', locked_at = now(), locked_by_type = 'client', locked_by_id = '<img src=x>' where id = $1`, [ben])

      const page = await get(`/manage/users/${ben}`)

      expect(page.body).toContain('By the application &lt;img src=x&gt;, through the admin API.')
      expect(page.body).not.toContain('<img src=x>')
      await h.database.pool.query(`update users set status = 'active', locked_at = null, locked_by_type = null, locked_by_id = null where id = $1`, [ben])
    })

    it('says when the person chose their number themselves, and that a sync leaves it alone', async () => {
      const anna = await userId('anna.schmidt@example.com')
      await h.database.pool.query(`update users set phone_verified_at = now(), phone_set_by_user_at = '2026-11-20T09:30:00Z' where id = $1`, [anna])
      try {
        const page = await get(`/manage/users/${anna}`)

        expect(page.body).toMatch(/<dt>Phone chosen by the person<\/dt><dd>[^<]*20[^<]*2026[^<]*<br><span class="muted">On their account pages\. A sync or an import leaves this number alone; you can still change it here\.<\/span><\/dd>/)
      } finally {
        await h.database.pool.query(`update users set phone_set_by_user_at = null where id = $1`, [anna])
      }
    })

    it('says when the person chose their language themselves, and that a sync leaves it alone', async () => {
      const anna = await userId('anna.schmidt@example.com')
      expect((await get(`/manage/users/${anna}`)).body).not.toContain('Language chosen by the person')
      await h.database.pool.query(`update users set language_set_by_user_at = '2026-11-20T09:30:00Z' where id = $1`, [anna])
      try {
        const page = await get(`/manage/users/${anna}`)

        expect(page.body).toMatch(/<dt>Language chosen by the person<\/dt><dd>[^<]*20[^<]*2026[^<]*<br><span class="muted">On their account pages\. A sync or an import leaves this language alone; you can still change it here\.<\/span><\/dd>/)
      } finally {
        await h.database.pool.query(`update users set language_set_by_user_at = null where id = $1`, [anna])
      }
    })

    it('says that something went wrong when the claims or the claim types cannot be read, and shows no person without claims', async () => {
      const anna = await userId('anna.schmidt@example.com')
      await h.database.pool.query(`insert into user_claims (user_id, claim_type_key, value) values ($1, 'team_code', 'MUC')`, [anna])

      for (const table of ['claim_types', 'user_claims']) {
        await h.database.pool.query(`alter table ${table} rename to ${table}_away`)
        try {
          for (const address of [`/manage/users/${anna}`, ...(table === 'claim_types' ? ['/manage/users/new'] : [])]) {
            const page = await get(address)

            expect(page.statusCode, `${address} without ${table}`).toBe(500)
            expect(page.body).toContain('<h1>Something went wrong</h1>')
            expect(page.body).not.toContain('<form class="parts"')
            expect(page.body).not.toContain('name="claim_')
          }
        } finally {
          await h.database.pool.query(`alter table ${table}_away rename to ${table}`)
        }
      }
      expect((await get(`/manage/users/${anna}`)).body).toContain('name="claim_team_code" type="text" value="MUC"')
    })

    it('answers not found for somebody who does not exist, or an address that is not an id', async () => {
      for (const id of ['018f0000-0000-7000-8000-000000000000', 'not-an-id', '12345']) {
        const page = await get(`/manage/users/${id}`)
        expect(page.statusCode, id).toBe(404)
        expect(page.body).toContain('Not found')
        expect(page.body).toContain('href="/manage/users"')
      }
    })
  })

  describe('changing the profile', () => {
    it('saves, goes back to the person with a message, and records the administrator by name', async () => {
      const ben = await userId('ben.keller@example.com')
      const response = await post(`/manage/users/${ben}`, { firstName: 'Benedikt', lastName: 'Keller', email: 'ben.keller@example.com', phone: '+4915198765432', language: 'de' })
      expect(response.headers.location).toBe(`/manage/users/${ben}`)

      const page = await follow(response)
      expect(page.body).toContain('Benedikt Keller was saved.')
      expect(page.body).toContain('role="status"')
      expect(page.body).toContain('value="+4915198765432"')
      expect(page.body).toMatch(/<option value="de" selected>de<\/option>/)

      const [event] = await h.audit('user.update', ben)
      expect(event).toMatchObject({ actor_type: 'user', actor_id: adminId })
      // the message is shown once
      expect((await get(`/manage/users/${ben}`)).body).not.toContain('was saved.')
    })

    it('says so when nothing changed', async () => {
      const ben = await userId('ben.keller@example.com')
      const phone = (await h.database.pool.query(`select phone from users where id = $1`, [ben])).rows[0].phone ?? ''
      const page = await follow(await post(`/manage/users/${ben}`, { firstName: 'Ben', lastName: 'Keller', email: 'ben.keller@example.com', phone, language: 'en' }))
      expect(page.body).toContain('Nothing was changed.')
    })

    it('clears the phone when the field is emptied', async () => {
      const ben = await userId('ben.keller@example.com')
      await h.database.pool.query(`update users set phone = '+4915112345678' where id = $1`, [ben])
      await post(`/manage/users/${ben}`, { firstName: 'Ben', lastName: 'Keller', email: 'ben.keller@example.com', phone: '', language: 'en' })
      expect((await h.database.pool.query(`select phone from users where id = $1`, [ben])).rows[0].phone).toBeNull()
    })

    it('makes somebody an administrator, and takes it away again', async () => {
      const ben = await userId('ben.keller@example.com')
      const base = { firstName: 'Ben', lastName: 'Keller', email: 'ben.keller@example.com', phone: '', language: 'en' }
      await post(`/manage/users/${ben}`, { ...base, isAdmin: 'on' })
      expect((await h.database.pool.query(`select is_admin from users where id = $1`, [ben])).rows[0].is_admin).toBe(true)
      await post(`/manage/users/${ben}`, base)
      expect((await h.database.pool.query(`select is_admin from users where id = $1`, [ben])).rows[0].is_admin).toBe(false)
    })

    it('comes back with what was typed and what is wrong with it, when the entries are not valid', async () => {
      const ben = await userId('ben.keller@example.com')
      const response = await post(`/manage/users/${ben}`, { firstName: 'Ben', lastName: 'Keller', email: 'not-an-address', phone: '0151 123', language: 'en' })

      expect(response.statusCode).toBe(422)
      expect(response.body).toContain('Please check the entries marked below.')
      expect(response.body).toContain('role="alert"')
      expect(response.body).toContain('value="not-an-address"')
      expect(response.body).toContain('value="0151 123"')
      expect(response.body).toMatch(/class="field-error">[^<]*E\.164/)
      expect(response.body).toContain('aria-invalid="true"')
      // nothing was written
      expect((await h.database.pool.query(`select email from users where id = $1`, [ben])).rows[0].email).toBe('ben.keller@example.com')
    })

    it('says why when an e-mail address is taken', async () => {
      const ben = await userId('ben.keller@example.com')
      const response = await post(`/manage/users/${ben}`, { firstName: 'Ben', lastName: 'Keller', email: 'anna.schmidt@example.com', phone: '', language: 'en' })
      expect(response.statusCode).toBe(409)
      expect(response.body).toContain('The change was not made:')
      expect(response.body).toContain('value="anna.schmidt@example.com"')
    })

    it('does not let an administrator take the right from themselves, and says so', async () => {
      const response = await post(`/manage/users/${adminId}`, { firstName: 'Ada', lastName: 'Admin', email: 'admin@example.com', phone: '', language: 'en' })
      expect(response.statusCode).toBe(409)
      expect(response.body).toContain('yourself')
      expect((await h.database.pool.query(`select is_admin from users where id = $1`, [adminId])).rows[0].is_admin).toBe(true)
    })
  })

  describe('claims', () => {
    const benForm = { firstName: 'Ben', lastName: 'Keller', email: 'ben.keller@example.com', phone: '+4915100000002', language: 'en' }
    const annaForm = { firstName: 'Anna', lastName: 'Schmidt', email: 'anna.schmidt@example.com', phone: '+4915100000001', language: 'en' }
    const valuesOf = async (id: string, type = 'team_code') =>
      (await h.database.pool.query(`select value from user_claims where user_id = $1 and claim_type_key = $2 order by value`, [id, type])).rows.map((row) => row.value)
    const hold = (id: string, value: string, type = 'team_code') => h.database.pool.query(`insert into user_claims (user_id, claim_type_key, value) values ($1, $2, $3)`, [id, type, value])

    /** The box "Include" of a claim type, ticked. */
    const ticked = (...types: string[]) => Object.fromEntries(types.map((type) => [`include_${type}`, 'on']))

    it('opens with a row for every claim type, by name, and ticks and fills the rows of the claims the person has', async () => {
      const ben = await userId('ben.keller@example.com')
      await h.database.pool.query(`delete from user_claims where user_id = $1`, [ben])
      const page = await get(`/manage/users/${ben}`)

      expect(page.body).toContain('<thead><tr><th scope="col">Include</th><th scope="col">Claim name</th><th scope="col">Value</th></tr></thead>')
      const rows = [...page.body.matchAll(/name="include_([a-z0-9_]+)"/g)].map((match) => match[1]!)
      const types = (await h.database.pool.query(`select key from claim_types`)).rows.map((row) => row.key as string)
      expect(rows.length).toBeGreaterThan(2)
      expect(rows).toEqual(types.sort())
      // nobody is ticked, every field is there and empty, and nothing is remembered
      expect(page.body).toContain('<td><label class="include"><input type="checkbox" name="include_team_code" aria-label="Include team_code"></label></td>')
      expect(page.body).toContain('<th scope="row"><label for="claim_team_code">team_code</label><small class="muted">The team</small></th>')
      expect(page.body).toContain('name="claim_team_code" type="text" value="">')
      expect(page.body).not.toMatch(/name="include_[a-z0-9_]+"[^>]* checked/)
      expect(page.body).not.toContain('name="was_')

      await hold(ben, 'MUC')
      const held = await get(`/manage/users/${ben}`)
      expect(held.body).toContain('name="include_team_code" aria-label="Include team_code" checked>')
      expect(held.body).toContain('name="claim_team_code" type="text" value="MUC"')
      expect(held.body).toContain('<input type="hidden" name="was_team_code" value="MUC">')
      expect(held.body.match(/name="include_[a-z0-9_]+"[^>]* checked/g)).toHaveLength(1)
    })

    it('saves a claim with the button that saves the profile, also when the profile did not change', async () => {
      const ben = await userId('ben.keller@example.com')
      const page = await follow(await post(`/manage/users/${ben}`, { ...benForm, ...ticked('team_code'), claim_team_code: ' MUC ' }))

      expect(page.body).toContain('Ben Keller was saved.')
      expect(page.body).not.toContain('Nothing was changed.')
      expect(page.body).toContain('name="claim_team_code" type="text" value="MUC"')
      expect(await valuesOf(ben)).toEqual(['MUC'])
      expect((await h.audit('user.claims.set', ben)).at(-1)).toMatchObject({ actor_type: 'user', actor_id: adminId })
    })

    it('saves the profile and the claims together', async () => {
      const ben = await userId('ben.keller@example.com')
      const page = await follow(await post(`/manage/users/${ben}`, { ...benForm, firstName: 'Benedikt', ...ticked('team_code'), claim_team_code: 'BER' }))

      expect(page.body).toContain('Benedikt Keller was saved.')
      expect((await h.database.pool.query(`select first_name from users where id = $1`, [ben])).rows[0].first_name).toBe('Benedikt')
      expect(await valuesOf(ben)).toEqual(['BER'])
    })

    it('says so when neither the profile nor the claims changed', async () => {
      const ben = await userId('ben.keller@example.com')
      await hold(ben, 'MUC')
      const events = await h.count('audit_events')
      expect((await follow(await post(`/manage/users/${ben}`, { ...benForm, ...ticked('team_code'), claim_team_code: 'MUC', was_team_code: 'MUC' }))).body).toContain('Nothing was changed.')
      // typed in again by hand, with nothing to compare it to: the same answer
      expect((await follow(await post(`/manage/users/${ben}`, { ...benForm, ...ticked('team_code'), claim_team_code: 'MUC' }))).body).toContain('Nothing was changed.')
      expect(await h.count('audit_events')).toBe(events)
    })

    it('leaves a claim alone that was changed elsewhere while the page was open, when only the profile is saved', async () => {
      const ben = await userId('ben.keller@example.com')
      await hold(ben, 'MUC')
      const opened = await get(`/manage/users/${ben}`)
      expect(opened.body).toContain('name="claim_team_code" type="text" value="MUC"')

      // a sync gives the person another team while the administrator corrects the name
      await h.database.pool.query(`update user_claims set value = 'BER' where user_id = $1 and claim_type_key = 'team_code'`, [ben])
      const page = await follow(await post(`/manage/users/${ben}`, { ...benForm, firstName: 'Benedikt', ...ticked('team_code'), claim_team_code: 'MUC', was_team_code: 'MUC' }))

      expect(page.body).toContain('Benedikt Keller was saved.')
      expect(await valuesOf(ben)).toEqual(['BER'])
      expect(page.body).toContain('name="claim_team_code" type="text" value="BER"')
      // and across a form that was refused and came back: it still says what the field showed when the page was opened
      const refused = await post(`/manage/users/${ben}`, { ...benForm, ...ticked('team_code', 'branch_code'), claim_team_code: 'MUC', was_team_code: 'MUC', claim_branch_code: '' })
      expect(refused.statusCode).toBe(422)
      expect(refused.body).toContain('<input type="hidden" name="was_team_code" value="MUC">')
      expect(refused.body).not.toContain('name="was_branch_code"')
    })

    it('saves a claim that was edited, also when it was changed elsewhere in the meantime', async () => {
      const ben = await userId('ben.keller@example.com')
      await hold(ben, 'BER')
      await post(`/manage/users/${ben}`, { ...benForm, ...ticked('team_code'), claim_team_code: 'HAM', was_team_code: 'MUC' })
      expect(await valuesOf(ben)).toEqual(['HAM'])
    })

    it('leaves a value alone that the form cannot show as it is, when only the profile is saved', async () => {
      const ben = await userId('ben.keller@example.com')
      await h.database.pool.query(`delete from user_claims where user_id = $1`, [ben])
      try {
        // The API takes a value with a line break in it. A field of one line drops the break, a field of several shows two values.
        await hold(ben, 'A\nB', 'branch_code')
        await hold(ben, '00801\n00802', 'partner_no')
        const opened = await get(`/manage/users/${ben}`)
        expect(opened.body).toContain('name="claim_branch_code" type="text" value="AB"')
        expect(opened.body).toContain('<input type="hidden" name="was_branch_code" value="AB">')
        expect(opened.body).toContain('<input type="hidden" name="was_partner_no" value="00801\n00802">')

        // as a browser sends the untouched form back
        await post(`/manage/users/${ben}`, { ...benForm, lastName: 'Kellermann', ...ticked('branch_code', 'partner_no'), claim_branch_code: 'AB', was_branch_code: 'AB', claim_partner_no: '00801\r\n00802', was_partner_no: '00801\r\n00802' })

        expect((await h.database.pool.query(`select last_name from users where id = $1`, [ben])).rows[0].last_name).toBe('Kellermann')
        expect(await valuesOf(ben, 'branch_code')).toEqual(['A\nB'])
        expect(await valuesOf(ben, 'partner_no')).toEqual(['00801\n00802'])
      } finally {
        await h.database.pool.query(`delete from user_claims where user_id = $1`, [ben])
        await h.database.pool.query(`update users set last_name = 'Keller' where id = $1`, [ben])
      }
    })

    it('takes one value per line where a claim can have several', async () => {
      const ben = await userId('ben.keller@example.com')
      await h.database.pool.query(`delete from user_claims where user_id = $1`, [ben])
      try {
        await post(`/manage/users/${ben}`, { ...benForm, ...ticked('partner_no'), claim_partner_no: ' 00801 \r\n\r\n00802\n00801' })
        expect(await valuesOf(ben, 'partner_no')).toEqual(['00801', '00802'])

        const page = await get(`/manage/users/${ben}`)
        expect(page.body).toMatch(/<textarea id="claim_partner_no" name="claim_partner_no" rows="3">00801\n00802<\/textarea>/)
        expect(page.body).toContain('One value per line')
      } finally {
        await h.database.pool.query(`delete from user_claims where user_id = $1`, [ben])
      }
    })

    it('refuses a ticked box without a value at its row, with the cursor in it, keeps what was typed, and saves nothing', async () => {
      const ben = await userId('ben.keller@example.com')
      await hold(ben, 'MUC')
      const events = await h.count('audit_events')
      // emptied, for a claim the person has, and never filled, for one they do not have
      const response = await post(`/manage/users/${ben}`, { ...benForm, firstName: 'Benedikt', ...ticked('team_code', 'branch_code'), claim_team_code: '  ', was_team_code: 'MUC', claim_branch_code: '' })

      expect(response.statusCode).toBe(422)
      expect(response.body).toContain('<p class="flash error" role="alert">Please check the entries marked below.</p>')
      const missing = '<small class="field-error">Enter a value, or untick &quot;Include&quot;.</small>'
      expect(response.body).toContain(`name="claim_branch_code" type="text" value="" aria-invalid="true" autofocus>\n${missing}`)
      expect(response.body).toMatch(/name="claim_team_code" type="text" value=" {2}" aria-invalid="true">\s*<small class="muted">[^<]*<\/small><small class="field-error">Enter a value/)
      expect(response.body.match(/ autofocus/g)).toHaveLength(1)
      expect(response.body).toContain('name="include_team_code" aria-label="Include team_code" checked>')
      expect(response.body).toContain('name="firstName" type="text" value="Benedikt"')
      expect((await h.database.pool.query(`select first_name from users where id = $1`, [ben])).rows[0].first_name).toBe('Ben')
      expect(await valuesOf(ben)).toEqual(['MUC'])
      expect(await h.count('audit_events')).toBe(events)
    })

    it('refuses a value beside a box that is not ticked, and neither saves nor drops it', async () => {
      const ben = await userId('ben.keller@example.com')
      const events = await h.count('audit_events')
      const response = await post(`/manage/users/${ben}`, { ...benForm, lastName: 'Kellermann', claim_team_code: 'MUC' })

      expect(response.statusCode).toBe(422)
      expect(response.body).toContain('Please check the entries marked below.')
      expect(response.body).toMatch(/name="claim_team_code" type="text" value="MUC" aria-invalid="true" autofocus>\s*<small class="muted">[^<]*<\/small><small class="field-error">Tick &quot;Include&quot; to save this value, or clear the field\.<\/small>/)
      expect(response.body).toContain('<input type="checkbox" name="include_team_code" aria-label="Include team_code">')
      expect(response.body).toContain('value="Kellermann"')
      expect((await h.database.pool.query(`select last_name from users where id = $1`, [ben])).rows[0].last_name).toBe('Keller')
      expect(await valuesOf(ben)).toEqual([])
      expect(await h.count('audit_events')).toBe(events)

      // ticked, it is saved
      await post(`/manage/users/${ben}`, { ...benForm, ...ticked('team_code'), claim_team_code: 'MUC' })
      expect(await valuesOf(ben)).toEqual(['MUC'])
    })

    it('removes a claim whose box was unticked, when the form is saved and not before', async () => {
      const ben = await userId('ben.keller@example.com')
      await hold(ben, 'MUC')

      // refused for another reason: the box is still not ticked, and the claim is still there
      const refused = await post(`/manage/users/${ben}`, { ...benForm, firstName: '', claim_team_code: 'MUC', was_team_code: 'MUC' })
      expect(refused.statusCode).toBe(422)
      expect(refused.body).toContain('<input type="checkbox" name="include_team_code" aria-label="Include team_code">')
      expect(refused.body).toContain('<input type="hidden" name="was_team_code" value="MUC">')
      expect(await valuesOf(ben)).toEqual(['MUC'])

      const page = await follow(await post(`/manage/users/${ben}`, { ...benForm, claim_team_code: 'MUC', was_team_code: 'MUC' }))
      expect(page.body).toContain('Ben Keller was saved.')
      expect(page.body).toContain('<input type="checkbox" name="include_team_code" aria-label="Include team_code">')
      expect(page.body).toContain('name="claim_team_code" type="text" value="">')
      expect(await valuesOf(ben)).toEqual([])
      expect((await h.audit('user.claims.set', ben)).at(-1).details.changes).toEqual({ team_code: { from: ['MUC'], to: [] } })
    })

    it('removes a claim whose box was unticked whatever its field holds: the box decides', async () => {
      const ben = await userId('ben.keller@example.com')
      await hold(ben, 'MUC')
      await post(`/manage/users/${ben}`, { ...benForm, claim_team_code: 'BER', was_team_code: 'MUC' })
      expect(await valuesOf(ben)).toEqual([])
    })

    it('does not take a claim away with a row that was never ticked', async () => {
      const ben = await userId('ben.keller@example.com')
      // the person got the claim elsewhere after the page was opened without it
      await hold(ben, 'MUC')
      await post(`/manage/users/${ben}`, { ...benForm, lastName: 'Kellermann', claim_team_code: '' })
      expect((await h.database.pool.query(`select last_name from users where id = $1`, [ben])).rows[0].last_name).toBe('Kellermann')
      expect(await valuesOf(ben)).toEqual(['MUC'])
    })

    it('lets a form be saved that still has a claim of a type that was deleted while it was open', async () => {
      const ben = await userId('ben.keller@example.com')
      // unticked: there is nothing left to remove, and asking the API to would only get the whole form refused
      const unticked = await follow(await post(`/manage/users/${ben}`, { ...benForm, lastName: 'Kellermann', claim_zz_gone: 'X', was_zz_gone: 'X' }))
      expect(unticked.body).toContain('Ben Kellermann was saved.')
      expect(unticked.body).not.toContain('zz_gone')
      // left as it was: not mentioned to the API either
      const left = await follow(await post(`/manage/users/${ben}`, { ...benForm, ...ticked('zz_gone'), claim_zz_gone: 'X', was_zz_gone: 'X' }))
      expect(left.body).toContain('Ben Keller was saved.')

      // edited: the API says that the type does not exist, and the row is there to say it at
      const edited = await post(`/manage/users/${ben}`, { ...benForm, ...ticked('zz_gone'), claim_zz_gone: 'Y\nZ', was_zz_gone: 'X' })
      expect(edited.statusCode).toBe(422)
      expect(edited.body).toMatch(/<textarea id="claim_zz_gone" name="claim_zz_gone" rows="3" aria-invalid="true" autofocus>Y\nZ<\/textarea>\s*<small class="field-error">/)
      // a row of a type that is gone with nothing in it is not shown again
      const empty = await post(`/manage/users/${ben}`, { ...benForm, firstName: '', claim_zz_gone: '' })
      expect(empty.statusCode).toBe(422)
      expect(empty.body).not.toContain('zz_gone')
    })

    it('keeps the lines of a field as lines when its claim type takes one value by now, and never joins them into one value', async () => {
      const ben = await userId('ben.keller@example.com')
      await h.database.pool.query(`insert into claim_types (key, description, multi_valued) values ('zz_colour', 'Colours', true) on conflict (key) do update set multi_valued = true`)
      try {
        // the page is opened while the type takes several values: its field has room for lines
        expect((await get(`/manage/users/${ben}`)).body).toContain('<textarea id="claim_zz_colour" name="claim_zz_colour" rows="2"></textarea>')
        // another administrator makes it a type of one value, which nobody holding several values allows
        await h.database.pool.query(`update claim_types set multi_valued = false where key = 'zz_colour'`)

        // two lines, and the tick forgotten: the form comes back with the two lines
        const unticked = await post(`/manage/users/${ben}`, { ...benForm, claim_zz_colour: 'red\r\nblue' })
        expect(unticked.statusCode).toBe(422)
        expect(unticked.body).toContain('<textarea id="claim_zz_colour" name="claim_zz_colour" rows="3" aria-invalid="true" autofocus>red\r\nblue</textarea>')
        expect(unticked.body).toContain('Tick &quot;Include&quot; to save this value')
        expect(unticked.body).not.toContain('redblue')

        // ticked as the form asked: the API takes one value for this claim, and nothing is saved, least of all "redblue"
        const included = await post(`/manage/users/${ben}`, { ...benForm, ...ticked('zz_colour'), claim_zz_colour: 'red\r\nblue' })
        expect(included.statusCode).toBe(422)
        expect(included.body).toMatch(/<textarea id="claim_zz_colour" name="claim_zz_colour" rows="3" aria-invalid="true" autofocus>red\r\nblue<\/textarea>\s*<small class="field-error">[^<]+<\/small>/)
        expect(included.body).not.toContain('redblue')
        expect(await valuesOf(ben, 'zz_colour')).toEqual([])

        // one of the two chosen: saved, and shown in a field of one line from then on
        const page = await follow(await post(`/manage/users/${ben}`, { ...benForm, ...ticked('zz_colour'), claim_zz_colour: 'blue\r\n' }))
        expect(await valuesOf(ben, 'zz_colour')).toEqual(['blue'])
        expect(page.body).toContain('name="claim_zz_colour" type="text" value="blue">')

        // the same for somebody new
        const created = await post('/manage/users', { firstName: 'Neo', lastName: 'Lines', email: 'new.lines@example.com', language: 'en', claim_zz_colour: 'red\r\nblue' })
        expect(created.statusCode).toBe(422)
        expect(created.body).toContain('rows="3" aria-invalid="true" autofocus>red\r\nblue</textarea>')
        expect(created.body).not.toContain('redblue')
      } finally {
        await h.database.pool.query(`delete from user_claims where claim_type_key = 'zz_colour'`)
        await h.database.pool.query(`delete from claim_types where key = 'zz_colour'`)
      }
    })

    it('leaves a claim alone that the form does not mention', async () => {
      const anna = await userId('anna.schmidt@example.com')
      await hold(anna, 'MUC')
      const others = async () => (await h.database.pool.query(`select count(*) from user_claims where user_id = $1 and claim_type_key <> 'team_code'`, [anna])).rows[0].count
      const before = await others()

      await post(`/manage/users/${anna}`, { ...annaForm, lastName: 'Schmidt-Meier' })
      expect(await valuesOf(anna)).toEqual(['MUC'])
      await post(`/manage/users/${anna}`, { ...annaForm, ...ticked('team_code'), claim_team_code: 'BER', was_team_code: 'MUC' })
      expect(await valuesOf(anna)).toEqual(['BER'])
      expect(await others()).toBe(before)
    })

    it('says beside the field what is wrong with a value, keeps everything that was typed, and changes nothing, the profile neither', async () => {
      const ben = await userId('ben.keller@example.com')
      await hold(ben, 'MUC')
      const events = await h.count('audit_events')
      const response = await post(`/manage/users/${ben}`, { ...benForm, firstName: 'Benedikt', ...ticked('team_code'), claim_team_code: 'munich', was_team_code: 'MUC' })

      expect(response.statusCode).toBe(422)
      expect(response.body).toContain('Please check the entries marked below.')
      expect(response.body).toMatch(/name="claim_team_code" type="text" value="munich" aria-invalid="true" autofocus>\s*<small class="muted">[^<]*<\/small><small class="field-error">[^<]*munich[^<]*team_code[^<]*<\/small>/)
      expect(response.body).toContain('name="firstName" type="text" value="Benedikt"')
      expect((await h.database.pool.query(`select first_name from users where id = $1`, [ben])).rows[0].first_name).toBe('Ben')
      expect(response.body).toContain('<input type="hidden" name="was_team_code" value="MUC">')
      expect(await valuesOf(ben)).toEqual(['MUC'])
      expect(await h.count('audit_events')).toBe(events)
    })

    it('keeps the claims that were typed when the e-mail address is taken', async () => {
      const ben = await userId('ben.keller@example.com')
      const response = await post(`/manage/users/${ben}`, { ...benForm, email: 'anna.schmidt@example.com', ...ticked('team_code'), claim_team_code: 'MUC' })

      expect(response.statusCode).toBe(409)
      expect(response.body).toContain('The change was not made:')
      expect(response.body).toContain('name="include_team_code" aria-label="Include team_code" checked>')
      expect(response.body).toContain('name="claim_team_code" type="text" value="MUC">')
      expect(await valuesOf(ben)).toEqual([])
    })

    it('shows a claim name as text and never as markup, and ignores a field that cannot be a claim', async () => {
      const ben = await userId('ben.keller@example.com')
      const response = await post(`/manage/users/${ben}`, { ...benForm, 'claim_"><script>': 'x', 'include_"><img>': 'on', claim_team_code: '"><script>alert(1)</script>' })

      expect(response.statusCode).toBe(422)
      expect(response.body).not.toContain('<script>')
      expect(response.body).not.toContain('<img>')
      expect(response.body).toContain('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"')
    })

    it('has no address of its own for the claims any more', async () => {
      const ben = await userId('ben.keller@example.com')
      expect((await post(`/manage/users/${ben}/claims`, { claim_team_code: 'MUC' })).statusCode).toBe(404)
    })
  })

  describe('a new person', () => {
    it('shows a form with the language of the installation', async () => {
      const page = await get('/manage/users/new')
      expect(page.statusCode).toBe(200)
      expect(page.body).toContain('<h1>New user</h1>')
      expect(page.body).toContain('action="/manage/users"')
      expect(page.body).toMatch(/<option value="en" selected>en<\/option>/)
      // the heading of the page is the heading of the form, with "Cancel" and the button beside it
      expect(page.body).toContain('<div class="form-head"><h1>New user</h1><div class="buttons"><a class="button secondary" href="/manage/users">Cancel</a> <button type="submit">Create user</button></div></div>')
      expect(page.body.match(/<h1>/g)).toHaveLength(1)
      expect(page.body.match(/>Create user<\/button>/g)).toHaveLength(1)
      // every claim type has a row, and none is ticked
      expect(page.body).toContain('<input type="checkbox" name="include_team_code" aria-label="Include team_code">')
      expect(page.body).toContain('name="claim_team_code" type="text" value="">')
      expect(page.body).toContain('<textarea id="claim_partner_no" name="claim_partner_no" rows="2"></textarea>')
      expect(page.body).not.toMatch(/name="include_[a-z0-9_]+"[^>]* checked/)
      expect(page.body).not.toContain('name="was_')
    })

    it('creates nobody while a box and its field say different things, and comes back with what was typed', async () => {
      const typed = { firstName: 'Neo', lastName: 'Claims', email: 'new.claims@example.com', phone: '', language: 'de' }
      const unticked = await post('/manage/users', { ...typed, claim_team_code: 'MUC' })

      expect(unticked.statusCode).toBe(422)
      expect(unticked.body).toContain('<h1>New user</h1>')
      expect(unticked.body).toContain('Please check the entries marked below.')
      expect(unticked.body).toMatch(/name="claim_team_code" type="text" value="MUC" aria-invalid="true" autofocus>\s*<small class="muted">Format: \^\[A-Z\]\{3\}\$<\/small><small class="field-error">Tick &quot;Include&quot;/)
      expect(unticked.body).toContain('name="firstName" type="text" value="Neo"')
      expect(unticked.body).toMatch(/<option value="de" selected>de<\/option>/)
      // there is nothing to remove from somebody who does not exist
      expect(unticked.body).not.toContain('name="was_')

      const empty = await post('/manage/users', { ...typed, include_team_code: 'on', claim_team_code: '', was_team_code: 'MUC' })
      expect(empty.statusCode).toBe(422)
      expect(empty.body).toContain('Enter a value, or untick &quot;Include&quot;.')
      expect(empty.body).toContain('name="include_team_code" aria-label="Include team_code" checked>')
      expect(empty.body).not.toContain('name="was_')

      expect((await h.database.pool.query(`select count(*) from users where email = 'new.claims@example.com'`)).rows[0].count).toBe('0')
    })

    it('creates them with their claims in one step', async () => {
      const response = await post('/manage/users', { firstName: 'Neo', lastName: 'Claims', email: 'new.claims@example.com', language: 'en', include_team_code: 'on', include_partner_no: 'on', claim_team_code: 'MUC', claim_partner_no: '00811\n00812', claim_branch_code: '' })
      const page = await follow(response)

      expect(page.body).toContain('Neo Claims was created.')
      expect(page.body).toContain('name="claim_team_code" type="text" value="MUC"')
      const { rows } = await h.database.pool.query(
        `select claim_type_key, value from user_claims where user_id = (select id from users where email = 'new.claims@example.com') order by claim_type_key, value`,
      )
      expect(rows).toEqual([
        { claim_type_key: 'partner_no', value: '00811' },
        { claim_type_key: 'partner_no', value: '00812' },
        { claim_type_key: 'team_code', value: 'MUC' },
      ])
      const id = response.headers.location!.toString().split('/').pop()!
      expect((await h.audit('user.claims.set', id))[0]).toMatchObject({ actor_type: 'user', actor_id: adminId })
    })

    it('creates nobody when a claim is not valid, says so beside the field, and keeps everything that was typed', async () => {
      const response = await post('/manage/users', { firstName: 'Neo', lastName: 'Claims', email: 'new.claims@example.com', phone: '+4915112345678', language: 'en', isAdmin: 'on', include_team_code: 'on', include_partner_no: 'on', claim_team_code: 'munich', claim_partner_no: '00811' })

      expect(response.statusCode).toBe(422)
      expect(response.body).toContain('Please check the entries marked below.')
      expect(response.body).toMatch(/name="claim_team_code" type="text" value="munich" aria-invalid="true" autofocus>\s*<small class="muted">[^<]*<\/small><small class="field-error">[^<]*munich/)
      expect(response.body).toMatch(/<textarea id="claim_partner_no" name="claim_partner_no" rows="2">00811<\/textarea>/)
      expect(response.body).toContain('value="new.claims@example.com"')
      expect(response.body).toContain('value="+4915112345678"')
      expect(response.body).toContain('name="isAdmin" type="checkbox" checked')
      expect((await h.database.pool.query(`select count(*) from users where email = 'new.claims@example.com'`)).rows[0].count).toBe('0')
    })

    it('keeps the profile and the claims that were typed when the e-mail address already belongs to somebody', async () => {
      const response = await post('/manage/users', { firstName: 'Ben', lastName: 'Again', email: 'ben.keller@example.com', language: 'en', include_team_code: 'on', claim_team_code: 'MUC' })

      expect(response.statusCode).toBe(409)
      expect(response.body).toContain('The change was not made:')
      expect(response.body).toContain('name="firstName" type="text" value="Ben"')
      expect(response.body).toContain('value="ben.keller@example.com"')
      expect(response.body).toContain('name="claim_team_code" type="text" value="MUC">')
      expect((await h.database.pool.query(`select count(*) from user_claims where claim_type_key = 'team_code'`)).rows[0].count).toBe('0')
    })

    it('creates them, goes to their page with a message, and records the administrator by name', async () => {
      const response = await post('/manage/users', { firstName: 'Neo', lastName: 'Person', email: ' New.Person@Example.com ', phone: '+4915112345678', language: 'de' })
      expect(response.statusCode).toBe(303)
      const page = await follow(response)
      expect(page.body).toContain('Neo Person was created.')

      const { rows } = await h.database.pool.query(`select id, email, status, language, is_admin, phone from users where email = 'new.person@example.com'`)
      expect(rows[0]).toMatchObject({ status: 'created', language: 'de', is_admin: false, phone: '+4915112345678' })
      expect(response.headers.location).toBe(`/manage/users/${rows[0].id}`)
      expect((await h.audit('user.create', rows[0].id))[0]).toMatchObject({ actor_type: 'user', actor_id: adminId })
    })

    it('can make an administrator', async () => {
      await post('/manage/users', { firstName: 'Neo', lastName: 'Boss', email: 'new.boss@example.com', language: 'en', isAdmin: 'on' })
      expect((await h.database.pool.query(`select is_admin from users where email = 'new.boss@example.com'`)).rows[0].is_admin).toBe(true)
    })

    it('comes back with what was typed and what is wrong, when the entries are not valid', async () => {
      const response = await post('/manage/users', { firstName: 'Neo', lastName: '', email: 'broken', phone: '', language: 'en' })
      expect(response.statusCode).toBe(422)
      expect(response.body).toContain('value="Neo"')
      expect(response.body).toContain('value="broken"')
      expect(response.body).toContain('Please check the entries marked below.')
      expect(response.body).toContain('class="field-error"')
      expect((await h.database.pool.query(`select count(*) from users where email = 'broken'`)).rows[0].count).toBe('0')
    })

    it('says when the e-mail address already belongs to somebody', async () => {
      const response = await post('/manage/users', { firstName: 'Ben', lastName: 'Again', email: 'ben.keller@example.com', language: 'en' })
      expect(response.statusCode).toBe(409)
      expect(response.body).toContain('The change was not made:')
      expect(response.body).toContain('value="ben.keller@example.com"')
    })
  })

  describe('the way back to the list', () => {
    // The list a person was opened from, as its address says it, and the same carried along by the pages of that person.
    const LIST = 'search=e&status=active&claimType=team_code&claimMode=notSet&sort=email&dir=desc&size=25&page=2'
    const carried = LIST.replaceAll('&', '&amp;')

    it('leads from the page of a person to the list as it was left, at the row of that person', async () => {
      const ben = await userId('ben.keller@example.com')
      const page = plain((await get(`/manage/users/${ben}?${LIST}`)).body)

      expect(page).toContain(`<a href="/manage/users?${carried}#user-${ben}">← Back to the list</a>`)
      expect(page).toContain(`<a class="button secondary" href="/manage/users?${carried}#user-${ben}">Cancel</a>`)
    })

    it('leads to all users, at the row of the person, for a page that was not opened from a list that was narrowed', async () => {
      const ben = await userId('ben.keller@example.com')
      const page = plain((await get(`/manage/users/${ben}`)).body)

      expect(page).toContain(`<a href="/manage/users#user-${ben}">← All users</a>`)
      expect(page).toContain(`<form class="parts" method="post" action="/manage/users/${ben}">`)
    })

    it('carries the list through saving: the form says where it came from, and so does the page after it was saved or refused', async () => {
      const ben = await userId('ben.keller@example.com')
      expect(plain((await get(`/manage/users/${ben}?${LIST}`)).body)).toContain(`<form class="parts" method="post" action="/manage/users/${ben}?${carried}">`)

      const saved = await post(`/manage/users/${ben}?${LIST}`, { firstName: 'Benedikt', lastName: 'Keller', email: 'ben.keller@example.com', language: 'en' })
      expect(saved.statusCode).toBe(303)
      expect(saved.headers.location).toBe(`/manage/users/${ben}?${LIST}`)
      expect((await follow(saved)).body).toContain(`href="/manage/users?${carried}#user-${ben}"`)

      const refused = await post(`/manage/users/${ben}?${LIST}`, { firstName: '', lastName: 'Keller', email: 'ben.keller@example.com', language: 'en' })
      expect(refused.statusCode).toBe(422)
      expect(refused.body).toContain(`action="/manage/users/${ben}?${carried}"`)
      expect(refused.body).toContain(`href="/manage/users?${carried}#user-${ben}"`)

      // and a form that was not sent to the API at all, for a value without its tick
      const unticked = await post(`/manage/users/${ben}?${LIST}`, { firstName: 'Ben', lastName: 'Keller', email: 'ben.keller@example.com', language: 'en', claim_team_code: 'MUC' })
      expect(unticked.statusCode).toBe(422)
      expect(unticked.body).toContain(`action="/manage/users/${ben}?${carried}"`)
      expect(unticked.body).toContain(`<a class="button secondary" href="/manage/users?${carried}#user-${ben}">Cancel</a>`)
    })

    it('carries the list through an action on the person, and through what is removed on their page', async () => {
      const ben = await userId('ben.keller@example.com')
      const page = plain((await get(`/manage/users/${ben}?${LIST}`)).body)
      expect(page).toContain(`href="/manage/users/${ben}/lock?${carried}"`)
      expect(page).toContain(`href="/manage/users/${ben}/delete?${carried}"`)

      const confirm = plain((await get(`/manage/users/${ben}/lock?${LIST}`)).body)
      expect(confirm).toContain(`<form class="fields" method="post" action="/manage/users/${ben}/lock?${carried}">`)
      expect(confirm).toContain(`<a class="button secondary" href="/manage/users/${ben}?${carried}">Cancel</a>`)

      const locked = await post(`/manage/users/${ben}/lock?${LIST}`, {})
      expect(locked.statusCode).toBe(303)
      expect(locked.headers.location).toBe(`/manage/users/${ben}?${LIST}`)

      const revoked = await post(`/manage/users/${ben}/devices-revoke-all?${LIST}`, {})
      expect(revoked.statusCode).toBe(303)
      expect(revoked.headers.location).toBe(`/manage/users/${ben}?${LIST}`)
    })

    it('goes to the list as it was left when the person is deleted, who has no row any more', async () => {
      await h.database.pool.query(`insert into users (email, first_name, last_name) values ('new.gone@example.com', 'Neo', 'Gone')`)
      const gone = await userId('new.gone@example.com')

      const deleted = await post(`/manage/users/${gone}/delete?${LIST}`, { confirmEmail: 'new.gone@example.com' })
      expect(deleted.statusCode).toBe(303)
      expect(deleted.headers.location).toBe(`/manage/users?${LIST}`)
      expect((await follow(deleted)).body).toContain('Neo Gone was deleted.')
    })

    it('carries the list through "New user" to the page of the person who was created', async () => {
      const form = plain((await get(`/manage/users/new?${LIST}`)).body)
      expect(form).toContain(`<form class="parts" method="post" action="/manage/users?${carried}">`)
      expect(form).toContain(`<a href="/manage/users?${carried}">← Back to the list</a>`)

      const created = await post(`/manage/users?${LIST}`, { firstName: 'Neo', lastName: 'Listed', email: 'new.listed@example.com', language: 'en' })
      expect(created.statusCode).toBe(303)
      expect(created.headers.location).toBe(`/manage/users/${await userId('new.listed@example.com')}?${LIST}`)
    })

    it('keeps what was searched for out of the request log, on the pages of a person and in the calls of the API behind them', async () => {
      const ben = await userId('ben.keller@example.com')
      const view = 'search=ben.keller%40example.com&claimType=team_code&claimMode=equals&claimValue=MUC&sort=email'
      log.length = 0

      await get(`/manage/users?${view}`)
      await get(`/manage/users/${ben}/lock?${view}`)
      expect((await post(`/manage/users/${ben}/lock?${view}`, {})).statusCode).toBe(303)

      // The log still says which page was asked for, for whom and what was done, and how the list was narrowed: not by what.
      const requests = log.flatMap((line) => {
        const entry = JSON.parse(line) as { req?: { method: string; url: string } }
        return entry.req ? [`${entry.req.method} ${entry.req.url}`] : []
      })
      const hidden = 'search=REDACTED&claimType=team_code&claimMode=equals&claimValue=REDACTED&sort=email'
      expect(requests).toContain(`GET /manage/users?${hidden}`)
      expect(requests).toContain(`GET /manage/users/${ben}/lock?${hidden}`)
      expect(requests).toContain(`POST /manage/users/${ben}/lock?${hidden}`)
      expect(requests).toContain(`POST /admin/users/${ben}/lock`)
      expect(requests).toContain('GET /admin/users?page=1&limit=10&sort=email&order=asc&search=REDACTED&claim=REDACTED')
      expect(log.join('')).not.toContain('ben.keller')
      expect(log.join('')).not.toContain('MUC')
    })

    it('leads nowhere but to the list, whatever the address of the page says', async () => {
      const ben = await userId('ben.keller@example.com')
      const made = '?next=https://evil.example/&return=//evil.example&sort=//evil.example&claimType=../../x&page=javascript:alert(1)&search=%22%3E%3Ca+href%3Dhttps://evil.example%3E'
      const page = plain((await get(`/manage/users/${ben}${made}`)).body)

      expect(page).toContain(`<a href="/manage/users?search=%22%3E%3Ca+href%3Dhttps%3A%2F%2Fevil.example%3E#user-${ben}">← Back to the list</a>`)
      expect(page).not.toContain('href="https://evil.example')
      expect(page).not.toContain('href="//evil.example')
      expect(page).not.toContain('javascript:')
      expect(page).not.toContain('<a href=https://evil.example>')

      const saved = await post(`/manage/users/${ben}${made}`, { firstName: 'Ben', lastName: 'Keller', email: 'ben.keller@example.com', language: 'en' })
      expect(saved.headers.location).toBe(`/manage/users/${ben}?search=%22%3E%3Ca+href%3Dhttps%3A%2F%2Fevil.example%3E`)
    })
  })

  describe('safety', () => {
    it('refuses a post from another site, for a person, their claims and a new person', async () => {
      const ben = await userId('ben.keller@example.com')
      for (const [url, form] of [
        [`/manage/users/${ben}`, { firstName: 'Hacked', lastName: 'Keller', email: 'ben.keller@example.com', language: 'en' }],
        [`/manage/users/${ben}`, { firstName: 'Ben', lastName: 'Keller', email: 'ben.keller@example.com', language: 'en', claim_team_code: 'EVL' }],
        ['/manage/users', { firstName: 'Evil', lastName: 'Person', email: 'new.evil@example.com', claim_team_code: 'EVL' }],
      ] as const) {
        const response = await post(url, { ...form }, { 'sec-fetch-site': 'cross-site' })
        expect(response.statusCode, url).toBe(403)
      }
      expect((await h.database.pool.query(`select first_name from users where id = $1`, [ben])).rows[0].first_name).toBe('Ben')
      expect((await h.database.pool.query(`select count(*) from users where email = 'new.evil@example.com'`)).rows[0].count).toBe('0')
      expect((await h.database.pool.query(`select count(*) from user_claims where value = 'EVL'`)).rows[0].count).toBe('0')
    })

    it('sends the person to sign in again when the API no longer accepts their token, such as after losing the admin right', async () => {
      await h.database.pool.query(`update users set is_admin = false where email = 'admin@example.com'`)
      const page = await get('/manage/users')
      expect(page.statusCode).toBe(303)
      expect(page.headers.location).toBe('/manage/login')
      expect(String(page.headers['set-cookie'])).toMatch(/pforte_manage=;/)
      await h.database.pool.query(`update users set is_admin = true where email = 'admin@example.com'`)
    })
  })
})
