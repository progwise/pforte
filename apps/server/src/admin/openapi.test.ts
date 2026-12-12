import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hasDatabase } from '@progwise/pforte-db/testing'
import SwaggerParser from '@apidevtools/swagger-parser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AdminHarness, createAdminHarness, ISSUER } from '../test/admin-harness.js'

/** Every operation of the admin API. Adding or removing a route means updating this list on purpose. */
const OPERATIONS = [
  'DELETE /admin/claim-types/{key}',
  'DELETE /admin/clients/{clientId}',
  'DELETE /admin/users/{id}',
  'DELETE /admin/users/{id}/claims/{type}/{value}',
  'DELETE /admin/users/{id}/devices',
  'DELETE /admin/users/{id}/devices/{deviceId}',
  'DELETE /admin/users/{id}/passkeys/{passkeyId}',
  'DELETE /admin/users/{id}/picture',
  'GET /admin/audit-events',
  'GET /admin/claim-types',
  'GET /admin/clients',
  'GET /admin/clients/{clientId}',
  'GET /admin/clients/{clientId}/claim-types',
  'GET /admin/users',
  'GET /admin/users/{id}',
  'GET /admin/users/{id}/claims',
  'GET /admin/users/{id}/devices',
  'GET /admin/users/{id}/passkeys',
  'GET /admin/users/{id}/sessions',
  'GET /admin/whoami',
  'PATCH /admin/claim-types/{key}',
  'PATCH /admin/clients/{clientId}',
  'PATCH /admin/users/{id}',
  'POST /admin/claim-types',
  'POST /admin/clients',
  'POST /admin/clients/{clientId}/rotate-secret',
  'POST /admin/users',
  'POST /admin/users/{id}/activate',
  'POST /admin/users/{id}/claims/{type}',
  'POST /admin/users/{id}/confirm-phone',
  'POST /admin/users/{id}/deactivate',
  'POST /admin/users/{id}/end-sessions',
  'POST /admin/users/{id}/lock',
  'POST /admin/users/{id}/reset-password',
  'POST /admin/users/{id}/send-phone-code',
  'POST /admin/users/{id}/unlock',
  'PUT /admin/clients/{clientId}/claim-types',
  'PUT /admin/users/by-email/{email}',
  'PUT /admin/users/{id}/claims',
  'PUT /admin/users/{id}/claims/{type}',
]

describe.skipIf(!hasDatabase)('admin API: OpenAPI document', () => {
  let h: AdminHarness
  let document: Record<string, any>

  beforeAll(async () => {
    h = await createAdminHarness()
    const response = await h.api('GET', '/openapi.json')
    expect(response.statusCode).toBe(200)
    document = response.json()
  })

  afterAll(async () => {
    await h?.close()
  })

  const operations = () =>
    Object.entries<Record<string, any>>(document.paths).flatMap(([path, item]) =>
      Object.entries(item).map(([method, operation]) => ({ id: `${method.toUpperCase()} ${path}`, operation })),
    )

  it('needs a token, but any admin API client may read it', async () => {
    expect((await h.api('GET', '/openapi.json', { token: null })).statusCode).toBe(401)
    expect((await h.api('GET', '/openapi.json', { token: h.directoryToken })).statusCode).toBe(200)
  })

  it('is valid OpenAPI 3.1', async () => {
    expect(document.openapi).toBe('3.1.0')

    // The parser rewrites what it validates, so give it a copy.
    await expect(SwaggerParser.validate(structuredClone(document) as never)).resolves.toBeDefined()
  })

  it('describes the service and how to authenticate', () => {
    expect(document.info.title).toBe('pforte admin API')
    expect(document.servers).toEqual([{ url: ISSUER }])
    expect(document.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' })
    expect(document.security).toEqual([{ bearerAuth: [] }])
  })

  it('lists exactly the operations the API has', () => {
    expect(operations().map(({ id }) => id).sort()).toEqual(OPERATIONS)
  })

  it('documents every operation: a tag, a summary, a success response and the error responses', () => {
    for (const { id, operation } of operations()) {
      expect(operation.tags?.length, `${id} has a tag`).toBeGreaterThan(0)
      expect(operation.summary, `${id} has a summary`).toBeTruthy()
      const statuses = Object.keys(operation.responses)
      expect(statuses.some((status) => status.startsWith('2')), `${id} documents a success response`).toBe(true)
      expect(statuses, `${id} documents 401`).toContain('401')
    }
  })

  it('says which scopes may call each operation, and the API agrees', async () => {
    for (const { id, operation } of operations()) {
      const scopes = operation['x-required-scopes'] as string[] | undefined
      expect(scopes, `${id} names its scopes`).toBeDefined()
      expect(scopes!.every((scope) => scope === 'admin' || scope === 'directory'), id).toBe(true)

      // The scope is checked before anything else, so a call with a token that only has `directory` shows what the operation needs.
      const [method, path] = id.split(' ') as [string, string]
      const url = path.replace('/admin', '').replace(/\{[^}]+\}/g, 'x')
      const response = await h.api(method as never, url, { token: h.directoryToken })
      expect(response.statusCode === 403, `${id} refuses a directory token exactly when it needs admin`).toBe(!scopes!.includes('directory'))
    }
  })

  it('requires a body exactly where the API refuses a call without one', async () => {
    const withBody = operations().filter(({ operation }) => operation.requestBody)
    const optional = withBody.filter(({ operation }) => operation.requestBody.required === false).map(({ id }) => id)
    // The two calls that take the application the person is on their way to, and work without naming one, and the
    // unlock, which can name the lock it lifts and lifts whatever lock there is without.
    expect(optional.sort()).toEqual(['POST /admin/users/{id}/activate', 'POST /admin/users/{id}/reset-password', 'POST /admin/users/{id}/unlock'])
    for (const { id, operation } of withBody) expect(typeof operation.requestBody.required, `${id} says whether its body is required`).toBe('boolean')

    // A call without a body gets past the schema where the document says it may: it is refused for the user, who does not exist.
    const nobody = '0190f6a8-0000-7000-8000-000000000000'
    for (const action of ['activate', 'reset-password', 'unlock']) expect((await h.api('POST', `/users/${nobody}/${action}`)).statusCode, action).toBe(404)
    // And not where the document requires one.
    expect((await h.api('POST', `/users/${nobody}/confirm-phone`)).statusCode).toBe(400)
  })

  it('is the document in docs/openapi.json, from which the documentation site makes its reference (run pnpm openapi to update it)', () => {
    const file = fileURLToPath(new URL('../../../../docs/openapi.json', import.meta.url))
    const text = `${JSON.stringify(document, null, 2)}\n`
    if (process.env.UPDATE_OPENAPI) writeFileSync(file, text)

    expect(readFileSync(file, 'utf8'), 'docs/openapi.json is out of date: run pnpm openapi').toBe(text)
  })

  it('describes errors as problem documents', () => {
    const problem = document.paths['/admin/users'].post.responses['409']

    expect(problem.content['application/problem+json'] ?? problem.content['application/json']).toBeDefined()
  })

  it('never mentions a secret, hash or token field of the database', () => {
    const text = JSON.stringify(document)

    expect(text).not.toMatch(/secretHash|passwordHash|activationTokenHash|password_hash|secret_hash/)
  })

  it('shows the secret only where it is returned once', () => {
    const created = JSON.stringify(document.paths['/admin/clients'].post.responses['201'])
    const read = JSON.stringify(document.paths['/admin/clients/{clientId}'].get.responses['200'])

    expect(created).toContain('clientSecret')
    expect(read).not.toContain('clientSecret')
  })
})
