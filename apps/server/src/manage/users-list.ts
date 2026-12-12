import type { FastifyInstance } from 'fastify'
import type { MessageKey } from '../i18n/index.js'
import { escapeHtml } from '../ui/pages.js'
import { createCommon } from './common.js'
import type { ManageContext } from './context.js'
import { badge, link } from './html.js'
import { createListScript } from './list-script.js'
import { CLAIM_MODES, type ListView, listFields, listViewFrom, MAX_SEARCH, PAGE_SIZES, SORTS, STATUSES, USERS_PATH, withView } from './user-list-view.js'

interface ListedUser {
  id: string
  email: string
  firstName: string
  lastName: string
  status: (typeof STATUSES)[number]
  isAdmin: boolean
  lastLoginAt: string | null
}

type Sort = (typeof SORTS)[number]

/** The columns of the table, and what each can be sorted by: name and e-mail share one. */
const COLUMNS: { key: string; sorts: Sort[] }[] = [
  { key: 'user', sorts: ['name', 'email'] },
  { key: 'status', sorts: ['status'] },
  { key: 'last', sorts: ['lastSignIn'] },
]
const SORT_LABELS = { name: 'manage.users.name', email: 'manage.users.email', status: 'manage.users.status', lastSignIn: 'manage.users.lastSignIn' } as const satisfies Record<Sort, MessageKey>
/** What the admin API calls what the list is sorted by. */
const API_SORTS = { name: 'name', email: 'email', status: 'status', lastSignIn: 'lastLoginAt' } as const satisfies Record<Sort, string>
const CLAIM_MODE_LABELS = { set: 'manage.users.claimSet', notSet: 'manage.users.claimNotSet', equals: 'manage.users.claimEquals' } as const satisfies Record<(typeof CLAIM_MODES)[number], MessageKey>

const SEARCH_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="6.75" cy="6.75" r="4.75"/><path d="M10.4 10.4 14.5 14.5"/></svg>'

const option = (value: string, label: string, selected: boolean) => `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(label)}</option>`
const hidden = (fields: [string, string][]) => fields.map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`).join('')

/**
 * The list of users: search and filters, a table that can be sorted, and numbered pages. The server filters, sorts
 * and cuts out the page; everything the list shows is in its address. A script sends the filters as they are chosen
 * (`list-script.ts`); without it the Enter key and the buttons do.
 */
export const registerUsersList = (app: FastifyInstance, ctx: ManageContext) => {
  const { requireSession, api, page, viewFor, formatTime, sessionEnded, issuer, ui } = ctx
  const { failed } = createCommon(ctx)
  const script = createListScript({ issuer, ui })

  app.get<{ Querystring: Record<string, string | undefined> }>(USERS_PATH, async (request, reply) => {
    const session = requireSession(request, reply)
    if (!session) return reply
    const { t, language } = viewFor(request, session)

    const types = await api(request, session, { method: 'GET', url: '/claim-types' })
    if (types.statusCode === 401) return sessionEnded(reply)
    // Without the claim types a filter on a claim cannot be told from one on a type that is gone. The page says that
    // something went wrong: a list that is narrowed by less than its address says would look like the answer.
    if (types.statusCode !== 200) return failed(request, reply, session, 'users', types)
    const claimTypes = (types.json().items as { key: string }[]).map((type) => type.key)

    const asked = listViewFrom(request.query)
    // A claim type that is gone, which only the list of types can say, narrows nothing any more.
    let view: ListView = claimTypes.includes(asked.claimType) ? asked : { ...asked, claimType: '', claimMode: 'set', claimValue: '' }

    const read = (pageNumber: number) => {
      const params = new URLSearchParams({ page: String(pageNumber), limit: String(view.size), sort: API_SORTS[view.sort], order: view.descending ? 'desc' : 'asc' })
      if (view.search) params.set('search', view.search)
      if (view.status) params.set('status', view.status)
      if (view.claimType && view.claimMode === 'set') params.set('claimSet', view.claimType)
      if (view.claimType && view.claimMode === 'notSet') params.set('claimNotSet', view.claimType)
      // "Equals" without a value waits for one, and narrows nothing until then.
      if (view.claimType && view.claimValue) params.set('claim', `${view.claimType}:${view.claimValue}`)
      return api(request, session, { method: 'GET', url: `/users?${params}` })
    }

    let list = await read(view.page)
    if (list.statusCode === 200) {
      // Past the last page, because the address is old or somebody was deleted: the last page is what was meant.
      const last = Math.max(1, Math.ceil((list.json().total as number) / view.size))
      if (view.page > last) {
        view = { ...view, page: last }
        list = await read(last)
      }
    }
    if (list.statusCode === 401) return sessionEnded(reply)
    if (list.statusCode !== 200) return failed(request, reply, session, 'users', list)
    const { items, total } = list.json() as { items: ListedUser[]; total: number }
    const pages = Math.max(1, Math.ceil(total / view.size))

    const href = (changes: Partial<ListView>) => withView(USERS_PATH, { ...view, ...changes })
    /** The fields of the view that a form of the page sends along unseen, so that it changes only what it shows. */
    const kept = (...names: string[]) => hidden(listFields(view).filter(([name]) => names.includes(name)))
    const filterNames = ['search', 'status', 'claimType', 'claimMode', 'claimValue']

    // A new search or filter starts at the first page, in the order and with the page size the list has.
    const filters = `<form class="filters" method="get" action="${USERS_PATH}" role="search" aria-label="${escapeHtml(t('manage.users.filters'))}" data-list="filters">
