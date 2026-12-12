import type { Database } from '@progwise/pforte-db'
import Fastify, { type FastifyServerOptions } from 'fastify'
import { accountRoutes, type AccountDependencies } from './account/routes.js'
import { type AccountAreaDependencies, accountAreaRoutes } from './account-area/routes.js'
import { type AdminDependencies, adminRoutes } from './admin/index.js'
import type { InteractionDependencies } from './interaction/routes.js'
import { interactionRoutes } from './interaction/routes.js'
import { addSecurityHeaders } from './security/headers.js'
import { logSerializers, redactUrl } from './security/log-redaction.js'
import { brandRoutes } from './ui/brand-routes.js'
import { createColorScheme } from './ui/color-scheme.js'
import type { Ui } from './ui/index.js'
import type { ManageDependencies } from './manage/context.js'
import { manageRoutes, manageScriptRoutes } from './manage/routes.js'
import { oidcRoutes } from './oidc/routes.js'
import { pictureRoutes } from './pictures/routes.js'
import type { Passkeys } from './passkeys/index.js'
import type { ProviderHolder } from './oidc/provider.js'

export interface AppDependencies {
  /** The admin API. Needs the provider (to verify tokens) and the database. */
  admin?: AdminDependencies
  /** The administration UI under /manage. */
  manage?: ManageDependencies
  /** Serves the logo and the fonts of the branding folder, and pforte's signet. */
  ui?: Pick<Ui, 'theme'>
  /** The pages for choosing the first password and for a forgotten one. */
  account?: AccountDependencies
  /** The account pages under /account, where a person sees how they are signed in. */
  accountArea?: AccountAreaDependencies
  /** Serves the pictures people gave themselves, at the address of the claim `picture`. */
  pictures?: { db: Database }
  /** Serves the script of the pages that create a passkey. */
  passkeys?: Pick<Passkeys, 'script'>
  /** How many proxies stand in front of pforte; see `Config.trustProxy`. */
  trustProxy?: number
  /** The public address of pforte. Over https, responses carry HSTS. */
  issuer?: string
  /** Where the log goes instead of the standard output; for tests. */
  logStream?: { write(message: string): void }
  /** Returns the current time as reported by the database. */
  getDatabaseTime: () => Promise<Date>
  /** The OpenID Connect provider and its login. Omitted in tests that do not need them. */
  oidc?: Omit<InteractionDependencies, 'provider'> & {
    provider: Pick<ProviderHolder, 'handle' | 'issuer' | 'current'>
  }
}

export const buildApp = ({ getDatabaseTime, oidc, admin, account, accountArea, manage, ui, passkeys, pictures, trustProxy = 0, issuer, logStream }: AppDependencies) => {
  // "The first N proxies are trusted": the client is what the Nth proxy from the end says it is.
  const options: FastifyServerOptions = {
    logger: logStream ? { stream: logStream, serializers: logSerializers } : process.env.NODE_ENV !== 'test' ? { serializers: logSerializers } : false,
    trustProxy: trustProxy > 0 ? (_address, hop) => hop < trustProxy : false,
  }
  const app = Fastify(options)
  addSecurityHeaders(app, { https: issuer?.startsWith('https:') ?? false })
  // A theme without a dark variant is light for everybody: there is nothing for an application to say.
  if (ui?.theme.dark) createColorScheme({ secure: issuer?.startsWith('https:') ?? false }).addTo(app)

  // Rate limits count by client address. Behind a proxy without TRUST_PROXY that address is the proxy's,
  // and everybody would be counted together: worth saying once, loudly.
  if (trustProxy === 0) {
    let warned = false
    app.addHook('onRequest', async (request) => {
      if (!warned && request.headers['x-forwarded-for']) {
        warned = true
        request.log.warn('A request carried X-Forwarded-For, but TRUST_PROXY is not set: the rate limits see the proxy\'s address for everybody. Set TRUST_PROXY to the number of proxies in front of pforte.')
      }
    })
  }

  // An address no route answers. The answer is Fastify's own; its log line would have the address as it came,
  // with what is secret in it, so the line is written here, with the address as every other line has it.
  app.setNotFoundHandler((request, reply) => {
    request.log.info(`Route ${request.method}:${redactUrl(request.url)} not found`)
    return reply.code(404).send({ message: `Route ${request.method}:${request.url} not found`, error: 'Not Found', statusCode: 404 })
  })

  app.get('/health', async (_request, reply) => {
    try {
      const databaseTime = await getDatabaseTime()
      return { status: 'ok', databaseTime: databaseTime.toISOString() }
    } catch (error) {
      app.log.error(error, 'health check failed')
      return reply.code(503).send({ status: 'error' })
    }
  })

  if (oidc) {
    void app.register(oidcRoutes(oidc.provider, oidc.limiter))
    void app.register(interactionRoutes(oidc))
  }
  if (ui && ui.theme.assets.length > 0) {
    void app.register(brandRoutes(ui.theme.assets))
  }
  if (passkeys) {
    void app.register(passkeys.script.routes)
  }
  if (pictures) {
    void app.register(pictureRoutes(pictures))
  }
  if (account) {
    void app.register(accountRoutes(account))
  }
  if (accountArea) {
    void app.register(accountAreaRoutes(accountArea))
  }
  if (manage) {
    void app.register(manageScriptRoutes(manage))
    void app.register(manageRoutes(manage))
  }
  if (admin) {
    void app.register(adminRoutes(admin), { prefix: '/admin' })
  }

  return app
}
