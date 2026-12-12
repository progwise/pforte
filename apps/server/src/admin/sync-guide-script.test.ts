import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type OutgoingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasDatabase } from '@progwise/pforte-db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type AdminHarness, createAdminHarness } from '../test/admin-harness.js'

/**
 * The script of `docs/syncing-users.md`, run as the guide gives it, against a pforte with the development data. People
 * copy it to start from, so what it does to a lock is tested here and not only read: it unlocks what it locked itself,
 * and nothing else.
 */
describe.skipIf(!hasDatabase)('the script of the guide to syncing users', () => {
  let h: AdminHarness
  let server: Server
  let origin: string
  let folder: string
  /** What happens between the script's reading and its call to unlock, in the test that needs it. */
  let beforeUnlock: (() => Promise<unknown>) | undefined

  beforeAll(async () => {
    // The script talks to pforte over the network. A server of the test's own passes every call on, and so can do
    // something in between two of them.
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      if (request.method === 'POST' && request.url?.endsWith('/unlock')) await beforeUnlock?.()
      const answer = await h.app.inject({ method: request.method as 'GET', url: request.url!, headers: request.headers, payload: Buffer.concat(chunks) })
      response.writeHead(answer.statusCode, answer.headers as OutgoingHttpHeaders).end(answer.rawPayload)
    })
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
    origin = `http://localhost:${(server.address() as AddressInfo).port}`
    h = await createAdminHarness({ issuer: origin })
    // Nobody but the people of the script is there to be locked as "gone": the seeded users are out of the way.
    await h.database.pool.query(`update users set status = 'deactivated' where not is_admin`)

    const guide = readFileSync(new URL('../../../../docs/syncing-users.md', import.meta.url), 'utf8')
    folder = mkdtempSync(join(tmpdir(), 'pforte-sync-guide-'))
    writeFileSync(join(folder, 'sync.mjs'), /## A script to start from[\s\S]*?```js\n([\s\S]*?)```/.exec(guide)![1]!)
  })

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve))
    await h?.close()
    if (folder) rmSync(folder, { recursive: true, force: true })
  })

  beforeEach(() => {
    beforeUnlock = undefined
  })

  /** Runs the script as an operator would, and says what it printed and how it ended. */
  const run = (...flags: string[]) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, [join(folder, 'sync.mjs'), ...flags], { env: { ...process.env, PFORTE_URL: origin } }, (error, stdout, stderr) =>
        resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }),
      )
    })
  const user = async (name: string) => (await h.api('GET', `/users?search=${name}.example@example.com`)).json().items[0] as { id: string; status: string; lockedAt: string | null; lockedBy: { type: string; id: string } | null }
  const lock = async (name: string, token: string) => expect((await h.api('POST', `/users/${(await user(name)).id}/lock`, { token })).statusCode).toBe(200)
  const unlock = async (name: string, token: string) => expect((await h.api('POST', `/users/${(await user(name)).id}/unlock`, { token })).statusCode).toBe(200)

  it('creates the people of its list, reports the row pforte rejects, and changes nothing when it runs again', async () => {
    const first = await run()
    expect(first.code).toBe(0)
    expect(first.stdout).toContain('Rejected cy.example@example.com: /claims/partner_no:')
    expect(first.stdout).toContain('{ created: 2, updated: 0, unchanged: 0, rejected: 1 }')

    const second = await run('--lock-missing')
    expect(second.code).toBe(0)
    expect(second.stdout).toContain('{ created: 0, updated: 0, unchanged: 2, rejected: 1 }')
    expect(second.stdout).toContain('0 people are not in the source, 0 are back')
    expect(second.stdout).toContain('{ unlocked: 0, locked: 0 }')
  })

  it('unlocks whom it locked itself, and neither whom an administrator locked nor a person whose row was rejected', async () => {
    // Cy is known to pforte from an earlier run, when their row was still right. All three were gone and are back.
    expect((await h.api('PUT', '/users/by-email/cy.example@example.com', { body: { firstName: 'Cy', lastName: 'Example', claims: { partner_no: ['10009'] } } })).statusCode).toBe(201)
    await lock('bob', h.directoryToken)
    await lock('cy', h.directoryToken)
    await lock('ada', await h.personToken())

    const { code, stdout, stderr } = await run('--lock-missing')

    expect(stderr).toBe('')
    expect(code).toBe(0)
    expect(stdout).toContain('0 people are not in the source, 1 are back')
    expect(stdout).toContain('{ unlocked: 1, locked: 0 }')
    expect(await user('bob')).toMatchObject({ status: 'created', lockedBy: null })
    expect(await user('ada')).toMatchObject({ status: 'locked', lockedBy: { type: 'user' } })
    // Rejected, so not brought up to date: unlocked, Cy would have the partner number from before.
    expect(await user('cy')).toMatchObject({ status: 'locked', lockedBy: { type: 'client', id: 'demo-import' } })
    await unlock('ada', h.adminToken)
  })

  it('leaves a lock that an administrator set between its reading and its call, says so, and ends with an error', async () => {
    await lock('bob', h.directoryToken)
    const person = await h.personToken()
    beforeUnlock = async () => {
      await unlock('bob', person)
      await lock('bob', person)
    }

    const { code, stdout, stderr } = await run('--lock-missing')

    expect(code).toBe(1)
    expect(stdout).toContain('are back')
    expect(stdout).toContain('{ unlocked: 0, locked: 0 }')
    expect(stderr).toContain('Not done:\nunlock bob.example@example.com: HTTP 409 The user is not locked by you since that time')
    expect(await user('bob')).toMatchObject({ status: 'locked', lockedBy: { type: 'user' } })

    // The lock is the administrator's now, so the next run leaves it alone without a word.
    beforeUnlock = undefined
    const next = await run('--lock-missing')
    expect(next.code).toBe(0)
    expect(next.stdout).toContain('0 are back')
    expect(await user('bob')).toMatchObject({ status: 'locked' })
  })
})