<div class="search"><input name="search" type="search" value="${escapeHtml(view.search)}" maxlength="${MAX_SEARCH}" placeholder="${escapeHtml(t('manage.users.search'))}" aria-label="${escapeHtml(t('manage.users.searchLabel'))}"><button type="submit" aria-label="${escapeHtml(t('manage.users.find'))}" title="${escapeHtml(t('manage.users.find'))}">${SEARCH_ICON}</button></div>
<select name="status" aria-label="${escapeHtml(t('manage.users.status'))}">
${option('', t('manage.users.statusAny'), !view.status)}
${STATUSES.map((status) => option(status, t(`manage.status.${status}`), status === view.status)).join('\n')}
</select>
${
  claimTypes.length
    ? `<div class="claim">
<select name="claimType" aria-label="${escapeHtml(t('manage.users.claimType'))}">
${option('', t('manage.users.claimAny'), !view.claimType)}
${claimTypes.map((key) => option(key, key, key === view.claimType)).join('\n')}
</select>
<select name="claimMode" aria-label="${escapeHtml(t('manage.users.claimMode'))}">
${CLAIM_MODES.map((mode) => option(mode, t(CLAIM_MODE_LABELS[mode]), mode === view.claimMode)).join('\n')}
</select>
<input name="claimValue" type="text" value="${escapeHtml(view.claimValue)}" maxlength="${MAX_SEARCH}" placeholder="${escapeHtml(t('manage.users.claimValueHint'))}" aria-label="${escapeHtml(t('manage.users.claimValue'))}">
</div>`
    : ''
}
${kept('sort', 'dir', 'size')}
</form>`

    const sortLink = (sort: Sort) => {
      const current = view.sort === sort
      // A column that is not sorted by starts from A, the last sign-in from the most recent one.
      const descending = current ? !view.descending : sort === 'lastSignIn'
      const label = t(SORT_LABELS[sort])
      return `<a href="${escapeHtml(href({ sort, descending, page: 1 }))}" aria-label="${escapeHtml(t(descending ? 'manage.users.sortDescending' : 'manage.users.sortAscending', { column: label }))}"${current ? ' aria-current="true"' : ''}>${escapeHtml(label)} <span aria-hidden="true">${current ? (view.descending ? '↓' : '↑') : '↕'}</span></a>`
    }
    const head = COLUMNS.map(
      ({ sorts }) => `<th scope="col"${sorts.includes(view.sort) ? ` aria-sort="${view.descending ? 'descending' : 'ascending'}"` : ''}>${sorts.map(sortLink).join('<span class="separator" aria-hidden="true">/</span>')}</th>`,
    ).join('')

    const rows = items
      .map((user) => {
        const name = `${user.firstName} ${user.lastName}`.trim() || user.email
        return `<tr id="user-${user.id}">
