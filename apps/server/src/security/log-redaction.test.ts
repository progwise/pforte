import { describe, expect, it } from 'vitest'
import { buildApp } from '../app.js'
import { redactUrl } from './log-redaction.js'

describe('the address of a request in the log', () => {
  it('keeps what is not secret and hides what is', () => {
    expect(redactUrl('/activate?token=abc123&lang=de')).toBe('/activate?token=REDACTED&lang=de')
    expect(redactUrl('/reset/code?email=anna%40example.com&lang=fr')).toBe('/reset/code?email=REDACTED&lang=fr')
    expect(redactUrl('/auth?client_id=web&login_hint=a%40b.c&id_token_hint=eyJhbGciOi&state=s')).toBe(
      '/auth?client_id=web&login_hint=REDACTED&id_token_hint=REDACTED&state=s',
    )
  })

  it('leaves an address without a query, or without anything secret, as it is', () => {
    expect(redactUrl('/health')).toBe('/health')
    expect(redactUrl('/auth?client_id=web&scope=openid')).toBe('/auth?client_id=web&scope=openid')
    expect(redactUrl('/x?')).toBe('/x?')
  })

  it('hides the random part of the address of a picture, which is all that protects the picture', () => {
    const key = 'Q0p3x_Zr8mT1vY-aB2cD4e'
    expect(redactUrl(`/pictures/${key}`)).toBe('/pictures/REDACTED')
    expect(redactUrl(`/pictures/${key}?size=small&token=abc`)).toBe('/pictures/REDACTED?size=small&token=REDACTED')
    // Addresses the router reads as the same one, and ones it does not serve: the key is in none of them.
    expect(redactUrl(`/%70ictures/${key}`)).not.toContain(key)
    expect(redactUrl(`/pictures/${key}/`)).not.toContain(key)
    expect(redactUrl('/pictures')).toBe('/pictures')
    expect(redactUrl('/account/picture')).toBe('/account/picture')
  })

  it('hides every value of a parameter that is given twice', () => {
    expect(redactUrl('/activate?token=one&token=two')).not.toMatch(/one|two/)
  })

  it('writes no secret to the log of a running app', async () => {
    const lines: string[] = []
    const app = buildApp({ getDatabaseTime: async () => new Date(), logStream: { write: (line) => void lines.push(line) } })
    app.get('/activate', async () => 'ok')
    await app.ready()

    await app.inject({ url: '/activate?token=SECRET-TOKEN-1234&email=anna%40example.com' })

    const log = lines.join('')
    expect(log).toContain('/activate?token=REDACTED&email=REDACTED')
    expect(log).not.toContain('SECRET-TOKEN-1234')
    expect(log).not.toContain('anna')
  })

  it('writes no secret to the log for an address that no route answers, and answers as before', async () => {
    const lines: string[] = []
    const app = buildApp({ getDatabaseTime: async () => new Date(), logStream: { write: (line) => void lines.push(line) } })
    await app.ready()
    const key = 'Q0p3x_Zr8mT1vY-aB2cD4e'

    const picture = await app.inject({ url: `/pictures/${key}/` })
    const mistyped = await app.inject({ url: '/activat?token=SECRET-TOKEN-1234' })

    expect(picture.statusCode).toBe(404)
    expect(mistyped.json()).toEqual({ message: 'Route GET:/activat?token=SECRET-TOKEN-1234 not found', error: 'Not Found', statusCode: 404 })
    const log = lines.join('')
    expect(log).toContain('Route GET:/pictures/REDACTED not found')
    expect(log).toContain('Route GET:/activat?token=REDACTED not found')
    expect(log).not.toContain(key)
    expect(log).not.toContain('SECRET-TOKEN-1234')
  })
})
