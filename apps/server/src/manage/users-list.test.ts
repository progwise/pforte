import { hasDatabase } from '@progwise/pforte-db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type AdminHarness, createAdminHarness, ISSUER } from '../test/admin-harness.js'
import { Browser } from '../test/browser.js'
import { signedInToManage } from '../test/manage-session.js'
import { listViewFrom, withList, withView } from './user-list-view.js'

describe('the view of the list of users, as an address says it', () => {
  it('is the first ten by name when the address says nothing', () => {
    expect(listViewFrom({})).toEqual({ search: '', status: '', claimType: '', claimMode: 'set', claimValue: '', sort: 'name', descending: false, size: 10, page: 1 })
    expect(listViewFrom(undefined)).toEqual(listViewFrom({}))
    expect(withView('/manage/users', listViewFrom({}))).toBe('/manage/users')
  })

  it('is written as it was read, in one order and without what a list shows anyway', () => {
    const address = '/manage/users?search=ada+l&status=locked&claimType=team_code&claimMode=equals&claimValue=M%26C&sort=lastSignIn&dir=desc&size=50&page=3'
    expect(withList('/manage/users', Object.fromEntries(new URL(address, ISSUER).searchParams))).toBe(address)
    expect(withList('/manage/users', { page: '1', size: '10', sort: 'name', dir: 'asc', claimMode: 'equals', claimValue: 'MUC', status: 'active' })).toBe('/manage/users?status=active')
  })

  it('reads an address from before there were conditions: a claim with a value is "equals", a claim alone is "set"', () => {
    expect(listViewFrom({ claimType: 'team_code', claimValue: 'MUC' })).toMatchObject({ claimMode: 'equals', claimValue: 'MUC' })
    expect(listViewFrom({ claimType: 'team_code' })).toMatchObject({ claimMode: 'set', claimValue: '' })
    // A value belongs to "equals" only: the form of a page without script sends the field whatever the condition is.
    expect(listViewFrom({ claimType: 'team_code', claimMode: 'notSet', claimValue: 'MUC' })).toMatchObject({ claimMode: 'notSet', claimValue: '' })
  })

  it.each([
    [{ status: 'banana' }, { status: '' }],
    [{ sort: 'phone', dir: 'up' }, { sort: 'name', descending: false }],
    [{ size: '7' }, { size: 10 }],
    [{ size: '1e2' }, { size: 10 }],
    [{ page: '0' }, { page: 1 }],
    [{ page: '-3' }, { page: 1 }],
    [{ page: '2.5' }, { page: 1 }],
    [{ page: 'two' }, { page: 1 }],
    [{ page: '99999999999999999999' }, { page: 1 }],
    [{ claimType: 'Not A Key', claimValue: 'x' }, { claimType: '', claimValue: '' }],
    [{ claimType: 'team_code', claimMode: 'like' }, { claimMode: 'set' }],
    [{ search: ['a', 'b'] }, { search: '' }],
    [{ search: `  ${'a'.repeat(500)}  ` }, { search: 'a'.repeat(200) }],
  ])('leaves out what it does not know: %j', (query, expected) => {
    expect(listViewFrom(query)).toMatchObject(expected)
  })

  it('makes an address of pforte\'s own pages whatever it is given', () => {
    const made = withList('/manage/users', { next: 'https://evil.example/', search: '"><script>', sort: '//evil.example', claimType: '../x', page: 'javascript:alert(1)', 'x-forwarded-host': 'evil.example' })
    expect(made).toBe('/manage/users?search=%22%3E%3Cscript%3E')
  })
})

