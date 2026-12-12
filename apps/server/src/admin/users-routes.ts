import type { Database } from '@progwise/pforte-db'
import {
  createUser,
  type DatabaseOrTransaction,
  deleteUser,
  findUserByEmailForChange,
  findUserById,
  getClaimsOfUsers,
  getUserClaims,
  listUsers,
  listUsersPage,
  removePicture,
  type RequestContext,
  setUserClaims,
  updateUser,
  USER_SORTS,
} from '@progwise/pforte-db/admin'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { type AdminAuth, hasScope } from './auth.js'
import { answeringAdminErrors } from './admin-errors.js'
import { claimValues } from './claims-routes.js'
import { isUniqueViolation } from './db-errors.js'
import type { ClientLogouts } from '../oidc/client-logouts.js'
import { problem, problemSchema } from './problem.js'
import { pictureUrl } from '../pictures/address.js'

const USER_STATUSES = ['created', 'active', 'locked', 'deactivated'] as const

const email = z.email().transform((value) => value.trim().toLowerCase())
const phone = z.string().regex(/^\+[1-9]\d{6,14}$/, 'Use the E.164 format, e.g. +4915112345678')
const language = z.string().regex(/^[a-z]{2,3}$/, 'Use a language code such as de or en')
const name = z.string().trim().min(1).max(200)

