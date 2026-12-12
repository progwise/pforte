import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Database } from '../index.js'
import { createTestDatabase, hasDatabase } from '../test/test-database.js'
import { currentCode, issueCode } from '../codes.js'
import {
  activateUser,
  changeLanguage,
  changePhone,
  confirmPhone,
  deactivateUser,
  endSessions,
  LifecycleError,
  type LifecycleAction,
  lockUser,
  requestActivationLink,
  requestPasswordReset,
  unlockUser,
} from './lifecycle.js'
import { createUser, deleteUser, findUserById, updateUser } from './users.js'

const context = { actor: { type: 'client' as const, id: 'tester' }, ip: '203.0.113.7', userAgent: 'vitest' }
const STATUSES = ['created', 'active', 'locked', 'deactivated'] as const

describe.skipIf(!hasDatabase)('user lifecycle', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>
  let counter = 0

  beforeAll(async () => {
    database = await createTestDatabase()
  })

  afterAll(async () => {
    await database?.drop()
  })

  const userIn = async (status: (typeof STATUSES)[number], { password = status !== 'created' } = {}) => {
    const created = await database.db.transaction((tx) =>
      createUser(tx, context, { email: `life${++counter}@example.com`, firstName: 'L', lastName: `${counter}` }),
    )
    await database.pool.query(`update users set status = $1, password_hash = $2 where id = $3`, [
      status,
      password ? 'hash' : null,
      created.id,
    ])
    return (await findUserById(database.db, created.id))!
  }
  const addSession = (accountId: string, id: string) =>
    database.pool.query(
      `insert into oidc_payloads (id, type, payload, account_id) values ($1, 1, '{}', $2)`,
      [id, accountId],
    )
  const sessionsOf = async (accountId: string) =>
    Number((await database.pool.query(`select count(*) from oidc_payloads where account_id = $1`, [accountId])).rows[0].count)
  const event = async (action: string, userId: string) =>
    (await database.pool.query(`select * from audit_events where action = $1 and target_id = $2`, [action, userId])).rows.at(-1)
  const run = (action: LifecycleAction, user: Awaited<ReturnType<typeof userIn>>) =>
    database.db.transaction(async (tx) => {
      switch (action) {
        case 'lock': return lockUser(tx, context, user)
        case 'unlock': return unlockUser(tx, context, user)
        case 'activate': return activateUser(tx, context, user)
        case 'deactivate': return deactivateUser(tx, context, user)
        case 'reset-password': return requestPasswordReset(tx, context, user)
        case 'end-sessions': return endSessions(tx, context, user)
      }
    })

  describe('transitions', () => {
    const allowed: Record<LifecycleAction, readonly string[]> = {
      lock: ['created', 'active'],
      unlock: ['locked', 'active'],
      activate: ['created', 'deactivated'],
      deactivate: ['created', 'active', 'locked'],
      'reset-password': ['active'],
      'end-sessions': ['created', 'active', 'locked', 'deactivated'],
    }
    const cases = (Object.keys(allowed) as LifecycleAction[]).flatMap((action) => STATUSES.map((status) => [action, status] as const))

    it.each(cases)('%s a user who is %s', async (action, status) => {
      const user = await userIn(status)

      if (allowed[action].includes(status)) {
        await expect(run(action, user)).resolves.toBeDefined()
      } else {
        await expect(run(action, user)).rejects.toBeInstanceOf(LifecycleError)
        // A refused action changes nothing.
        expect((await findUserById(database.db, user.id))!.status).toBe(status)
      }
    })

    it('names the states in which the action is possible', async () => {
      const user = await userIn('deactivated')

      await expect(run('unlock', user)).rejects.toThrow(/unlock a user who is deactivated.*locked, active/)
    })
  })

  describe('unlocking an active user', () => {
    it('changes nothing but is recorded, so an administrator can let someone in after too many mistakes', async () => {
      const user = await userIn('active')
      const unlocked = await run('unlock', user)

      expect(unlocked).toMatchObject({ id: user.id, status: 'active' })
      const { rows } = await database.pool.query(`select details from audit_events where action = 'user.unlock' and target_id = $1`, [user.id])
      expect(rows[0].details).toMatchObject({ from: 'active', to: 'active' })
    })
  })

  describe('locking and deactivating', () => {
    it('lock sets the status and time, and ends every session of that user only', async () => {
      const user = await userIn('active')
      const other = await userIn('active')
      await addSession(user.id, 'user-1')
      await addSession(user.id, 'user-2')
      await addSession(other.id, 'other-1')

      const { user: locked } = (await run('lock', user)) as Awaited<ReturnType<typeof lockUser>>

      expect(locked).toMatchObject({ status: 'locked' })
      expect(locked.lockedAt).toBeInstanceOf(Date)
      expect(await sessionsOf(user.id)).toBe(0)
      expect(await sessionsOf(other.id)).toBe(1)
      expect((await event('user.lock', user.id)).details).toMatchObject({ from: 'active', to: 'locked', sessionsEnded: 2 })
    })

    it('lock notes who locked: the application or the person of the request', async () => {
      const byClient = await userIn('active')
      const byPerson = await userIn('created')
      const admin = await userIn('active')

      const { user: first } = await database.db.transaction((tx) => lockUser(tx, context, byClient))
      const { user: second } = await database.db.transaction((tx) => lockUser(tx, { ...context, actor: { type: 'user', id: admin.id } }, byPerson))
      const { user: third } = await database.db.transaction(async (tx) => lockUser(tx, { actor: { type: 'system' } }, await userIn('active')))

      expect(first).toMatchObject({ status: 'locked', lockedByType: 'client', lockedById: 'tester' })
      expect(second).toMatchObject({ status: 'locked', lockedByType: 'user', lockedById: admin.id })
      expect(third).toMatchObject({ status: 'locked', lockedByType: 'system', lockedById: null })
      // The same actor the audit event names.
      expect(await event('user.lock', byPerson.id)).toMatchObject({ actor_type: 'user', actor_id: admin.id })
    })

    it('unlock forgets the lock with the status: its time and who set it', async () => {
      const user = await userIn('active')
      const { user: locked } = await database.db.transaction((tx) => lockUser(tx, context, user))

      const unlocked = await database.db.transaction((tx) => unlockUser(tx, { ...context, actor: { type: 'client', id: 'another' } }, locked))

      expect(unlocked).toMatchObject({ status: 'active', lockedAt: null, lockedByType: null, lockedById: null })
    })

    describe('unlock of the caller\'s own lock only', () => {
      const sync = { ...context, actor: { type: 'client' as const, id: 'sync' } }
      const admin = { ...context, actor: { type: 'user' as const, id: 'an-administrator' } }
      const lock = (who: typeof sync | typeof admin, user: Awaited<ReturnType<typeof userIn>>) => database.db.transaction(async (tx) => (await lockUser(tx, who, user)).user)
      const unlock = (who: typeof sync | typeof admin, user: Awaited<ReturnType<typeof userIn>>, ownLockAt?: Date) => database.db.transaction((tx) => unlockUser(tx, who, user, { ownLockAt }))

      it('lifts the lock the caller set, named by its time', async () => {
        const locked = await lock(sync, await userIn('active'))

        expect(await unlock(sync, locked, locked.lockedAt!)).toMatchObject({ status: 'active', lockedAt: null, lockedByType: null })
      })

      it('refuses a lock somebody else set, and one of the same kind of actor with another id', async () => {
        const byAdmin = await lock(admin, await userIn('active'))
        const byOther = await lock({ ...context, actor: { type: 'client', id: 'another-sync' } }, await userIn('active'))

        await expect(unlock(sync, byAdmin, byAdmin.lockedAt!)).rejects.toThrow(/not locked by you/)
        await expect(unlock(sync, byOther, byOther.lockedAt!)).rejects.toThrow(LifecycleError)
        expect(await findUserById(database.db, byAdmin.id)).toMatchObject({ status: 'locked', lockedByType: 'user', lockedById: 'an-administrator' })
      })

      it('refuses the lock that replaced the one the caller saw, an administrator\'s and its own', async () => {
        const seen = await lock(sync, await userIn('active'))
        const replaced = await lock(admin, await unlock(admin, seen))
        await expect(unlock(sync, replaced, seen.lockedAt!)).rejects.toThrow(/not locked by you/)

        const again = await lock(sync, await unlock(admin, replaced))
        expect(again.lockedAt!.getTime()).not.toBe(seen.lockedAt!.getTime())
        await expect(unlock(sync, again, seen.lockedAt!)).rejects.toThrow(/not locked by you/)
        expect(await findUserById(database.db, seen.id)).toMatchObject({ status: 'locked', lockedById: 'sync' })
        expect(await event('user.unlock', seen.id)).toMatchObject({ actor_id: 'an-administrator' })
      })

      it('refuses a user who is not locked, where an unlock without the condition changes nothing and is recorded', async () => {
        const active = await userIn('active')

        await expect(unlock(sync, active, new Date())).rejects.toThrow(/not locked by you/)
        expect(await event('user.unlock', active.id)).toBeUndefined()
        expect(await unlock(sync, active)).toMatchObject({ status: 'active' })
      })
    })

    it('a lock that follows another is the lock of whoever set it last', async () => {
      const user = await userIn('active')
      const { user: bySync } = await database.db.transaction((tx) => lockUser(tx, { ...context, actor: { type: 'client', id: 'sync' } }, user))
      const unlocked = await database.db.transaction((tx) => unlockUser(tx, context, bySync))

      const { user: byHand } = await database.db.transaction((tx) => lockUser(tx, { ...context, actor: { type: 'user', id: 'an-administrator' } }, unlocked))

      expect(byHand).toMatchObject({ lockedByType: 'user', lockedById: 'an-administrator' })
    })

    it('deactivate ends a lock: the way back is to activate, and nobody is locked after that', async () => {
      const user = await userIn('active')
      const { user: locked } = await database.db.transaction((tx) => lockUser(tx, context, user))

      const { user: deactivated } = (await run('deactivate', locked)) as Awaited<ReturnType<typeof deactivateUser>>

      expect(deactivated).toMatchObject({ status: 'deactivated', lockedAt: null, lockedByType: null, lockedById: null })
    })

    it('deactivate ends sessions and kills a pending activation link', async () => {
      const user = await userIn('created')
      await run('activate', user)
      await addSession(user.id, 'deact-1')

      const { user: deactivated } = (await run('deactivate', (await findUserById(database.db, user.id))!)) as Awaited<ReturnType<typeof deactivateUser>>

      expect(deactivated.status).toBe('deactivated')
      expect(deactivated.activationTokenHash).toBeNull()
      expect(deactivated.activationExpiresAt).toBeNull()
      expect(await sessionsOf(user.id)).toBe(0)
    })

    it('unlock returns a user with a password to active, and one without to created', async () => {
      const withPassword = await userIn('locked', { password: true })
      const withoutPassword = await userIn('locked', { password: false })
      await database.pool.query(`update users set locked_at = now() where id = any($1)`, [[withPassword.id, withoutPassword.id]])

      const a = (await run('unlock', (await findUserById(database.db, withPassword.id))!)) as Awaited<ReturnType<typeof userIn>>
      const b = (await run('unlock', (await findUserById(database.db, withoutPassword.id))!)) as Awaited<ReturnType<typeof userIn>>

      expect(a).toMatchObject({ status: 'active', lockedAt: null })
      expect(b).toMatchObject({ status: 'created', lockedAt: null })
    })
  })

  describe('activation', () => {
    const hash = (token: string) => createHash('sha256').update(token).digest('hex')

    it('issues a one-time token, stores only its hash and keeps it out of the audit log', async () => {
      const user = await userIn('created')

      const { user: updated, activation } = (await run('activate', user)) as Awaited<ReturnType<typeof activateUser>>

      expect(activation!.token.length).toBeGreaterThanOrEqual(43)
      expect(updated.status).toBe('created')
      expect(updated.activationTokenHash).toBe(hash(activation!.token))
      expect(updated.activationTokenHash).not.toContain(activation!.token)
      const days = (activation!.expiresAt.getTime() - Date.now()) / 86_400_000
      expect(days).toBeGreaterThan(6.9)
      expect(days).toBeLessThan(7.1)

      const logged = await event('user.activate', user.id)
      expect(JSON.stringify(logged)).not.toContain(activation!.token)
      expect(logged.details).toMatchObject({ linkSent: true })
    })

    it('makes the link work for as long as the caller says, also the one a person asks for themselves', async () => {
      const days = (expiresAt: Date) => (expiresAt.getTime() - Date.now()) / 86_400_000
      const user = await userIn('created')

      const invited = await database.db.transaction((tx) => activateUser(tx, context, user, { validityMs: 3 * 86_400_000 }))
      expect(days(invited.activation!.expiresAt)).toBeCloseTo(3, 2)
      expect(days((await findUserById(database.db, user.id))!.activationExpiresAt!)).toBeCloseTo(3, 2)

      const asked = await database.db.transaction((tx) => requestActivationLink(tx, context, invited.user, { validityMs: 86_400_000 }))
      expect(days(asked!.activation.expiresAt)).toBeCloseTo(1, 2)
      expect((await event('user.activation.request', user.id)).details).toMatchObject({ expiresAt: asked!.activation.expiresAt.toISOString() })
    })

    it('replaces the earlier link when activation is started again', async () => {
      const user = await userIn('created')
      const first = (await run('activate', user)) as Awaited<ReturnType<typeof activateUser>>

      const second = (await run('activate', first.user)) as Awaited<ReturnType<typeof activateUser>>

      expect(second.activation!.token).not.toBe(first.activation!.token)
      expect(second.user.activationTokenHash).not.toBe(first.user.activationTokenHash)
    })

    it('reactivates a deactivated user who has a password without sending a link', async () => {
      const user = await userIn('deactivated', { password: true })

      const result = (await run('activate', user)) as Awaited<ReturnType<typeof activateUser>>

      expect(result.user.status).toBe('active')
      expect(result.activation).toBeUndefined()
      expect((await event('user.activate', user.id)).details).toMatchObject({ from: 'deactivated', to: 'active', linkSent: false })
    })

    it('sends a link to a deactivated user who never had a password', async () => {
      const user = await userIn('deactivated', { password: false })

      const result = (await run('activate', user)) as Awaited<ReturnType<typeof activateUser>>

      expect(result.user.status).toBe('created')
      expect(result.activation).toBeDefined()
    })
  })

  describe('confirming the phone number', () => {
    const secrets = ['code-secret-code-secret-code-secret-code']
    const A = '+4915112345678'
    const B = '+4915187654321'
    const self = (userId: string) => ({ actor: { type: 'user' as const, id: userId }, ip: '203.0.113.7', userAgent: 'vitest', self: true })
    /** An active person with an unconfirmed number, and the code that was sent to it. */
    const waiting = async (phone = A) => {
      const user = await userIn('active')
      await database.pool.query(`update users set phone = $1, phone_verified_at = null where id = $2`, [phone, user.id])
      const { code } = await issueCode(database.db, { userId: user.id, channel: 'sms', purpose: 'activation', boundTo: phone }, { secrets })
      return { id: user.id, code }
    }
    const confirm = (userId: string, code: string) => confirmPhone(database.db, self(userId), { userId, code }, { secrets })
    const confirmedAt = async (userId: string) => (await findUserById(database.db, userId))!.phoneVerifiedAt

    it('confirms the number with the code that was sent to it, and records it as the person’s own doing', async () => {
      const { id, code } = await waiting()

      const confirmed = await confirm(id, `${code.slice(0, 3)} ${code.slice(3)}`)

      // What comes back is the row as this step wrote it.
      expect(confirmed).toMatchObject({ ok: true, user: { id, phone: A, phoneVerifiedAt: expect.any(Date) } })
      expect(await confirmedAt(id)).toEqual(confirmed?.ok ? confirmed.user.phoneVerifiedAt : undefined)
      expect(await event('user.phone.confirm', id)).toMatchObject({ actor_type: 'user', actor_id: id, details: { self: true } })
      // and once: there is nothing left to confirm
      await expect(confirm(id, code)).rejects.toThrow(/confirmed already/)
    })

    it('does not count what is no code at all as an attempt, and knows nobody under an unknown ID', async () => {
      const { id, code } = await waiting()

      for (const typed of ['', 'abc', '12345', '1234567']) expect(await confirm(id, typed)).toEqual({ ok: false, reason: 'malformed' })

      expect((await database.pool.query(`select attempts from otp_codes where user_id = $1`, [id])).rows[0].attempts).toBe(0)
      expect(await confirm(id, code)).toMatchObject({ ok: true })
      expect(await confirm('0190f6a8-0000-7000-8000-000000000000', code)).toBeUndefined()
    })

    it('waits for a lock of the person that is under way, and then confirms nothing: the code is not even looked at', async () => {
      const { id, code } = await waiting()
      const user = (await findUserById(database.db, id))!

      const { pending } = await database.db.transaction(async (tx) => {
        // An administrator has locked the person and not finished yet.
        await lockUser(tx, context, user)
        const pending = confirm(id, code)
        pending.catch(() => {})
        await new Promise((resolve) => setTimeout(resolve, 200))
        return { pending }
      })

      await expect(pending).rejects.toBeInstanceOf(LifecycleError)
      await expect(pending).rejects.toThrow(/user who is locked/)
      expect(await confirmedAt(id)).toBeNull()
      expect((await database.pool.query(`select attempts, consumed_at from otp_codes where user_id = $1`, [id])).rows[0]).toEqual({ attempts: 0, consumed_at: null })
      expect(await event('user.phone.confirm', id)).toBeUndefined()
    })

    it('refuses a wrong code, counts the attempt and records nothing', async () => {
      const { id, code } = await waiting()
      const wrong = code === '000000' ? '111111' : '000000'

      for (let attempt = 0; attempt < 5; attempt++) expect(await confirm(id, wrong)).toEqual({ ok: false, reason: 'wrong' })
      // The attempts were kept although nothing was confirmed: the right code is too late now.
      expect(await confirm(id, code)).toEqual({ ok: false, reason: 'exhausted' })

      expect(await confirmedAt(id)).toBeNull()
      expect(await event('user.phone.confirm', id)).toBeUndefined()
    })

    it('does not confirm another number than the one the code was sent to', async () => {
      const { id, code } = await waiting()
      // The number as a change leaves it that the code escaped: it was issued for the old number a moment after.
      await database.pool.query(`update users set phone = $1 where id = $2`, [B, id])

      expect(await confirm(id, code)).toEqual({ ok: false, reason: 'wrong' })

      expect(await confirmedAt(id)).toBeNull()
      expect(await event('user.phone.confirm', id)).toBeUndefined()
    })

    it('finds the code ended after a change of the number, and a new one confirms the new number', async () => {
      const { id, code } = await waiting()
      const user = (await findUserById(database.db, id))!
      await database.db.transaction((tx) => updateUser(tx, context, user, { phone: B }))

      expect(await currentCode(database.db, { userId: id, purpose: 'activation' })).toBeUndefined()
      expect(await confirm(id, code)).toEqual({ ok: false, reason: 'expired' })
      expect(await confirmedAt(id)).toBeNull()

      const later = new Date(Date.now() + 2 * 60 * 1000)
      const next = await issueCode(database.db, { userId: id, channel: 'sms', purpose: 'activation', boundTo: B }, { secrets, now: later })
      expect(await confirmPhone(database.db, self(id), { userId: id, code: next.code }, { secrets, now: later })).toMatchObject({ ok: true })
    })

    it('waits for a change of the number that is under way, and then refuses the code of the old one', async () => {
      const { id, code } = await waiting()
      const user = (await findUserById(database.db, id))!
      let answered = false

      const { pending } = await database.db.transaction(async (tx) => {
        // The back office has changed the number and not finished yet.
        await updateUser(tx, context, user, { phone: B })
        const pending = confirm(id, code).finally(() => (answered = true))
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(answered, 'the confirmation must wait for the change').toBe(false)
        // Wrapped, so that the change is finished here and not held until the confirmation has answered.
        return { pending }
      })

      // The change ended the code. Had it not, the code would be a wrong one for the new number.
      expect(await pending).toEqual({ ok: false, reason: 'expired' })
      const after = (await findUserById(database.db, id))!
      expect(after.phone).toBe(B)
      expect(after.phoneVerifiedAt).toBeNull()
    })

    it('is undone by a change of the number that comes right after it', async () => {
      const { id, code } = await waiting()
      const user = (await findUserById(database.db, id))!

      // The change was decided on the number as it was, while the code was being entered.
      expect(await confirm(id, code)).toMatchObject({ ok: true })
      await database.db.transaction((tx) => updateUser(tx, context, user, { phone: B }))

      const after = (await findUserById(database.db, id))!
      expect(after.phone).toBe(B)
      expect(after.phoneVerifiedAt).toBeNull()
    })

    it('does not stand in the way of a new code that is issued while it waits for the old one: neither request fails', async () => {
      const user = await userIn('active')
      await database.pool.query(`update users set phone = $1, phone_verified_at = null where id = $2`, [A, user.id])
      const start = new Date()
      const { code } = await issueCode(database.db, { userId: user.id, channel: 'sms', purpose: 'activation', boundTo: A }, { secrets, now: start })
      let confirming: Promise<unknown> = Promise.resolve()

      const reissued = await database.db.transaction(async (tx) => {
        // "Send a new code" has reached the old code and holds it ...
        await tx.execute(sql`select 1 from otp_codes where user_id = ${user.id} for update`)
        // ... when the code the person typed comes in: that holds the person's row and waits for the old code.
        confirming = confirmPhone(database.db, self(user.id), { userId: user.id, code }, { secrets, now: start })
        confirming.catch(() => {})
        await new Promise((resolve) => setTimeout(resolve, 300))
        // The new code is stored. It refers to the person's row, which must not make it wait for the confirmation.
        return issueCode(tx as unknown as Database, { userId: user.id, channel: 'sms', purpose: 'activation', boundTo: A }, { secrets, now: new Date(start.getTime() + 2 * 60 * 1000) })
      })

      expect(reissued.code).toMatch(/^\d{6}$/)
      // The code was valid when it was typed, so it counts.
      await expect(confirming).resolves.toMatchObject({ ok: true })
      expect(await confirmedAt(user.id)).toBeInstanceOf(Date)
    })

    it('has nothing to confirm for a person without a number, or with a confirmed one', async () => {
      const { id, code } = await waiting()
      await database.pool.query(`update users set phone_verified_at = now() where id = $1`, [id])
      await expect(confirm(id, code)).rejects.toThrow(/confirmed already/)
      await database.pool.query(`update users set phone = null, phone_verified_at = null where id = $1`, [id])
      await expect(confirm(id, code)).rejects.toThrow(/no phone number/)
      await database.pool.query(`update users set phone = $2, status = 'deactivated' where id = $1`, [id, A])
      await expect(confirm(id, code)).rejects.toThrow(/user who is deactivated/)
      expect((await database.pool.query(`select attempts from otp_codes where user_id = $1`, [id])).rows[0].attempts).toBe(0)
    })
  })

  describe('a person chooses their language', () => {
    const self = (userId: string) => ({ actor: { type: 'user' as const, id: userId }, ip: '203.0.113.7', userAgent: 'vitest', self: true })

    it('stores the language as the person\'s own and records what changed, as their own doing', async () => {
      const user = await userIn('active')
      const before = Date.now()

      const result = await changeLanguage(database.db, self(user.id), { userId: user.id, language: 'de' })

      expect(result).toMatchObject({ changed: true, user: { language: 'de' } })
      expect(result!.user.languageSetByUserAt!.getTime()).toBeGreaterThanOrEqual(before - 1000)
      const recorded = await event('user.language.change', user.id)
      expect(recorded).toMatchObject({ actor_type: 'user', actor_id: user.id })
      expect(recorded.details).toMatchObject({ self: true, changes: { language: { from: 'en', to: 'de' } } })
    })

    it('makes the language they have their own when they choose it, and does nothing when it is theirs already', async () => {
      const user = await userIn('active')

      const first = await changeLanguage(database.db, self(user.id), { userId: user.id, language: 'en' })
      expect(first).toMatchObject({ changed: true, user: { language: 'en' } })
      expect(first!.user.languageSetByUserAt).toBeInstanceOf(Date)

      const again = await changeLanguage(database.db, self(user.id), { userId: user.id, language: 'en' })
      expect(again).toMatchObject({ changed: false })
      expect(again!.user.languageSetByUserAt).toEqual(first!.user.languageSetByUserAt)
      expect((await database.pool.query(`select count(*) from audit_events where action = 'user.language.change' and target_id = $1`, [user.id])).rows[0].count).toBe('1')
    })

    it('knows nobody under an unknown id', async () => {
      const nobody = '0190f6a8-0000-7000-8000-000000000000'
      expect(await changeLanguage(database.db, self(nobody), { userId: nobody, language: 'de' })).toBeUndefined()
    })
  })

  describe('a person changes their phone number', () => {
    const secrets = ['code-secret-code-secret-code-secret-code']
    const A = '+4915112345678'
    const B = '+4915187654321'
    const self = (userId: string) => ({ actor: { type: 'user' as const, id: userId }, ip: '203.0.113.7', userAgent: 'vitest', self: true })
    /** An active person with the confirmed number A, who asked for B: the code that was sent to B. */
    const asked = async ({ phone = A as string | null, wanted = B } = {}) => {
      const user = await userIn('active')
      await database.pool.query(`update users set phone = $1, phone_verified_at = case when $1::text is null then null else now() - interval '1 day' end where id = $2`, [phone, user.id])
      const { code } = await issueCode(database.db, { userId: user.id, channel: 'sms', purpose: 'phone_change', boundTo: wanted }, { secrets })
      return { id: user.id, code }
    }
    const change = (userId: string, phone: string, code: string) => changePhone(database.db, self(userId), { userId, phone, code }, { secrets })
    const stored = async (userId: string) => (await findUserById(database.db, userId))!

    it('stores the number the code went to, confirmed and as the person’s own, and records what changed', async () => {
      const { id, code } = await asked()

      const changed = await change(id, B, `${code.slice(0, 3)} ${code.slice(3)}`)

      expect(changed).toMatchObject({ ok: true, user: { id, phone: B, phoneVerifiedAt: expect.any(Date), phoneSetByUserAt: expect.any(Date) } })
      const after = await stored(id)
      expect(after).toMatchObject({ phone: B, phoneVerifiedAt: changed?.ok ? changed.user.phoneVerifiedAt : undefined })
      expect(after.phoneSetByUserAt).toEqual(after.phoneVerifiedAt)
      expect(await event('user.phone.change', id)).toMatchObject({ actor_type: 'user', actor_id: id, details: { self: true, changes: { phone: { from: A, to: B } } } })
      // The code worked once.
      expect(await change(id, B, code)).toEqual({ ok: false, reason: 'none' })
    })

    it('gives a person without a number their first one', async () => {
      const { id, code } = await asked({ phone: null })

      expect(await change(id, B, code)).toMatchObject({ ok: true, user: { phone: B } })
      expect(await event('user.phone.change', id)).toMatchObject({ details: { changes: { phone: { from: null, to: B } } } })
    })

    it('makes no other number the person’s than the one the code was sent to', async () => {
      const { id, code } = await asked()

      expect(await change(id, '+4915100000001', code)).toEqual({ ok: false, reason: 'wrong' })
      expect(await change(id, A, code)).toEqual({ ok: false, reason: 'wrong' })

      expect(await stored(id)).toMatchObject({ phone: A, phoneSetByUserAt: null })
      expect(await event('user.phone.change', id)).toBeUndefined()
      // Each of the two was an attempt; the right number with the right code still counts.
      expect(await change(id, B, code)).toMatchObject({ ok: true })
    })

    it('does not take the code that confirms a number for one that changes it, nor the other way round', async () => {
      const user = await userIn('active')
      await database.pool.query(`update users set phone = $1, phone_verified_at = null where id = $2`, [A, user.id])
      const confirming = await issueCode(database.db, { userId: user.id, channel: 'sms', purpose: 'activation', boundTo: A }, { secrets })
      const changing = await issueCode(database.db, { userId: user.id, channel: 'sms', purpose: 'phone_change', boundTo: B }, { secrets })

      if (confirming.code !== changing.code) {
        expect(await change(user.id, A, confirming.code)).toEqual({ ok: false, reason: 'wrong' })
        expect(await confirmPhone(database.db, self(user.id), { userId: user.id, code: changing.code }, { secrets })).toEqual({ ok: false, reason: 'wrong' })
      }
      expect(await stored(user.id)).toMatchObject({ phone: A, phoneVerifiedAt: null, phoneSetByUserAt: null })
    })

    it('does not count what is no code at all as an attempt, and knows nobody under an unknown ID', async () => {
      const { id, code } = await asked()

      for (const typed of ['', 'abc', '12345', '1234567']) expect(await change(id, B, typed)).toEqual({ ok: false, reason: 'malformed' })

      expect((await database.pool.query(`select attempts from otp_codes where user_id = $1`, [id])).rows[0].attempts).toBe(0)
      expect(await change('0190f6a8-0000-7000-8000-000000000000', B, code)).toBeUndefined()
    })

    it.each(['locked', 'deactivated'] as const)('changes nothing for a person who is %s, and does not look at the code', async (status) => {
      const { id, code } = await asked()
      await database.pool.query(`update users set status = $2 where id = $1`, [id, status])

      await expect(change(id, B, code)).rejects.toBeInstanceOf(LifecycleError)

      expect((await database.pool.query(`select attempts from otp_codes where user_id = $1`, [id])).rows[0].attempts).toBe(0)
      expect((await stored(id)).phone).toBe(A)
    })

    it('ends a code that is out to confirm the number the person had', async () => {
      const user = await userIn('active')
      await database.pool.query(`update users set phone = $1, phone_verified_at = null where id = $2`, [A, user.id])
      await issueCode(database.db, { userId: user.id, channel: 'sms', purpose: 'activation', boundTo: A }, { secrets })
      const { code } = await issueCode(database.db, { userId: user.id, channel: 'sms', purpose: 'phone_change', boundTo: B }, { secrets })

      expect(await change(user.id, B, code)).toMatchObject({ ok: true })

      expect(await currentCode(database.db, { userId: user.id, purpose: 'activation' })).toBeUndefined()
    })

    it('takes only the code it is told to take: one that another has replaced is over, and nothing is counted against the new one', async () => {
      const { id } = await asked()
      const first = (await currentCode(database.db, { userId: id, purpose: 'phone_change' }))!
      const other = '+4915100000001'
      // Asked for in another browser, for another number, when the limit of one a minute had passed.
      await database.pool.query(`update otp_codes set created_at = created_at - interval '2 minutes' where user_id = $1`, [id])
      const second = await issueCode(database.db, { userId: id, channel: 'sms', purpose: 'phone_change', boundTo: other }, { secrets })
      const changeWith = (codeId: string, phone: string, code: string) => changePhone(database.db, self(id), { userId: id, phone, code, codeId }, { secrets })

      expect(await changeWith(first.id, B, second.code)).toEqual({ ok: false, reason: 'expired' })

      expect((await database.pool.query(`select attempts from otp_codes where id = $1`, [second.id])).rows[0].attempts).toBe(0)
      expect((await stored(id)).phone).toBe(A)
      expect(await changeWith(second.id, other, second.code)).toMatchObject({ ok: true, user: { phone: other } })
    })

    it('waits for a change by the back office that is under way, and then wins: the number the person proved is stored', async () => {
      const { id, code } = await asked()
      const user = await stored(id)
      let answered = false

      const { pending } = await database.db.transaction(async (tx) => {
        await updateUser(tx, context, user, { phone: '+4915100000001' })
        const pending = change(id, B, code).finally(() => (answered = true))
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(answered, 'the change by the person must wait for the one by the back office').toBe(false)
        return { pending }
      })

      expect(await pending).toMatchObject({ ok: true })
      expect(await stored(id)).toMatchObject({ phone: B, phoneVerifiedAt: expect.any(Date), phoneSetByUserAt: expect.any(Date) })
      expect(await event('user.phone.change', id)).toMatchObject({ details: { changes: { phone: { from: '+4915100000001', to: B } } } })
    })
  })

  describe('password reset and ending sessions', () => {
    it('a password reset request ends the sessions of an active user and is recorded', async () => {
      const user = await userIn('active')
      await addSession(user.id, 'reset-1')

      await run('reset-password', user)

      expect(await sessionsOf(user.id)).toBe(0)
      expect((await event('user.password_reset.request', user.id)).details).toMatchObject({ sessionsEnded: 1 })
    })

    it.each(['end-sessions', 'reset-password', 'lock', 'deactivate'] as const)('%s moves the count on that a sign-in under way was begun with, for that person only', async (action) => {
      const user = await userIn('active')
      const other = await userIn('active')
      const epoch = async (id: string) => (await findUserById(database.db, id))!.sessionEpoch
      expect(await epoch(user.id)).toBe(0)

      await run(action, user)
      expect(await epoch(user.id)).toBe(1)
      expect(await epoch(other.id)).toBe(0)
    })

    it('unlocking does not move the count back, and what leaves the sessions alone leaves it alone', async () => {
      const user = await userIn('active')
      await run('lock', user)
      await run('unlock', (await findUserById(database.db, user.id))!)

      expect((await findUserById(database.db, user.id))!.sessionEpoch).toBe(1)
    })

    it('ending sessions reports how many rows went and leaves the status alone', async () => {
      const user = await userIn('locked')
      await addSession(user.id, 'end-1')
      await addSession(user.id, 'end-2')
      await addSession(user.id, 'end-3')

      const result = (await run('end-sessions', user)) as Awaited<ReturnType<typeof endSessions>>

      expect(result.sessionsEnded).toBe(3)
      expect((await findUserById(database.db, user.id))!.status).toBe('locked')
    })
  })

  describe('the applications to tell (back-channel logout)', () => {
    let clientCounter = 0
    /** A client, with a logout address unless told otherwise. */
    const client = async ({ address = true, sessionRequired = false } = {}) => {
      const clientId = `logout-client-${++clientCounter}`
      await database.pool.query(
        `insert into clients (client_id, name, type, backchannel_logout_uri, backchannel_logout_session_required) values ($1, $1, 'public', $2, $3)`,
        [clientId, address ? `https://${clientId}.example.com/logout` : null, sessionRequired],
      )
      return clientId
    }
    const record = (accountId: string, type: 1 | 2 | 4 | 13, payload: object, expires = `interval '1 hour'`) =>
      database.pool.query(`insert into oidc_payloads (id, type, payload, account_id, expires_at) values (gen_random_uuid()::text, $1, $2, $3, now() + ${expires})`, [
        type,
        JSON.stringify(payload),
        accountId,
      ])
    /** A browser session in which the user is signed in to these clients, each under its session ID. */
    const session = (accountId: string, sids: Record<string, string>, expires?: string) =>
      record(accountId, 1, { accountId, authorizations: Object.fromEntries(Object.entries(sids).map(([clientId, sid]) => [clientId, { sid, grantId: `grant-of-${sid}` }])) }, expires)
    /** What stays when an application keeps refreshing its tokens: the grant, without a browser session. */
    const grant = (accountId: string, clientId: string, expires?: string) => record(accountId, 13, { accountId, clientId }, expires)
    /** A refresh (4) or access (2) token: it keeps the ID of the session it was issued in, through every refresh. */
    const token = (accountId: string, type: 2 | 4, clientId: string, sid: string | undefined, expires?: string) =>
      record(accountId, type, { accountId, clientId, grantId: `grant-of-${sid}`, ...(sid ? { sid } : {}) }, expires)
    const end = async (user: Awaited<ReturnType<typeof userIn>>) => (await run('end-sessions', user)) as Awaited<ReturnType<typeof endSessions>>

    it('tells a client with a logout address once, however many sessions the user has with it', async () => {
      const user = await userIn('active')
      const listening = await client()
      const deaf = await client({ address: false })
      await session(user.id, { [listening]: 'sid-1', [deaf]: 'sid-2' })
      await session(user.id, { [listening]: 'sid-3' })
      await grant(user.id, listening)

      const { logouts } = await end(user)

      expect(logouts).toEqual([{ clientId: listening }])
      expect((await event('user.sessions.end', user.id)).details).toMatchObject({ sessionsEnded: 3, clientsToNotify: 1 })
    })

    it('tells a client that asked for the session ID once per session, with that ID', async () => {
      const user = await userIn('active')
      const strict = await client({ sessionRequired: true })
      await session(user.id, { [strict]: 'sid-b' })
      await session(user.id, { [strict]: 'sid-a' })

      const { logouts } = await end(user)

      expect(logouts).toEqual([
        { clientId: strict, sid: 'sid-a' },
        { clientId: strict, sid: 'sid-b' },
      ])
      // Two logout tokens, but one application.
      expect((await event('user.sessions.end', user.id)).details).toMatchObject({ clientsToNotify: 1 })
    })

    it('tells a client that only holds a grant, unless it asked for the session ID: there is none to name', async () => {
      const user = await userIn('active')
      const refreshing = await client()
      const strict = await client({ sessionRequired: true })
      await grant(user.id, refreshing)
      await grant(user.id, strict)

      const { logouts } = await end(user)

      expect(logouts).toEqual([{ clientId: refreshing }])
    })

    it('names a session that is gone at pforte but still known from the tokens of a client that asked for the session ID', async () => {
      const user = await userIn('active')
      const strict = await client({ sessionRequired: true })
      // The browser session expired or was cleaned up; the application kept refreshing.
      await grant(user.id, strict)
      await token(user.id, 4, strict, 'sid-refreshed')
      await token(user.id, 2, strict, 'sid-refreshed')
      // A second device, whose access token is all that is left.
      await token(user.id, 2, strict, 'sid-other-device')
      // And one session that is still there, with its token: named once.
      await session(user.id, { [strict]: 'sid-live' })
      await token(user.id, 4, strict, 'sid-live')

      const { logouts } = await end(user)

      expect(logouts).toEqual([
        { clientId: strict, sid: 'sid-live' },
        { clientId: strict, sid: 'sid-other-device' },
        { clientId: strict, sid: 'sid-refreshed' },
      ])
      expect((await event('user.sessions.end', user.id)).details).toMatchObject({ clientsToNotify: 1 })
    })

    it('takes no session ID from an expired token, and tells a client without the setting once whatever its tokens name', async () => {
      const user = await userIn('active')
      const strict = await client({ sessionRequired: true })
      const relaxed = await client()
      await token(user.id, 4, strict, 'sid-expired', `interval '-1 minute'`)
      await token(user.id, 4, relaxed, 'sid-a')
      await token(user.id, 4, relaxed, 'sid-b')
      await token(user.id, 2, relaxed, undefined)

      const { logouts } = await end(user)

      expect(logouts).toEqual([{ clientId: relaxed }])
    })

    it('tells nobody about sessions and grants that have expired, or of another user', async () => {
      const user = await userIn('active')
      const other = await userIn('active')
      const past = await client()
      const theirs = await client()
      await session(user.id, { [past]: 'sid-old' }, `interval '-1 minute'`)
      await grant(user.id, past, `interval '-1 minute'`)
      await session(other.id, { [theirs]: 'sid-other' })

      const { logouts } = await end(user)

      expect(logouts).toEqual([])
      expect((await event('user.sessions.end', user.id)).details).toMatchObject({ clientsToNotify: 0 })
      // The other user's session is still there, and still to be told about.
      expect((await end(other)).logouts).toEqual([{ clientId: theirs }])
    })

    it('tells nobody when the user has no sessions', async () => {
      const user = await userIn('active')
      await client()
      expect((await end(user)).logouts).toEqual([])
    })

    it.each([
      ['lock', 'user.lock', 'active'],
      ['deactivate', 'user.deactivate', 'active'],
      ['reset-password', 'user.password_reset.request', 'active'],
      ['end-sessions', 'user.sessions.end', 'locked'],
    ] as const)('%s returns the logouts and records how many applications are to be told', async (action, recorded, status) => {
      const user = await userIn(status)
      const listening = await client()
      await session(user.id, { [listening]: 'sid-1' })

      const result = (await run(action, user)) as { logouts: unknown }

      expect(result.logouts).toEqual([{ clientId: listening }])
      expect((await event(recorded, user.id)).details).toMatchObject({ clientsToNotify: 1 })
      expect(await sessionsOf(user.id)).toBe(0)
    })

    it('deleting a user returns the logouts and records how many applications are to be told', async () => {
      const user = await userIn('active')
      const listening = await client()
      await session(user.id, { [listening]: 'sid-1' })

      const { logouts } = await database.db.transaction((tx) => deleteUser(tx, context, user))

      expect(logouts).toEqual([{ clientId: listening }])
      expect((await event('user.delete', user.id)).details).toMatchObject({ sessionsEnded: 1, clientsToNotify: 1 })
    })
  })

  it('deleting a user ends their sessions and says how many in the audit event', async () => {
    const user = await userIn('active')
    await addSession(user.id, 'del-1')

    await database.db.transaction((tx) => deleteUser(tx, context, user))

    expect(await sessionsOf(user.id)).toBe(0)
    expect((await event('user.delete', user.id)).details).toMatchObject({ email: user.email, sessionsEnded: 1 })
  })
})
