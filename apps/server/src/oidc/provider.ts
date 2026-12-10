import { createOidcPayloadStore, findActiveUserById, listClaimTypes } from '@progwise/pforte-db/oidc'
import type { Database } from '@progwise/pforte-db'
import { verify } from '@node-rs/argon2'
import Provider, { type Configuration, type JWK, type KoaContextWithOIDC } from 'oidc-provider'
import type { Config } from '../config.js'
import { parseAcceptLanguage } from '../i18n/index.js'
import { COLOR_SCHEME_PARAMETER, createColorScheme } from '../ui/color-scheme.js'
import { createUi, type Ui } from '../ui/index.js'
import { ACCOUNT_PATH } from '../account-area/constants.js'
import { ACR_PASSWORD, ACR_SECOND_FACTOR } from '../auth/assurance.js'
import { MANAGE_PATH } from '../manage/constants.js'
import { createFindAccount, standardClaims } from './accounts.js'
import { ClientAdapter, PayloadAdapter } from './adapter.js'
import { createCors } from './cors.js'
import { createLogoutLanguage } from './logout-language.js'

export interface ProviderOptions {
  config: Pick<Config, 'issuer' | 'cookieKeys' | 'jwks'> & Partial<Pick<Config, 'allowPrivateAddresses'>>
  db: Database
  /** Called with unexpected errors raised while handling a request. */
  onError?: (error: Error) => void
  /** The pages and languages for error pages. Defaults to the built-in ones. */
  ui?: Ui
}

/** How long a refresh token is good for: fourteen days. */
const REFRESH_TOKEN_SECONDS = 14 * 24 * 60 * 60

/**
 * Every client is registered by an administrator and is first-party, so there is no consent
 * screen: the grant covers whatever scopes the client asks for. It is created on the first
 * login and extended when the same signed-in browser later asks for more scopes. Without the
 * extension the library would ask for consent, which has no page here.
 */
const grantRequestedScopes: Configuration['loadExistingGrant'] = async (ctx) => {
  const { client, session } = ctx.oidc
  if (!client || !session?.accountId) {
    return undefined
  }

  const grantId = ctx.oidc.result?.consent?.grantId || session.grantIdFor(client.clientId)
  const grant =
    (grantId && (await ctx.oidc.provider.Grant.find(grantId))) ||
    new ctx.oidc.provider.Grant({ clientId: client.clientId, accountId: session.accountId })

  grant.addOIDCScope(String(ctx.oidc.params?.scope ?? 'openid'))
  await grant.save()
  return grant
}

/**
 * Builds a provider. The library fixes its list of known claims at construction, so claim types
 * are read from the database here and the provider is rebuilt when they change (see
 * `createProviderHolder`).
 */