export const userSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string().nullable(),
  phoneVerifiedAt: z.string().nullable(),
  phoneSetByUserAt: z
    .string()
    .nullable()
    .describe('When the person chose the phone number themselves, on the account pages. From then on `PUT /users/by-email/{email}` leaves the number alone.'),
  picture: z
    .string()
    .nullable()
    .describe('The address of the picture the person gave themselves on the account pages, as applications get it in the claim `picture`. It is served without a sign-in and changes with every new picture.'),
  language: z.string(),
  languageSetByUserAt: z
    .string()
    .nullable()
    .describe('When the person chose the language themselves, on the account pages. From then on `PUT /users/by-email/{email}` leaves the language alone.'),
  status: z.enum(USER_STATUSES),
  lockedAt: z.string().nullable().describe('Since when the user is locked. `null` for a user who is not locked.'),
  lockedBy: z
    .object({
      type: z.enum(['user', 'client', 'system']).describe('`client`: an application that calls this API. `user`: a person, in the administration. `system`: pforte itself.'),
      id: z.string().nullable().describe('The `client_id` of the application, or the id of the person. `null` for `system`.'),
    })
    .nullable()
    .describe(
      'Who locked the user, as the audit log names an actor. An application that locks and unlocks users, such as a sync, ' +
        'compares `id` with its own `client_id` and unlocks only what it locked itself. `null` for a user who is not locked, and ' +
        'for a lock that is older than this field and that the audit log does not know: read that as "not mine". It is the ' +
        'lock that holds now; the history is in the audit log.',
    ),
  isAdmin: z.boolean(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

type UserRow = NonNullable<Awaited<ReturnType<typeof findUserById>>>

/** The API's view of a user. Password hash, activation token and failed-login state stay inside. */
export const toUserDto = (user: UserRow, issuer: string): z.infer<typeof userSchema> => ({
  id: user.id,
  email: user.email,
  firstName: user.firstName,
  lastName: user.lastName,
  phone: user.phone,
  phoneVerifiedAt: user.phoneVerifiedAt?.toISOString() ?? null,
  phoneSetByUserAt: user.phoneSetByUserAt?.toISOString() ?? null,
  picture: user.pictureKey ? pictureUrl(issuer, user.pictureKey) : null,
  language: user.language,
  languageSetByUserAt: user.languageSetByUserAt?.toISOString() ?? null,
  status: user.status,
  // Only of a user who is locked, whatever the row still says: a status that was set some other way leaves no lock behind.
  lockedAt: user.status === 'locked' ? (user.lockedAt?.toISOString() ?? null) : null,
  lockedBy: user.status === 'locked' && user.lockedByType ? { type: user.lockedByType, id: user.lockedById } : null,
  isAdmin: user.isAdmin,
  lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
  createdAt: user.createdAt.toISOString(),
  updatedAt: user.updatedAt.toISOString(),
})

export const requestContext = (request: FastifyRequest): RequestContext => ({
  // What a person changes is recorded under their name, not under the administration UI.
  actor: request.admin?.kind === 'user' ? { type: 'user', id: request.admin.user?.id } : { type: 'client', id: request.admin?.clientId },
  ip: request.ip,
  userAgent: request.headers['user-agent'],
})

const ERROR_RESPONSES = { 400: problemSchema, 401: problemSchema, 403: problemSchema, 404: problemSchema, 409: problemSchema }

const dryRunChanges = z.object({
  profile: z.record(z.string(), z.object({ from: z.unknown(), to: z.unknown() })),
  claims: z.record(z.string(), z.object({ from: z.array(z.string()), to: z.array(z.string()) })),
})

/** Thrown inside a transaction to take a dry run back, carrying what would have happened. */
class DryRunRollback extends Error {
  constructor(readonly result: { outcome: 'created' | 'updated' | 'unchanged'; changes: z.infer<typeof dryRunChanges> }) {
    super('dry run')
  }
}

export const usersRoutes =
  ({ db, auth, clientLogouts, issuer }: { db: Database; auth: AdminAuth; /** Tells the applications of a deleted user. */ clientLogouts: ClientLogouts; /** The public address of pforte, for the address of a picture. */ issuer: string }) =>
  async (instance: FastifyInstance) => {
    const app = instance.withTypeProvider<ZodTypeProvider>()
    const onRequest = auth.require('directory', 'admin')

    const notFound = (reply: Parameters<typeof problem>[0]) => problem(reply, 404, 'Not found', 'There is no such user.')
    const conflict = (reply: Parameters<typeof problem>[0]) =>
      problem(reply, 409, 'Conflict', 'A user with this e-mail address already exists.')
    const adminOnly = (reply: Parameters<typeof problem>[0]) =>
      problem(reply, 403, 'Forbidden', 'Only the admin scope may grant or remove administrator rights.')

    app.post(
      '/users',
      {
        onRequest,
        schema: {
          tags: ['Users'],
          summary: 'Create a user',
          description:
            'The user starts in the status `created`. With `claims`, the user gets the values given for these claim types (see ' +
            'PUT /users/{id}/claims), in the same transaction: if a claim is invalid, the user is not created either. The `directory` ' +
            'scope is enough for a user with claims; only `isAdmin` needs the `admin` scope.',
          body: z.object({
            email,
            firstName: name,
            lastName: name,
            phone: phone.optional(),
            language: language.optional(),
            isAdmin: z.boolean().optional(),
            claims: claimValues.optional(),
          }),
          response: { 201: userSchema, ...ERROR_RESPONSES },
        },
      },
      async (request, reply) => {
        if (request.body.isAdmin !== undefined && !hasScope(request, 'admin')) return adminOnly(reply)
        const { claims, ...profile } = request.body
        try {
          const user = await db.transaction(async (tx) => {
            const context = requestContext(request)
            const created = await createUser(tx, context, profile)
            if (claims) await setUserClaims(tx, context, created, claims)
            return created
          })
          return reply.code(201).header('Location', `/admin/users/${user.id}`).send(toUserDto(user, issuer))
        } catch (error) {
          if (isUniqueViolation(error)) return conflict(reply)
          throw error
        }
      },
    )

    app.get(
      '/users',
      {
        onRequest,
        schema: {
          tags: ['Users'],
          summary: 'List users',
          description:
            'There are two ways to page. To read everybody, as a sync does: users come in the order of their ids, which grow with ' +
            'the time they were created, and `nextCursor` of one answer is the `cursor` of the next call, which goes on strictly ' +
            'after that id. Nobody comes twice, and a change to a user moves nobody. A user who is created while the list is ' +
            'read comes on a later page as a rule, but not always: one whose creation was still under way when a user created ' +
            'after them was read lies before the cursor and is not seen by this reading. Whoever must not miss anybody reads ' +
            'the list again.\n\n' +
            'To look through the users, as the administration does: give `page` (1 is the first), and `sort` and `order` if the ' +
            'order should not be by name. The answer then has `total`, the number of users the filters match, and no ' +
            '`nextCursor`. Filters and order apply to all users before the page is cut out. Names and addresses are ordered ' +
            'without regard to upper and lower case, `status` in the order created, active, locked, deactivated, and with ' +
            '`lastLoginAt` somebody who never signed in comes before everybody who did. A page past the last is empty. ' +
            '`cursor` cannot be combined with `page`, `sort` or `order`.\n\n' +
            'The filters work with both and have to hold together: `search` finds a part of the name or the e-mail address, ' +
            '`claim=<type>:<value>` the users who have this value, `claimSet=<type>` those who have any value of the claim type ' +
            'and `claimNotSet=<type>` those who have none.\n\n' +
            'With `include=claims` every user of the answer has `claims`: the values by claim type, as GET /users/{id}/claims ' +
            'answers with them, and `{}` for a user without any. It works with both ways of paging and with every filter, and ' +
            'saves a caller that has to know who carries which value, such as a sync, the request per user. The users of ' +
            'an answer and their claims are read as of one moment: a change that is made meanwhile is in the answer whole or ' +
            'not at all. Without it the answer has no `claims`.',
          querystring: z
            .object({
              search: z.string().trim().min(1).max(200).optional(),
              status: z.enum(USER_STATUSES).optional(),
              claim: z
                .string()
                .regex(/^[^:]+:.+$/, 'Use claim=<type>:<value>, e.g. partner_no:00892')
                .max(300)
                .optional(),
              claimSet: z.string().min(1).max(100).optional(),
              claimNotSet: z.string().min(1).max(100).optional(),
              cursor: z.uuid().optional(),
              page: z.coerce.number().int().min(1).max(1_000_000).optional(),
              sort: z.enum(USER_SORTS).optional(),
              order: z.enum(['asc', 'desc']).optional(),
              limit: z.coerce.number().int().min(1).max(200).default(50),
              include: z.enum(['claims']).optional().describe('`claims`: every user of the answer comes with their claims.'),
            })
            .refine((query) => !query.cursor || (query.page === undefined && !query.sort && !query.order), 'Use either cursor, or page with sort and order'),
          response: {
            200: z.object({
              items: z.array(
                userSchema.extend({
                  claims: claimValues.optional().describe('Only with `include=claims`: the values the user has, by claim type. `{}` for a user without any.'),
                }),
              ),
              nextCursor: z.uuid().optional().describe('Paging with `cursor`: where the next page begins. Missing on the last page.'),
              total: z.number().int().optional().describe('Paging with `page`: how many users the filters match in all.'),
            }),
            ...ERROR_RESPONSES,
          },
        },
      },
      async (request) => {
        const { search, status, claim, claimSet, claimNotSet, cursor, page, sort, order, limit, include } = request.query
        const separator = claim?.indexOf(':') ?? -1
        const filters = { search, status, claim: claim ? { type: claim.slice(0, separator), value: claim.slice(separator + 1) } : undefined, claimSet, claimNotSet }
        const read = async (source: DatabaseOrTransaction) => {
          // The claims of a page in one read, whatever its size, and only for a caller that asked for them.
          const answered = async (users: UserRow[]) => {
            if (include !== 'claims') return users.map((user) => toUserDto(user, issuer))
            const claims = await getClaimsOfUsers(source, users.map((user) => user.id))
            return users.map((user) => ({ ...toUserDto(user, issuer), claims: claims.get(user.id) }))
          }
          if (page !== undefined || sort || order) {
            const { items, total } = await listUsersPage(source, { ...filters, sort, descending: order === 'desc', page: page ?? 1, limit })
            return { items: await answered(items), total }
          }
          const { items, nextCursor } = await listUsers(source, { ...filters, after: cursor, limit })
          return { items: await answered(items), nextCursor }
        }
        // Users and claims are two reads. Without one moment for both, a change that is committed between them would be
        // answered half: the user from before it and the claims from after, a state that never was. A sync that filters
        // by a claim would get somebody the filter chose with the claim already gone.
        return include === 'claims' ? db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' }) : read(db)
      },
    )

    app.get(
      '/users/:id',
      {
        onRequest,
        schema: {
          tags: ['Users'],
          summary: 'Get a user',
          params: z.object({ id: z.uuid() }),
          response: { 200: userSchema, ...ERROR_RESPONSES },
        },
      },
      async (request, reply) => {
        const user = await findUserById(db, request.params.id)
        return user ? toUserDto(user, issuer) : notFound(reply)
      },
    )

    app.patch(
      '/users/:id',
      {
        onRequest,
        schema: {
          tags: ['Users'],
          summary: 'Change a user',
          description:
            'Only the fields given are changed. Nothing is written when nothing differs. A new `phone` is stored as not confirmed, also ' +
            'for a person who chose their number themselves (`phoneSetByUserAt`): this is how an administrator corrects one.\n\n' +
            'With `claims`, replaces the values of exactly the claim types given (see PUT /users/{id}/claims): a type that is not ' +
            'mentioned keeps its values, an empty list removes them. Profile and claims are changed in one transaction: if a claim is ' +
            'invalid, the profile is not changed either. The `directory` scope is enough for the claims; only `isAdmin` needs the ' +
            '`admin` scope.',
          params: z.object({ id: z.uuid() }),
          body: z
            .object({
              email: email.optional(),
              firstName: name.optional(),
              lastName: name.optional(),
              phone: phone.nullable().optional(),
              language: language.optional(),
              isAdmin: z.boolean().optional(),
              claims: claimValues.optional(),
            })
            .refine((body) => Object.keys(body).length > 0, 'Give at least one field to change'),
          response: { 200: userSchema, ...ERROR_RESPONSES },
        },
      },
      async (request, reply) => {
        if (request.body.isAdmin !== undefined && !hasScope(request, 'admin')) return adminOnly(reply)
        const { claims, ...profile } = request.body
        try {
          const result = await db.transaction(async (tx) => {
            const context = requestContext(request)
            const user = await findUserById(tx, request.params.id)
            if (!user) return undefined
            const updated = await updateUser(tx, context, user, profile)
            if (claims) await setUserClaims(tx, context, updated.user, claims)
            return updated
          })
          return result ? toUserDto(result.user, issuer) : notFound(reply)
        } catch (error) {
          if (isUniqueViolation(error)) return conflict(reply)
          throw error
        }
      },
    )

    app.delete(
      '/users/:id',
      {
        onRequest,
        schema: {
          tags: ['Users'],
          summary: 'Delete a user',
          description: 'Removes the user, their claims and devices, ends their sessions and tells their applications (back-channel logout). The audit log keeps who they were.',
          params: z.object({ id: z.uuid() }),
          response: { 204: z.null(), ...ERROR_RESPONSES },
        },
      },
      async (request, reply) => {
        const deleted = await db.transaction(async (tx) => {
          const user = await findUserById(tx, request.params.id)
          return user ? { user, ...(await deleteUser(tx, requestContext(request), user)) } : undefined
        })
        if (!deleted) return notFound(reply)
        clientLogouts.send(deleted.user, deleted.logouts)
        return reply.code(204).send(null)
      },
    )

    app.delete(
      '/users/:id/picture',
      {
        onRequest,
        schema: {
          tags: ['Users'],
          summary: 'Remove the picture of a user',
          description:
            'For the picture that should not be there. Its address answers nothing any more, and applications get no `picture` from the ' +
            'next sign-in on; one that has kept a copy shows it until it asks again. There is no call that sets a picture: a person ' +
            'gives themselves one on the account pages, and can do so again after this.',
          params: z.object({ id: z.uuid() }),
          response: { 204: z.null(), ...ERROR_RESPONSES },
        },
      },
      async (request, reply) => {
        if (!(await findUserById(db, request.params.id))) return notFound(reply)
        const removed = await removePicture(db, requestContext(request), request.params.id)
        return removed ? reply.code(204).send(null) : problem(reply, 404, 'Not found', 'The user has no picture.')
      },
    )

    app.put(
      '/users/by-email/:email',
      {
        onRequest,
        schema: {
          tags: ['Users'],
          summary: 'Create or update a user by e-mail',
          description:
            'Idempotent, so an hourly import can call it blindly. Updates names, phone and language; never the ' +
            'password, status or administrator rights. The `phone` of a person who chose their number themselves on the ' +
            'account pages (`phoneSetByUserAt`) is left as it is, whatever is given here: the number is theirs. The same holds ' +
            'for the `language` of a person who chose it themselves (`languageSetByUserAt`). With `claims`, replaces the values of exactly the claim types ' +
            'given (see PUT /users/{id}/claims). Writes nothing and says `unchanged` when nothing differs. ' +
            'Everything happens in one transaction: if a claim is invalid, the user is not created or changed either.\n\n' +
            'With `dryRun=true` the same checks and the same diff run, then everything is rolled back: nothing is ' +
            'written and no audit event is recorded. The answer says what would happen (`created`, `updated`, ' +
            '`unchanged`) and what would change, so a dry run cannot disagree with the real call.',
          params: z.object({ email }),
          querystring: z.object({ dryRun: z.enum(['true', 'false']).default('false') }),
          body: z.object({
            firstName: name,
            lastName: name,
            phone: phone.nullable().optional(),
            language: language.optional(),
            claims: claimValues.optional(),
          }),
          response: {
            200: z.union([
              z.object({ dryRun: z.literal(false), outcome: z.enum(['updated', 'unchanged']), user: userSchema, claims: claimValues }),
              z.object({ dryRun: z.literal(true), outcome: z.enum(['created', 'updated', 'unchanged']), changes: dryRunChanges }),
            ]),
            201: z.object({ dryRun: z.literal(false), outcome: z.literal('created'), user: userSchema, claims: claimValues }),
            ...ERROR_RESPONSES,
          },
        },
      },
      async (request, reply) => {
        const { email: address } = request.params
        const dryRun = request.query.dryRun === 'true'
        const { phone: wantedPhone, language: wantedLanguage, claims: wantedClaims, ...names } = request.body
        const profile = { ...names, ...(wantedPhone !== undefined && { phone: wantedPhone }), ...(wantedLanguage !== undefined && { language: wantedLanguage }) }

        const upsert = () =>
          db.transaction(async (tx) => {
            const context = requestContext(request)
            // Held from here on: whose the phone number and the language are, is decided below by what this row says,
            // and the person may be entering the code for a number of their own, or choosing their language, at this moment.
            const existing = await findUserByEmailForChange(tx, address)

            let user: UserRow
            let profileChanges: Record<string, { from: unknown; to: unknown }>
            if (existing) {
              // The number a person chose themselves is theirs, and so is the language. The source may still hold what
              // they had, and would put it back at every run.
              const result = await updateUser(tx, context, existing, {
                ...names,
                ...(existing.phoneSetByUserAt ? {} : { phone: profile.phone }),
                ...(existing.languageSetByUserAt ? {} : { language: profile.language }),
              })
              user = result.user
              profileChanges = result.changes
            } else {
              user = await createUser(tx, context, { email: address, ...profile, phone: profile.phone ?? undefined })
              profileChanges = Object.fromEntries(
                Object.entries({ email: address, ...profile }).map(([field, to]) => [field, { from: null, to }]),
              )
            }
            const claimsResult = wantedClaims
              ? await setUserClaims(tx, context, user, wantedClaims)
              : { changed: false, changes: {}, claims: await getUserClaims(tx, user.id) }

            const outcome = !existing
              ? ('created' as const)
              : Object.keys(profileChanges).length > 0 || claimsResult.changed
                ? ('updated' as const)
                : ('unchanged' as const)
            const result = { outcome, user, claims: claimsResult.claims, changes: { profile: profileChanges, claims: claimsResult.changes } }

            // A dry run did all the work, with all the checks, and now takes it back.
            if (dryRun) throw new DryRunRollback(result)
            return result
          })

        return answeringAdminErrors(reply, async () => {
          let result
          try {
            try {
              result = await upsert()
            } catch (error) {
              // Two imports creating the same user at once: the loser finds it on the second try.
              if (!isUniqueViolation(error)) throw error
              result = await upsert()
            }
          } catch (error) {
            if (error instanceof DryRunRollback) {
              return reply.send({ dryRun: true, outcome: error.result.outcome, changes: error.result.changes } as never)
            }
            throw error
          }

          const body = { dryRun: false, outcome: result.outcome, user: toUserDto(result.user, issuer), claims: result.claims }
          return result.outcome === 'created' ? reply.code(201).send(body as never) : reply.send(body as never)
        })
      },
    )
  }
