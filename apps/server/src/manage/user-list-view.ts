import { MANAGE_PATH } from './constants.js'

/**
 * What the list of users shows: the search and the filters, the order, and the page. All of it is in the address of
 * the list, so a view can be bookmarked or sent to a colleague, and the pages of a user carry it along, so that the
 * way back leads to the list as it was left.
 */

export const USERS_PATH = `${MANAGE_PATH}/users`
export const STATUSES = ['created', 'active', 'locked', 'deactivated'] as const
/** How many users a page of the list can hold. The first is what a list shows that was not told. */
export const PAGE_SIZES = [10, 25, 50, 100] as const
/** What the list can be sorted by. `name` is how a list is sorted that was not told. */
export const SORTS = ['name', 'email', 'status', 'lastSignIn'] as const
/** How a claim narrows the list: the person has it, does not have it, or has it with exactly this value. */
export const CLAIM_MODES = ['set', 'notSet', 'equals'] as const
/** What a search may be long: more is not a name, an e-mail address or a claim value. */
export const MAX_SEARCH = 200

const CLAIM_KEY = /^[a-z][a-z0-9_]{0,62}$/
const MAX_PAGE = 1_000_000

export interface ListView {
  search: string
  status: (typeof STATUSES)[number] | ''
  /** The claim type the list is narrowed by, or empty. */
  claimType: string
  claimMode: (typeof CLAIM_MODES)[number]
  /** The value for `equals`; empty for the other conditions. */
  claimValue: string
  sort: (typeof SORTS)[number]
  descending: boolean
  size: number
  /** The first page is 1. */
  page: number
}

const among = <T extends string>(choices: readonly T[], value: unknown): T | undefined => choices.find((choice) => choice === value)
const textOf = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, MAX_SEARCH) : '')

/**
 * The view an address asks for. Whatever the address says that the list does not know is left out, and never fails:
 * an address can be old, cut off or made up.
 */
export const listViewFrom = (query: unknown): ListView => {
  const q = (query ?? {}) as Record<string, unknown>
  const claimType = typeof q.claimType === 'string' && CLAIM_KEY.test(q.claimType) ? q.claimType : ''
  const value = claimType ? textOf(q.claimValue) : ''
  // An address without a condition is one from before there were conditions, where a value meant "equals", or the
  // form of a page without script, which sends the value whatever the condition is.
  const claimMode = (claimType && among(CLAIM_MODES, q.claimMode)) || (value ? 'equals' : 'set')
  const page = Number(q.page)
  return {
    search: textOf(q.search),
    status: among(STATUSES, q.status) ?? '',
    claimType,
    claimMode,
    claimValue: claimMode === 'equals' ? value : '',
    sort: among(SORTS, q.sort) ?? 'name',
    descending: q.dir === 'desc',
    size: PAGE_SIZES.find((size) => String(size) === q.size) ?? PAGE_SIZES[0],
    page: Number.isSafeInteger(page) && page >= 1 ? Math.min(page, MAX_PAGE) : 1,
  }
}

/** The view as the fields of an address, in a fixed order and without what a list shows anyway. */
export const listFields = (view: ListView) =>
  (
    [
      ['search', view.search],
      ['status', view.status],
      ['claimType', view.claimType],
      ['claimMode', view.claimType ? view.claimMode : ''],
      ['claimValue', view.claimValue],
      ['sort', view.sort === 'name' ? '' : view.sort],
      ['dir', view.descending ? 'desc' : ''],
      ['size', view.size === PAGE_SIZES[0] ? '' : String(view.size)],
      ['page', view.page > 1 ? String(view.page) : ''],
    ] satisfies [string, string][]
  ).filter(([, value]) => value)

/** An address below the list with the view in it: the list itself, or a page that carries the view along. */
export const withView = (path: string, view: ListView) => {
  const query = new URLSearchParams(listFields(view)).toString()
  return query ? `${path}?${query}` : path
}

/**
 * An address that carries along the view the request came with. The view is read and written again, never copied:
 * what comes out is an address of pforte's own pages whatever the request said.
 */
export const withList = (path: string, query: unknown) => withView(path, listViewFrom(query))

/** The way back from a user to the list as it was left, at the row of that user. */
export const backToList = (query: unknown, userId?: string) => `${withList(USERS_PATH, query)}${userId ? `#user-${userId}` : ''}`

/** Whether the request came from a list that was narrowed, sorted or paged: the way back then does not lead to "all users". */
export const cameFromView = (query: unknown) => listFields(listViewFrom(query)).length > 0