describe.skipIf(!hasDatabase)('the administration: the list of users', () => {
  let h: AdminHarness
  let browser: Browser

  beforeAll(async () => {
    h = await createAdminHarness()
    await h.database.pool.query(`insert into claim_types (key, description, value_pattern, multi_valued) values ('team_code', 'The team', '^[A-Z]{3}$', false) on conflict do nothing`)
    h.notifier.smsAvailable = false
    // Thirty people named Zed, so that a list of them has pages. Every third is locked, every second has a team,
    // and the teams alternate. The later somebody was created, the longer ago they signed in; the first five never did.
    for (let n = 1; n <= 30; n++) {
      const number = String(n).padStart(2, '0')
      const { rows } = await h.database.pool.query(`insert into users (email, first_name, last_name, status, last_login_at) values ($1, 'Zed', $2, $3, $4) returning id`, [
        `zz${number}@example.com`,
        `Person${number}`,
        n % 3 === 0 ? 'locked' : 'active',
        n <= 5 ? null : `2030-01-${String(31 - n).padStart(2, '0')}T10:30:00Z`,
      ])
      if (n % 2 === 0) await h.database.pool.query(`insert into user_claims (user_id, claim_type_key, value) values ($1, 'team_code', $2)`, [rows[0].id, n % 4 === 0 ? 'MUC' : 'BER'])
    }
  })

  afterAll(async () => {
    await h?.close()
  })

  beforeEach(async () => {
    h.notifications.length = 0
    await h.database.pool.query('delete from rate_limits')
    await h.database.pool.query('delete from otp_codes')
    await h.database.pool.query(`delete from users where email like 'zx%@example.com'`)
    await h.database.pool.query(`update users set first_name = 'Ada', last_name = 'Admin', is_admin = true, status = 'active', language = 'en', last_login_at = null where email = 'admin@example.com'`)
    browser = await signedInToManage(h, Browser)
  })

  const get = (url: string) => browser.request('GET', url)
  const userId = async (email: string) => (await h.database.pool.query(`select id from users where email = $1`, [email])).rows[0].id as string
  /** The page without its stylesheet, which is part of every page and has words of its own. */
  const plain = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, '')
  /** The people of the table, in the order of the page: `Person07` for Zed Person07. */
  const zeds = (html: string) => [...html.matchAll(/>Zed (Person\d+)<\/a>/g)].map((match) => match[1]!)
  const numbers = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, index) => `Person${String(from + (to >= from ? index : -index)).padStart(2, '0')}`)
  const range = (html: string) => /<span class="range" role="status">([^<]*)</.exec(html)?.[1]
  const attribute = (html: string, pattern: RegExp) => pattern.exec(html)?.[1]?.replaceAll('&amp;', '&')

  it('shows people with their e-mail address below the name, their status and when they last signed in, and marks administrators', async () => {
    await h.database.pool.query(`update users set last_login_at = '2030-06-01T10:30:00Z' where email = 'ben.keller@example.com'`)
    const page = await get('/manage/users?search=e')
    const ben = await userId('ben.keller@example.com')

    expect(page.statusCode).toBe(200)
    expect(page.body).toContain('<h1>Users</h1>')
    expect(page.body).toContain(`<tr id="user-${ben}">\n<td><a href="/manage/users/${ben}?search=e" data-user="${ben}">Ben Keller</a><span class="email">ben.keller@example.com</span></td>`)
    expect(page.body).toMatch(/Ada Admin<\/a> <span class="badge admin">Administrator<\/span><span class="email">admin@example.com<\/span>/)
    expect(page.body).toContain('<span class="badge active">Active</span>')
    // shown in the time zone of the installation (Europe/Berlin), not in UTC
    expect(page.body).toContain('12:30')
    expect(page.body).toContain('>Never<')
    expect(page.body).toContain('aria-current="page">Users</a>')
    expect(page.body).toContain('<a class="button" href="/manage/users/new?search=e">New user</a>')
  })

  describe('search and filters', () => {
    it('finds people by name or e-mail, and keeps what was typed', async () => {
      const page = await get('/manage/users?search=keller')
      expect(page.body).toContain('Ben Keller')
      expect(page.body).not.toContain('anna.schmidt@example.com')
      expect(page.body).toContain('<input name="search" type="search" value="keller"')
      expect(plain((await get('/manage/users?search=anna.schmidt@')).body)).toContain('Anna Schmidt')
    })

    it('has the search above the filters, and the status before the claim', async () => {
      const page = plain((await get('/manage/users')).body)
      const order = ['name="search"', 'name="status"', 'name="claimType"', 'name="claimMode"', 'name="claimValue"'].map((field) => page.indexOf(field))

      expect(order.every((position) => position > 0)).toBe(true)
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(page).toContain('aria-label="Search users by name or e-mail"')
      expect(page).toContain('placeholder="Search name or e-mail"')
      expect(page).toMatch(/<div class="search"><input[^>]*><button type="submit" aria-label="Search" title="Search"><svg/)
      expect(page).toMatch(/<option value="set" selected>Set<\/option>\n<option value="notSet">Not set<\/option>\n<option value="equals">Equals<\/option>/)
    })

    it('filters by status', async () => {
      const page = await get('/manage/users?search=zed&status=locked')
      expect(zeds(page.body)).toEqual(['Person03', 'Person06', 'Person09', 'Person12', 'Person15', 'Person18', 'Person21', 'Person24', 'Person27', 'Person30'])
      expect(range(page.body)).toBe('1–10 of 10')
      expect(page.body).toMatch(/<option value="locked" selected>Locked<\/option>/)
    })

    it('filters by a claim that is set, that is not set, and by its exact value', async () => {
      const set = await get('/manage/users?search=zed&claimType=team_code&claimMode=set&size=100')
      expect(zeds(set.body)).toEqual(numbers(1, 30).filter((_, index) => (index + 1) % 2 === 0))
      expect(set.body).toMatch(/<option value="team_code" selected>team_code<\/option>/)
      expect(set.body).toMatch(/<option value="set" selected>Set<\/option>/)

      const notSet = await get('/manage/users?search=zed&claimType=team_code&claimMode=notSet&size=100')
      expect(zeds(notSet.body)).toEqual(numbers(1, 30).filter((_, index) => (index + 1) % 2 === 1))
      expect(notSet.body).toMatch(/<option value="notSet" selected>Not set<\/option>/)

      const equals = await get('/manage/users?search=zed&claimType=team_code&claimMode=equals&claimValue=MUC')
      expect(zeds(equals.body)).toEqual(['Person04', 'Person08', 'Person12', 'Person16', 'Person20', 'Person24', 'Person28'])
      expect(equals.body).toMatch(/<option value="equals" selected>Equals<\/option>/)
      expect(equals.body).toContain('<input name="claimValue" type="text" value="MUC"')
      // The value is exact: a part of it finds nobody.
      expect(range((await get('/manage/users?search=zed&claimType=team_code&claimMode=equals&claimValue=MU')).body)).toBeUndefined()
    })

    it('still reads the address of a claim filter from before there were conditions', async () => {
      const page = await get('/manage/users?search=zed&claimType=team_code&claimValue=BER')
      expect(range(page.body)).toBe('1–8 of 8')
      expect(page.body).toMatch(/<option value="equals" selected>Equals<\/option>/)
    })

    it('narrows nothing by "Equals" while there is no value, and nothing by a claim type that is gone', async () => {
      expect(range((await get('/manage/users?search=zed&claimType=team_code&claimMode=equals')).body)).toBe('1–10 of 30')

      const gone = await get('/manage/users?search=zed&claimType=no_such_claim&claimMode=notSet')
      expect(range(gone.body)).toBe('1–10 of 30')
      expect(gone.body).not.toContain('no_such_claim')
    })

    it('says that something went wrong when the claim types cannot be read, and shows no list that is narrowed by less than its address says', async () => {
      await h.database.pool.query('alter table claim_types rename to claim_types_away')
      try {
        const page = await get('/manage/users?search=zed&claimType=team_code&claimMode=notSet')

        expect(page.statusCode).toBe(500)
        expect(page.body).toContain('<h1>Something went wrong</h1>')
        expect(zeds(page.body)).toEqual([])
        expect(page.body).not.toContain('<form class="filters"')
      } finally {
        await h.database.pool.query('alter table claim_types_away rename to claim_types')
      }
      expect(range((await get('/manage/users?search=zed&claimType=team_code&claimMode=notSet')).body)).toBe('1–10 of 15')
    })

    it('says so when nobody matches, offers to show everyone again, and has no pages then', async () => {
      const page = await get('/manage/users?search=nobody-has-this-name&sort=email&size=25')
      expect(page.body).toContain('<td class="empty" colspan="3">No user matches. <a href="/manage/users?sort=email&amp;size=25">Show all</a></td>')
      expect(page.body).not.toContain('<nav class="pagination"')
    })

    it('keeps a search to 200 characters, in the form and in what is asked, so a huge pattern is never sent to the database', async () => {
      const page = await get(`/manage/users?search=${'a'.repeat(5000)}&claimType=team_code&claimValue=${'b'.repeat(5000)}`)
      expect(page.statusCode).toBe(200)
      expect(page.body).toContain(`value="${'a'.repeat(200)}"`)
      expect(page.body).not.toContain('a'.repeat(201))
      expect(page.body).not.toContain('b'.repeat(201))
      expect(page.body).toContain('maxlength="200"')
    })

    it('ignores what it does not know instead of failing', async () => {
      const page = await get('/manage/users?search=zed&status=banana&sort=phone&dir=up&size=7&page=two&claimType=Not+A+Key')
      expect(page.statusCode).toBe(200)
      expect(range(page.body)).toBe('1–10 of 30')
    })

    it('starts a new search at the first page, in the order and with the page size of the list', async () => {
      const page = plain((await get('/manage/users?search=zed&status=active&sort=email&dir=desc&size=25&page=2')).body)
      const form = /<form class="filters"[\s\S]*?<\/form>/.exec(page)![0]

      expect(form).toContain('<input type="hidden" name="sort" value="email"><input type="hidden" name="dir" value="desc"><input type="hidden" name="size" value="25">')
      expect(form).not.toContain('name="page"')
    })
  })

  describe('sorting', () => {
    it('sorts by name unless told otherwise, and says in the heading what the list is sorted by', async () => {
      const page = await get('/manage/users?search=zed')
      expect(zeds(page.body)).toEqual(numbers(1, 10))
      expect(page.body).toMatch(/<th scope="col" aria-sort="ascending"><a href="[^"]*" aria-label="Sort by Name, descending" aria-current="true">Name <span aria-hidden="true">↑<\/span><\/a>/)
      expect(page.body.match(/aria-sort=/g)).toHaveLength(1)
    })

    it('sorts by each of name, e-mail, status and last sign-in on its own, in both directions', async () => {
      const page = (await get('/manage/users?search=zed')).body
      const link = (label: string) => attribute(page, new RegExp(`<a href="([^"]*)" aria-label="Sort by ${label}"`))

      expect(link('Name, descending')).toBe('/manage/users?search=zed&dir=desc')
      expect(link('E-mail, ascending')).toBe('/manage/users?search=zed&sort=email')
      expect(link('Status, ascending')).toBe('/manage/users?search=zed&sort=status')
      // The last sign-in starts with who signed in last.
      expect(link('Last sign-in, descending')).toBe('/manage/users?search=zed&sort=lastSignIn&dir=desc')

      const byEmail = (await get('/manage/users?search=zed&sort=email&dir=desc')).body
      expect(zeds(byEmail)).toEqual(numbers(30, 21))
      expect(byEmail).toMatch(/aria-sort="descending"><a [^>]*>Name <span aria-hidden="true">↕<\/span><\/a><span class="separator" aria-hidden="true">\/<\/span><a href="\/manage\/users\?search=zed&amp;sort=email" aria-label="Sort by E-mail, ascending" aria-current="true">E-mail <span aria-hidden="true">↓<\/span>/)

      expect(zeds((await get('/manage/users?search=zed&sort=status&dir=desc')).body)).toEqual(['Person03', 'Person06', 'Person09', 'Person12', 'Person15', 'Person18', 'Person21', 'Person24', 'Person27', 'Person30'])
      expect(zeds((await get('/manage/users?search=zed&sort=lastSignIn&dir=desc')).body)).toEqual(numbers(6, 15))
      expect(zeds((await get('/manage/users?search=zed&sort=lastSignIn')).body)).toEqual([...numbers(1, 5), ...numbers(30, 26)])
    })

    it('sorts everybody the filters match, not the page: the second page goes on where the first ended', async () => {
      expect(zeds((await get('/manage/users?search=zed&status=active&sort=email&dir=desc&page=2')).body)).toEqual(['Person14', 'Person13', 'Person11', 'Person10', 'Person08', 'Person07', 'Person05', 'Person04', 'Person02', 'Person01'])
    })

    it('starts at the first page when the order changes, and keeps the filters and the page size', async () => {
      const page = (await get('/manage/users?search=zed&status=active&size=25&page=2')).body
      expect(attribute(page, /<a href="([^"]*)" aria-label="Sort by E-mail, ascending"/)).toBe('/manage/users?search=zed&status=active&sort=email&size=25')
    })

    it('gives the columns a width that does not depend on what they hold', async () => {
      const page = plain((await get('/manage/users')).body)
      expect(page).toContain('<colgroup><col class="user"><col class="status"><col class="last"></colgroup>')
      expect((await get('/manage/users')).body).toMatch(/table\.users \{[^}]*table-layout: fixed/)
    })
  })

  describe('pages', () => {
    it('shows ten people unless told otherwise, with what the page holds of how many, and the ways to the other pages', async () => {
      const page = plain((await get('/manage/users?search=zed')).body)

      expect(zeds(page)).toEqual(numbers(1, 10))
      expect(range(page)).toBe('1–10 of 30')
      expect(page).toMatch(/Items per page <select name="size"><option value="10" selected>10<\/option><option value="25">25<\/option><option value="50">50<\/option><option value="100">100<\/option><\/select>/)
      expect(page).toMatch(/Page <select name="page" aria-label="Page number"><option value="1" selected>1<\/option><option value="2">2<\/option><option value="3">3<\/option><\/select> of 3</)
      expect(page).toContain('<span class="step" aria-label="Previous page" aria-disabled="true">‹</span><a class="step" rel="next" href="/manage/users?search=zed&amp;page=2" aria-label="Next page">›</a>')
    })

    it('pages through everybody without repeating anyone, and keeps the filters and the order on the way', async () => {
      const seen: string[] = []
      let address: string | undefined = '/manage/users?search=zed&claimType=team_code&claimMode=notSet&sort=email&dir=desc'
      const addresses = []
      while (address) {
        addresses.push(address)
        const page: string = (await get(address)).body
        seen.push(...zeds(page))
        address = attribute(page, /<a class="step" rel="next" href="([^"]*)"/)
      }

      expect(addresses).toEqual(['/manage/users?search=zed&claimType=team_code&claimMode=notSet&sort=email&dir=desc', '/manage/users?search=zed&claimType=team_code&claimMode=notSet&sort=email&dir=desc&page=2'])
      expect(seen).toEqual(numbers(30, 1).filter((name) => Number(name.slice(-2)) % 2 === 1))
    })

    it('says on the last page that nothing follows', async () => {
      const page = (await get('/manage/users?search=zed&page=3')).body
      expect(range(page)).toBe('21–30 of 30')
      expect(page).toContain('<a class="step" rel="prev" href="/manage/users?search=zed&amp;page=2" aria-label="Previous page">‹</a><span class="step" aria-label="Next page" aria-disabled="true">›</span>')
      expect((await get('/manage/users?search=zed&page=2')).body).toContain('rel="prev" href="/manage/users?search=zed"')
    })

    it('shows the last page for a page that is past it', async () => {
      const page = (await get('/manage/users?search=zed&size=25&page=7')).body
      expect(zeds(page)).toEqual(numbers(26, 30))
      expect(range(page)).toBe('26–30 of 30')
      expect(page).toContain('<option value="2" selected>2</option>')
    })

    it('starts at the first page with another page size, and keeps everything else with another page', async () => {
      const page = plain((await get('/manage/users?search=zed&status=active&sort=email&dir=desc&size=25&page=2')).body)
      const [size, number] = [...page.matchAll(/<form method="get" action="\/manage\/users" data-list="pages">([\s\S]*?)<\/form>/g)].map((match) => match[1]!)
      const fields = (form: string) => [...form.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map((match) => `${match[1]}=${match[2]}`)

      expect(fields(size!)).toEqual(['search=zed', 'status=active', 'sort=email', 'dir=desc'])
      expect(fields(number!)).toEqual(['search=zed', 'status=active', 'sort=email', 'dir=desc', 'size=25'])
      // Without the script a button sends the choice.
      expect(size).toContain('<button type="submit" class="secondary">Show</button>')
      expect(number).toContain('<button type="submit" class="secondary">Show</button>')
    })

    it('reads with the page size that was chosen', async () => {
      expect(zeds((await get('/manage/users?search=zed&size=100')).body)).toHaveLength(30)
      expect(range((await get('/manage/users?search=zed&size=50')).body)).toBe('1–30 of 30')
    })
  })

  describe('the script', () => {
    it('is the one file the page may run, and no other page of the administration may run any', async () => {
      const page = await get('/manage/users')
      const path = /<script src="(\/assets\/manage-list-[0-9a-f]{16}\.js)" defer><\/script>/.exec(page.body)?.[1]

      expect(path).toBeDefined()
      expect(page.headers['content-security-policy']).toMatch(new RegExp(`; script-src ${ISSUER.replaceAll('.', '\\.')}${path}$`))
      expect(page.headers['content-security-policy']).toContain("default-src 'none'")
      expect(page.body.match(/<script/g)).toHaveLength(1)

      for (const other of ['/manage', '/manage/users/new', `/manage/users/${await userId('ben.keller@example.com')}`, '/manage/claim-types']) {
        const response = await get(other)
        expect(response.headers['content-security-policy']).not.toContain('script-src')
        expect(response.body).not.toContain('<script')
      }
    })

    it('is served by pforte as a file that never changes, to anybody, and holds nothing of the installation', async () => {
      const path = /<script src="([^"]+)"/.exec((await get('/manage/users')).body)![1]!
      const script = await new Browser(h.app).request('GET', path)

      expect(script.statusCode).toBe(200)
      expect(script.headers['content-type']).toBe('text/javascript; charset=utf-8')
      expect(script.headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(script.headers['x-content-type-options']).toBe('nosniff')
      // It sends the forms of the page and asks nobody anything itself.
      expect(script.body).not.toMatch(/fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\beval\b|innerHTML|document\.write/)
    })
  })

  it('shows names as text and never as markup', async () => {
    await h.database.pool.query(`insert into users (email, first_name, last_name) values ('zxx@example.com', '<script>alert(1)</script>', '"><img src=x>')`)
    const page = await get('/manage/users?search=zxx')
    expect(page.body).not.toContain('<script>alert(1)</script>')
    expect(page.body).not.toContain('<img src=x>')
    expect(page.body).toContain('&lt;script&gt;')
    expect((await get('/manage/users?search=%22%3E%3Cscript%3Ealert(1)%3C/script%3E')).body).not.toContain('<script>alert(1)</script>')
  })

  it('speaks German to a German administrator', async () => {
    // the language is that of the administrator when they sign in
    await h.database.pool.query(`update users set language = 'de' where email = 'admin@example.com'`)
    browser = await signedInToManage(h, Browser)
    const page = plain((await get('/manage/users?search=zed&claimType=team_code')).body)
    expect(page).toContain('<h1>Benutzer</h1>')
    expect(page).toContain('Letzte Anmeldung')
    expect(page).toContain('Neuer Benutzer')
    expect(page).toContain('>Nie<')
    expect(page).toContain('placeholder="Name oder E-Mail suchen"')
    expect(page).toMatch(/<option value="set" selected>Gesetzt<\/option>\n<option value="notSet">Nicht gesetzt<\/option>\n<option value="equals">Ist gleich<\/option>/)
    expect(page).toContain('aria-label="Nach E-Mail sortieren, aufsteigend"')
    expect(page).toContain('Einträge pro Seite')
    expect(range(page)).toBe('1–10 von 15')
    expect(page).toContain('</select> von 2</label>')
    await h.database.pool.query(`update users set language = 'en' where email = 'admin@example.com'`)
  })
})
