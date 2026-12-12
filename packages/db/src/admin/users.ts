import { and, asc, count, desc, eq, exists, gt, ilike, not, or, sql } from 'drizzle-orm'
import { type AuditEventInput, type DatabaseOrTransaction, recordAuditEvent } from '../audit.js'
import { withdrawCodeUnlessHeld } from '../codes.js'
import { userClaims, users } from '../schema/index.js'
import { assertAdminStays } from './admins.js'
import { endUserSessions } from './lifecycle.js'

type UserRow = typeof users.$inferSelect

/** The fields an administrator may set. Passwords, status and tokens are managed elsewhere. */
export interface UserProfile {
  email: string
  firstName: string
  lastName: string
  phone: string | null
  language: string
  isAdmin: boolean
}

export const findUserById = async (db: DatabaseOrTransaction, id: string) => {
  const [user] = await db.select().from(users).where(eq(users.id, id))
  return user
}

export const findUserByEmail = async (db: DatabaseOrTransaction, email: string) => {
  const [user] = await db.select().from(users).where(eq(users.email, email))
  return user
}

/**
 * The user with this address, with their row held until the transaction ends. For a change that is decided by
 * what the row says: whatever else changes the person has finished before this read, or waits for this
 * transaction. Without it the decision could be made on a row that is no longer true when it is written, such as
 * a number the person made their own in between (`changePhone`).
 *
 * `no key update`, as `confirmPhone` takes it and for the reason given there: a new code refers to the row and
 * must not wait for it.
 */
export const findUserByEmailForChange = async (tx: DatabaseOrTransaction, email: string) => {
  const [user] = await tx.select().from(users).where(eq(users.email, email)).for('no key update')
  return user
}

/** What narrows a list of users. Everything given has to hold. */
export interface UserFilters {
  /** Matches e-mail, first name or last name, case-insensitively. */
  search?: string
  status?: UserRow['status']
  /** Only users holding this claim value. */
  claim?: { type: string; value: string }
  /** Only users holding a value of this claim type, whatever it is. */
  claimSet?: string
  /** Only users holding no value of this claim type. */
  claimNotSet?: string
}