<td><a href="${escapeHtml(withView(`${USERS_PATH}/${user.id}`, view))}" data-user="${user.id}">${escapeHtml(name)}</a>${user.isAdmin ? ` ${badge('admin', t('manage.badge.admin'))}` : ''}<span class="email">${escapeHtml(user.email)}</span></td>
<td>${badge(user.status, t(`manage.status.${user.status}`))}</td>
<td>${user.lastLoginAt ? escapeHtml(formatTime(user.lastLoginAt, language)) : `<span class="muted">${escapeHtml(t('manage.never'))}</span>`}</td>
</tr>`
      })
      .join('\n')

    const narrowed = listFields(view).some(([name]) => filterNames.includes(name))
    const empty = `<tr><td class="empty" colspan="${COLUMNS.length}">${escapeHtml(t('manage.users.none'))}${narrowed ? ` ${link(href({ search: '', status: '', claimType: '', claimMode: 'set', claimValue: '', page: 1 }), t('manage.users.reset'))}` : ''}</td></tr>`

    const step = (to: number, rel: 'prev' | 'next', label: MessageKey, sign: string) =>
      to >= 1 && to <= pages
        ? `<a class="step" rel="${rel}" href="${escapeHtml(href({ page: to }))}" aria-label="${escapeHtml(t(label))}">${sign}</a>`
        : `<span class="step" aria-label="${escapeHtml(t(label))}" aria-disabled="true">${sign}</span>`
    const first = (view.page - 1) * view.size + 1
    // Another page size starts at the first page; another page keeps everything else.
    const pagination = `<nav class="pagination" aria-label="${escapeHtml(t('manage.users.pages'))}">
<form method="get" action="${USERS_PATH}" data-list="pages">${kept(...filterNames, 'sort', 'dir')}<label>${escapeHtml(t('manage.users.perPage'))} <select name="size">${PAGE_SIZES.map((size) => option(String(size), String(size), size === view.size)).join('')}</select></label><button type="submit" class="secondary">${escapeHtml(t('manage.users.show'))}</button></form>
<span class="range" role="status">${escapeHtml(t('manage.users.range', { from: first, to: first + items.length - 1, total }))}</span>
<form method="get" action="${USERS_PATH}" data-list="pages">${kept(...filterNames, 'sort', 'dir', 'size')}<label>${escapeHtml(t('manage.users.page'))} <select name="page" aria-label="${escapeHtml(t('manage.users.pageNumber'))}">${Array.from({ length: pages }, (_, index) => option(String(index + 1), String(index + 1), index + 1 === view.page)).join('')}</select> ${escapeHtml(t('manage.users.pageOf', { pages }))}</label><button type="submit" class="secondary">${escapeHtml(t('manage.users.show'))}</button></form>
${step(view.page - 1, 'prev', 'manage.users.previous', '‹')}${step(view.page + 1, 'next', 'manage.users.next', '›')}
</nav>`

    const content = `<div class="heading"><h1>${escapeHtml(t('manage.users.title'))}</h1>${link(withView(`${USERS_PATH}/new`, view), t('manage.users.new'), 'button')}</div>
<div class="results">
${filters}
<div class="scroll"><table class="users">
<colgroup>${COLUMNS.map(({ key }) => `<col class="${key}">`).join('')}</colgroup>
<thead><tr>${head}</tr></thead>
<tbody>
${items.length ? rows : empty}
</tbody></table></div>
${items.length ? pagination : ''}
</div>
${script.tag}`

    script.allow(reply)
    return reply.type('text/html').send(page(request, reply, session, 'users', t('manage.users.title'), content))
  })
}
