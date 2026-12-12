import { randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateDatabase } from './migrate.js'
import { createTestDatabase, hasDatabase } from './test/test-database.js'

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url))
const migrationCount = (JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, 'utf8')) as { entries: unknown[] }).entries.length

describe.skipIf(!hasDatabase)('migrating the database', () => {
  let admin: Client
  let adminUrl: URL
  const created: string[] = []

  /** A database with nothing in it, and the address to reach it. */
  const emptyDatabase = async () => {
    const name = `pforte_migrate_${randomBytes(6).toString('hex')}`
    await admin.query(`create database ${name}`)
    created.push(name)
    const url = new URL(adminUrl)
    url.pathname = `/${name}`
    return url.toString()
  }

  beforeAll(async () => {
    adminUrl = new URL(process.env.DATABASE_URL!)
    adminUrl.pathname = '/postgres'
    admin = new Client({ connectionString: adminUrl.toString() })
    await admin.connect()
  })

  afterAll(async () => {
    for (const name of created) await admin.query(`drop database if exists ${name} with (force)`)
    await admin.end()
  })

  const tables = async (url: string) => {
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      return (await client.query(`select table_name from information_schema.tables where table_schema = 'public' order by 1`)).rows.map((row) => row.table_name as string)
    } finally {
      await client.end()
    }
  }

  it('creates the schema in an empty database and says how many migrations it applied', async () => {
    const url = await emptyDatabase()

    const result = await migrateDatabase(url, { migrationsFolder })

    expect(result.applied).toBe(migrationCount)
    expect(await tables(url)).toEqual(expect.arrayContaining(['users', 'clients', 'audit_events', 'oidc_payloads']))
  })

  it('finds nothing to do the second time', async () => {
    const url = await emptyDatabase()
    await migrateDatabase(url, { migrationsFolder })

    expect((await migrateDatabase(url, { migrationsFolder })).applied).toBe(0)
  })

  it('leaves a database alone that was migrated the way developers do', async () => {
    const database = await createTestDatabase()
    try {
      const url = (database.pool as unknown as { options: { connectionString: string } }).options.connectionString

      expect((await migrateDatabase(url, { migrationsFolder })).applied).toBe(0)
    } finally {
      await database.drop()
    }
  })

  it('lets several instances start together: they take turns and nothing breaks', async () => {
    const url = await emptyDatabase()

    const results = await Promise.all(Array.from({ length: 4 }, () => migrateDatabase(url, { migrationsFolder })))

    expect(results.reduce((sum, result) => sum + result.applied, 0)).toBe(migrationCount)
    expect(await tables(url)).toContain('users')
  })

  it('says why when the database cannot be reached', async () => {
    await expect(migrateDatabase('postgres://nobody:nothing@127.0.0.1:1/none', { migrationsFolder })).rejects.toThrow()
  })

  it('does not crash when the database is dropped the moment it is done', async () => {
    // pool.end() can return before the connections have closed; a forced drop then reaches the closing ones.
    // Vitest fails the run on an uncaught error, so this test passes only if there is none.
    for (let attempt = 0; attempt < 30; attempt++) {
      const url = await emptyDatabase()
      await migrateDatabase(url, { migrationsFolder })
      const name = new URL(url).pathname.slice(1)
      await admin.query(`drop database ${name} with (force)`)
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }, 60_000)

  describe('who locked a user (0018)', () => {
    /** The migrations up to the one before `tag`, in a folder of their own: the database as it was before that update. */
    const migrationsBefore = (tag: string) => {
      const folder = mkdtempSync(join(tmpdir(), 'pforte-migrations-'))
      cpSync(migrationsFolder, folder, { recursive: true })
      const journal = JSON.parse(readFileSync(`${folder}/meta/_journal.json`, 'utf8')) as { entries: { tag: string }[] }
      journal.entries = journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === tag))
      writeFileSync(`${folder}/meta/_journal.json`, JSON.stringify(journal))
      return folder
    }

    it('fills in who locked the users that are locked, from the newest lock the audit log knows, and leaves everybody else alone', async () => {
      const url = await emptyDatabase()
      const before = migrationsBefore('0018_add_locked_by')
      try {
        await migrateDatabase(url, { migrationsFolder: before })
      } finally {
        rmSync(before, { recursive: true, force: true })
      }

      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        const user = async (name: string, status: string) =>
          (await client.query(`insert into users (email, first_name, last_name, status, locked_at) values ($1, 'A', 'B', $2, $3) returning id`, [`${name}@example.com`, status, status === 'locked' ? new Date() : null])).rows[0].id as string
        const locked = async (target: string, actorType: string, actorId: string | null, at: string) =>
          client.query(`insert into audit_events (actor_type, actor_id, action, target_type, target_id, created_at) values ($1, $2, 'user.lock', 'user', $3, $4)`, [actorType, actorId, target, at])

        const admin = '019aaaaa-0000-7000-8000-000000000001'
        const bySync = await user('by-sync', 'locked')
        const twice = await user('twice', 'locked')
        const unknown = await user('unknown', 'locked')
        const unlocked = await user('unlocked', 'active')
        const deactivated = await user('deactivated', 'deactivated')
        await locked(bySync, 'client', 'sync', '2030-01-01T10:00:00Z')
        // Locked by a sync, unlocked, and locked again by an administrator: the lock that holds is the newest.
        await locked(twice, 'client', 'sync', '2030-01-01T10:00:00Z')
        await locked(twice, 'user', admin, '2030-02-01T10:00:00Z')
        await locked(unlocked, 'client', 'sync', '2030-01-01T10:00:00Z')
        await locked(deactivated, 'client', 'sync', '2030-01-01T10:00:00Z')
        // An event about something else with the same id says nothing about the user.
        await client.query(`insert into audit_events (actor_type, actor_id, action, target_type, target_id) values ('client', 'other', 'user.lock', 'client', $1), ('client', 'other', 'user.unlock', 'user', $1)`, [unknown])

        expect((await migrateDatabase(url, { migrationsFolder })).applied).toBeGreaterThanOrEqual(1)

        const { rows } = await client.query(`select email, locked_by_type, locked_by_id, locked_at is not null as has_time from users order by email`)
        expect(rows).toEqual([
          { email: 'by-sync@example.com', locked_by_type: 'client', locked_by_id: 'sync', has_time: true },
          { email: 'deactivated@example.com', locked_by_type: null, locked_by_id: null, has_time: false },
          { email: 'twice@example.com', locked_by_type: 'user', locked_by_id: admin, has_time: true },
          { email: 'unknown@example.com', locked_by_type: null, locked_by_id: null, has_time: true },
          { email: 'unlocked@example.com', locked_by_type: null, locked_by_id: null, has_time: false },
        ])
      } finally {
        await client.end()
      }
    })
  })

  it('does not leave its lock behind: the next run is not blocked', async () => {
    const url = await emptyDatabase()
    await migrateDatabase(url, { migrationsFolder })

    await expect(Promise.race([migrateDatabase(url, { migrationsFolder }), new Promise((_, reject) => setTimeout(() => reject(new Error('blocked')), 5000))])).resolves.toMatchObject({ applied: 0 })
  })
})