export interface ListUsersOptions extends UserFilters {
  /**
   * Keyset paging: only users whose id comes after this one. Ids are time-ordered, so nobody comes twice and users who
   * are added come later, except one whose insert was not committed yet when a later id was read as the cursor.
   */
  after?: string
  limit: number
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`)

const userFilters = (db: DatabaseOrTransaction, filters: UserFilters) => {
  const holds = (type: string, value?: string) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(userClaims)
        .where(and(eq(userClaims.userId, users.id), eq(userClaims.claimTypeKey, type), value === undefined ? undefined : eq(userClaims.value, value))),
    )
  return [
    filters.status ? eq(users.status, filters.status) : undefined,
    filters.search
      ? or(
          ilike(users.email, `%${escapeLike(filters.search)}%`),
          ilike(users.firstName, `%${escapeLike(filters.search)}%`),
          ilike(users.lastName, `%${escapeLike(filters.search)}%`),
        )
      : undefined,
    filters.claim ? holds(filters.claim.type, filters.claim.value) : undefined,
    filters.claimSet ? holds(filters.claimSet) : undefined,
    filters.claimNotSet ? not(holds(filters.claimNotSet)) : undefined,
  ]
}

/** Everybody the filters match, in the order they were created: the way to read all users, page after page. */
export const listUsers = async (db: DatabaseOrTransaction, options: ListUsersOptions) => {
  // One row more than asked for tells whether another page follows.
  const rows = await db
    .select()
    .from(users)
    .where(and(options.after ? gt(users.id, options.after) : undefined, ...userFilters(db, options)))
    .orderBy(asc(users.id))
    .limit(options.limit + 1)

  const items = rows.slice(0, options.limit)
  return { items, nextCursor: rows.length > options.limit ? items.at(-1)?.id : undefined }
}

/** What a numbered page of users can be sorted by. */
export const USER_SORTS = ['name', 'email', 'status', 'lastLoginAt'] as const

export interface UserPageOptions extends UserFilters {
  sort?: (typeof USER_SORTS)[number]
  descending?: boolean
  /** The first page is 1. */
  page: number
  limit: number
}

/**
 * One numbered page of the users the filters match, and how many they match in all: what a person sees who looks
 * through a list. The filters and the order apply to everybody, and only then is the page cut out. Unlike
 * `listUsers`, a page is not stable while users are added or changed: someone can move from one page to the next
 * between two readings.
 *
 * Names and addresses are ordered without regard to upper and lower case, a status in the order of a user's life
 * (created, active, locked, deactivated), and somebody who never signed in comes before everybody who did. Users who
 * are equal in what is sorted by stay in the order they were created, so the pages do not overlap.
 */
export const listUsersPage = async (db: DatabaseOrTransaction, options: UserPageOptions) => {
  const direction = options.descending ? desc : asc
  const order = {
    name: [direction(sql`lower(${users.firstName})`), direction(sql`lower(${users.lastName})`)],
    email: [direction(sql`lower(${users.email})`)],
    status: [direction(users.status)],
    lastLoginAt: [options.descending ? sql`${users.lastLoginAt} desc nulls last` : sql`${users.lastLoginAt} asc nulls first`],
  }[options.sort ?? 'name']
  const where = and(...userFilters(db, options))

  const items = await db
    .select()
    .from(users)
    .where(where)
    .orderBy(...order, asc(users.id))
    .limit(options.limit)
    .offset((options.page - 1) * options.limit)
  const [counted] = await db.select({ total: count() }).from(users).where(where)
  return { items, total: counted!.total }
}

export interface Actor {
  type: 'client' | 'user' | 'system'
  id?: string
}

export interface RequestContext {
  actor: Actor
  ip?: string
  userAgent?: string
  /**
   * The person acts on their own account, on the account pages. The audit event then says `self: true`, so an
   * administrator can tell it from the same action done by the back office.
   */
  self?: boolean
}

const audit = (context: RequestContext, event: Pick<AuditEventInput, 'action' | 'target' | 'details'>) => ({
  ...event,
  actor: context.actor,
  ip: context.ip,
  userAgent: context.userAgent,
})

const PROFILE_FIELDS = ['email', 'firstName', 'lastName', 'phone', 'language', 'isAdmin'] as const

/** What differs between a user and the wanted profile, as `{ field: { from, to } }`. */
export const profileChanges = (user: UserRow, wanted: Partial<UserProfile>) => {
  const changes: Record<string, { from: unknown; to: unknown }> = {}
  for (const field of PROFILE_FIELDS) {
    const to = wanted[field]
    if (to !== undefined && to !== user[field]) {
      changes[field] = { from: user[field], to }
    }
  }
  return changes
}

/** Creates a user in status `created`. Run inside a transaction, together with its audit event. */
export const createUser = async (
  tx: DatabaseOrTransaction,
  context: RequestContext,
  profile: Pick<UserProfile, 'email' | 'firstName' | 'lastName'> & Partial<UserProfile>,
) => {
  const [user] = await tx.insert(users).values(profile).returning()
  await recordAuditEvent(
    tx,
    audit(context, {
      action: 'user.create',
      target: { type: 'user', id: user!.id },
      details: { email: user!.email, firstName: user!.firstName, lastName: user!.lastName },
    }),
  )
  return user!
}

/** Applies a profile change. Returns the user unchanged, and writes nothing, when nothing differs. */
export const updateUser = async (
  tx: DatabaseOrTransaction,
  context: RequestContext,
  user: UserRow,
  wanted: Partial<UserProfile>,
) => {
  const changes = profileChanges(user, wanted)
  if (Object.keys(changes).length === 0) {
    return { user, changed: false as const, changes }
  }

  if (changes.isAdmin && changes.isAdmin.to === false) await assertAdminStays(tx, context, user, 'take the admin right from')
  const values: Record<string, unknown> = Object.fromEntries(Object.entries(changes).map(([field, { to }]) => [field, to]))
  // A confirmation belongs to the address or number that was confirmed, not to the user.
  if (changes.phone) values.phoneVerifiedAt = null
  if (changes.email) values.emailVerifiedAt = null
  const [updated] = await tx.update(users).set(values).where(eq(users.id, user.id)).returning()
  // A code that is out to confirm the old number is bound to it and confirms nothing any more. It is ended, so
  // that the pages offer to send one to the new number instead of asking for it. After the user's row is held,
  // which is the order `confirmPhone` takes the two in.
  if (changes.phone) await withdrawCodeUnlessHeld(tx, { userId: user.id, purpose: 'activation' })
  await recordAuditEvent(
    tx,
    audit(context, {
      action: 'user.update',
      target: { type: 'user', id: user.id },
      details: { email: updated!.email, changes },
    }),
  )
  return { user: updated!, changed: true as const, changes }
}

/**
 * Deletes a user and everything that hangs on them, including sessions and tokens. The audit event keeps who they were.
 * Returns the logouts to send to the applications they were signed in to.
 */
export const deleteUser = async (tx: DatabaseOrTransaction, context: RequestContext, user: UserRow) => {
  await assertAdminStays(tx, context, user, 'delete')
  const { sessionsEnded, clientsToNotify, logouts } = await endUserSessions(tx, user.id)
  await recordAuditEvent(
    tx,
    audit(context, {
      action: 'user.delete',
      target: { type: 'user', id: user.id },
      details: { email: user.email, firstName: user.firstName, lastName: user.lastName, sessionsEnded, clientsToNotify },
    }),
  )
  await tx.delete(users).where(eq(users.id, user.id))
  return { logouts }
}