export const createProvider = async ({ config, db, onError, ui = createUi() }: ProviderOptions) => {
  const claimTypeKeys = (await listClaimTypes(db)).map((claimType) => claimType.key)
  const store = createOidcPayloadStore(db)
  const secureIssuer = config.issuer.startsWith('https:')
  const browserLanguages = (ctx: { get(name: string): string }) => parseAcceptLanguage(ctx.get('accept-language'))
  /** The pages in the language of the browser, for what the library renders. */
  const viewFor = (ctx: { get(name: string): string }) => ui.pages.for(ui.i18n.pick(browserLanguages(ctx)))

  const logoutLanguage = createLogoutLanguage({ cookieKeys: config.cookieKeys, secure: secureIssuer })
  /**
   * The language of a sign-out, chosen as the sign-in pages choose theirs: what the application asked for
   * (`ui_locales`), else the language of the person who is signed in or whom the `id_token_hint` names, else the
   * browser's, else the default. Chosen once for a request.
   */
  const languageOfLogout = (ctx: KoaContextWithOIDC): Promise<string> =>
    (ctx.state.logoutLanguage ??= (async () => {
      const { params, session, entities } = ctx.oidc
      const accountId = session?.accountId ?? entities.IdTokenHint?.payload.sub
      const person = typeof accountId === 'string' ? await findActiveUserById(db, accountId) : undefined
      return ui.i18n.pick(typeof params?.ui_locales === 'string' ? params.ui_locales.split(' ') : undefined, person?.language, browserLanguages(ctx))
    })())

  const cors = createCors(db)

  const provider = new Provider(config.issuer, {
    adapter: (name: string) => (name === 'Client' ? new ClientAdapter(db) : new PayloadAdapter(name, store)),
    cookies: { keys: config.cookieKeys, ...(secureIssuer && { long: { sameSite: 'none' as const } }) },
    jwks: { keys: config.jwks.keys as unknown as JWK[] },
    claims: {
      // `acr` and `amr` tell the application whether a second factor was used, so they are always
      // part of the ID token; the library leaves them out unless they are requested.
      openid: [...standardClaims.openid, 'acr', 'amr', ...claimTypeKeys],
      email: [...standardClaims.email],
      profile: [...standardClaims.profile],
      phone: [...standardClaims.phone],
    },
    acrValues: [ACR_PASSWORD, ACR_SECOND_FACTOR],
    // The sign-in pages follow `ui_locales`, so applications can see which languages exist.
    discovery: { ui_locales_supported: ui.i18n.languages },
    findAccount: createFindAccount(db, config.issuer),
    clientBasedCORS: cors.clientBasedCORS,
    responseTypes: ['code'],
    // OpenID Connect Core requires the authorization endpoint to accept POST as well as GET. A
    // POST comes from the application's site, so the session cookie must be sent cross-site:
    // SameSite=None, which browsers only accept together with Secure. That means https; for the
    // http issuer of local development POST stays off.
    enableHttpPostMethods: secureIssuer,
    // The library refuses to call loopback and private addresses (SSRF protection) by handing
    // its fetch a guarded dispatcher. Where the administrator allows it, call without the guard.
    ...(config.allowPrivateAddresses && {
      fetch: (input: string | URL | Request, init?: RequestInit & { dispatcher?: unknown }) => {
        const { dispatcher: _guard, ...options } = init ?? {}
        return fetch(input, options)
      },
    }),
    // Integrators read claims straight from the ID token, so it carries all claims for the
    // granted scopes instead of leaving them to the userinfo endpoint.
    conformIdTokenClaims: false,
    renderError: async (ctx, out, error) => {
      onError?.(error)
      ctx.type = 'html'
      const view = viewFor(ctx)
      ctx.set('Content-Security-Policy', ui.pages.contentSecurityPolicy)
      // The library's own description is in English; the title and the fallback follow the browser's language.
      ctx.body = view.notice(view.t('error.title'), out.error_description ?? out.error ?? view.t('error.generic'))
    },
    // The library only supports S256 (plain was removed). PKCE is required unless an administrator
    // switched it off for a confidential client (clients.pkce_required); public clients always need it.
    // When a client sends a challenge anyway, the library verifies it.
    extraClientMetadata: { properties: ['pkce_required'] },
    pkce: {
      required: (_ctx, client) => client.clientAuthMethod === 'none' || client.metadata().pkce_required !== false,
    },
    // `admin` and `directory` are the scopes of the admin API. Only clients registered with them
    // can ask for them (clients.scopes), and only through the client_credentials grant.
    scopes: ['openid', 'offline_access', 'admin', 'directory'],
    features: {
      clientCredentials: { enabled: true },
      devInteractions: { enabled: false },
      rpInitiatedLogout: {
        enabled: true,
        // The library's own pages load fonts from a font service and look like nothing else here. These are
        // pforte's: in the language of the sign-out, in the look of the installation, with nothing from outside.
        logoutSource: async (ctx, form) => {
          const view = ui.pages.for(await languageOfLogout(ctx))
          ctx.type = 'html'
          ctx.set('Content-Security-Policy', ui.pages.contentSecurityPolicy)
          ctx.body = view.logoutConfirm({ host: ctx.host, formHtml: form, clientName: ctx.oidc.client?.clientName })
        },
        // The library comes here after a "no" as well, when there is no address to go back to. The sign-in at
        // pforte is then still there, and the page must not say that it is gone.
        // The request that comes here says nothing about the sign-out it ends: the language is the one the
        // question left behind.
        postLogoutSuccessSource: async (ctx) => {
          const language = logoutLanguage.read(ctx.get('cookie'))
          if (language) ctx.append('Set-Cookie', logoutLanguage.forget())
          const view = ui.pages.for(ui.i18n.pick(language, browserLanguages(ctx)))
          const signedIn = Boolean((await ctx.oidc.provider.Session.get(ctx)).accountId)
          ctx.type = 'html'
          ctx.set('Content-Security-Policy', ui.pages.contentSecurityPolicy)
          ctx.body = signedIn
            ? view.notice(view.t('logout.keptTitle'), view.t('logout.kept', { host: ctx.host }))
            : view.notice(view.t('logout.doneTitle'), view.t('logout.done'))
        },
      },
      backchannelLogout: { enabled: true },
    },
    // A phone stays signed in: refresh tokens go to every client that may use them and
    // outlive the browser session. They rotate on every use; reuse revokes the grant.
    issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    expiresWithSession: async () => false,
    rotateRefreshToken: () => true,
    // How long a refresh token lasts is said here and not left to the library, whose own answer changed with 9.15
    // (it ends every sign-in a year after it began). An application with a secret gets fourteen days with every
    // refresh, so it stays signed in as long as it keeps refreshing. One without a secret gets fourteen days from
    // the sign-in: each new token ends when the one before it would have.
    ttl: {
      RefreshToken: (ctx, _token, client) => {
        const rotated = ctx?.oidc?.entities.RotatedRefreshToken
        return rotated && client.clientAuthMethod === 'none' ? rotated.remainingTTL : REFRESH_TOKEN_SECONDS
      },
    },
    loadExistingGrant: grantRequestedScopes,
    interactions: { url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
  })

  provider.use(cors.middleware)
  // Every request to sign out leaves the language of its pages behind for the page at the end. Here and not in
  // `logoutSource`, because the library asks no question of a browser without a session and so never calls it.
  // The answer ends that again unless it leads to one of the three pages that take the language and remove it:
  // behind any other address, also one of an application at pforte's own host, no such page follows, and a later
  // page of pforte must not speak the language of a sign-out long over.
  const pagesAtTheEnd = new Set(['/session/end/success', `${ACCOUNT_PATH}/signed-out`, `${MANAGE_PATH}/signed-out`].map((path) => `${config.issuer}${path}`))
  const leadsToPageAtTheEnd = (location: string) => pagesAtTheEnd.has(location.split(/[?#]/)[0]!)
  provider.use(async (plain, next) => {
    await next()
    const ctx = plain as KoaContextWithOIDC
    if (ctx.oidc?.route === 'end_session' && ctx.status === 200) ctx.append('Set-Cookie', logoutLanguage.remember(await languageOfLogout(ctx)))
    if (ctx.oidc?.route === 'end_session_confirm' && ctx.status === 303 && !leadsToPageAtTheEnd(ctx.response.get('location'))) ctx.append('Set-Cookie', logoutLanguage.forget())
  })
  // Light or dark as the application said, for what the library answers itself: the request that says it (the
  // authorization request, the end-session request) and the pages the library sends (see `color-scheme.ts`).
  if (ui.theme.dark) {
    const colorScheme = createColorScheme({ secure: secureIssuer })
    provider.use(async (ctx, next) => {
      await next()
      const asked = { method: ctx.method, parameter: ctx.query[COLOR_SCHEME_PARAMETER], cookieHeader: ctx.get('cookie') }
      const { scheme, setCookie } = colorScheme.of(asked, { status: ctx.status, contentType: ctx.response.get('content-type') })
      if (setCookie) ctx.append('Set-Cookie', setCookie)
      if (typeof ctx.body === 'string') ctx.body = colorScheme.mark(ctx.body, scheme)
    })
  }
  provider.on('server_error', (_ctx, error) => onError?.(error))

  // Because `expiresWithSession` is false, the library marks every authorization as surviving
  // logout and leaves its tokens alone. We want the opposite: signing out revokes the refresh
  // tokens of that browser session (and only that one: other devices have their own grants).
  // Clearing the flag lets the library's own logout revoke the grants. This relies on the
  // library's session internals, so the flow tests cover it; recheck them on upgrades.
  provider.on('authorization.success', (ctx) => {
    const clientId = ctx.oidc.client?.clientId
    const session = ctx.oidc.session as unknown as
      | { authorizationFor(clientId: string): { persistsLogout?: boolean } }
      | undefined
    if (clientId && session) {
      session.authorizationFor(clientId).persistsLogout = false
    }
  })

  // The provider derives its URLs from X-Forwarded-Proto / Host. Both are set from the issuer
  // by the route handler (see routes.ts), so trusting them is safe.
  provider.proxy = true

  // Client secrets are stored as argon2 hashes, but the library compares plain values.
  // For confidential clients the "secret" it holds is the hash.
  provider.Client.prototype.compareClientSecret = async function compareClientSecret(actual: string) {
    try {
      return await verify(this.clientSecret as string, actual)
    } catch {
      return false
    }
  }

  return provider
}

/**
 * Holds the current provider so it can be replaced without restarting the server, e.g. after
 * claim types changed. Sessions and tokens live in Postgres, so nobody is signed out.
 */
export const createProviderHolder = async (options: ProviderOptions) => {
  let provider = await createProvider(options)
  let callback = provider.callback()

  return {
    issuer: options.config.issuer,
    current: () => provider,
    handle: (...args: Parameters<typeof callback>) => callback(...args),
    reload: async () => {
      provider = await createProvider(options)
      callback = provider.callback()
    },
  }
}

export type ProviderHolder = Awaited<ReturnType<typeof createProviderHolder>>
