import formbody from '@fastify/formbody'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { MessageKey, Values } from '../i18n/index.js'
import { sign } from '../interaction/signed-cookie.js'
import { createLogoutLanguage } from '../oidc/logout-language.js'
import { safeNext } from '../own-login/oidc.js'
import { createOwnSignIn } from '../own-login/sign-in.js'
import { refuseForeignPosts } from '../security/origin-check.js'
import { escapeHtml } from '../ui/pages.js'
import { ADMIN_UI_CLIENT_ID, MANAGE_PATH } from './constants.js'
import { createManageContext, type ManageDependencies, type ManageSession, SESSION_COOKIE } from './context.js'
import { registerAudit } from './audit.js'
import { registerClaimTypes } from './claim-types.js'
import { registerClients } from './clients.js'
import { registerImport } from './import.js'
import { createListScript } from './list-script.js'
import { registerUsers } from './users.js'

const LOGIN_COOKIE = 'pforte_manage_login'
const MAX_SESSION_SECONDS = 8 * 60 * 60

/**
 * Serves the script of the list of users. Apart from the pages, which are never cached: the file under this address
 * never changes.
 */
export const manageScriptRoutes = (dependencies: Pick<ManageDependencies, 'issuer' | 'ui'>) => createListScript(dependencies).routes

/**
 * The administration UI: server-rendered pages under `/manage` for the people who run pforte. A person signs in
 * the way anybody does, with the second factor always required, and everything the pages do goes through the admin API
 * with that person's own token.
 */
export const manageRoutes =
  (dependencies: ManageDependencies) =>
  async (app: FastifyInstance) => {
    const { issuer, cookieKeys, ui, organisation } = dependencies
    await app.register(formbody)
    ui.pages.addHeaders(app)

    const ctx = createManageContext(app, dependencies)
    const { acceptedLanguages, viewFor, cookie, sessionOf, requireSession, page } = ctx
    const callApi = ctx.callApi
    const logoutLanguage = createLogoutLanguage({ cookieKeys, secure: issuer.startsWith('https:') })

    app.addHook(
      'onRequest',
      refuseForeignPosts(issuer, (request, reply) => {
        const { view } = viewFor(request)
        return reply.code(403).type('text/html').send(view.notice(view.t('error.refusedTitle'), view.t('error.refused')))
      }),
    )

    /**
     * A page for somebody who has no session: what the sign-in or the sign-out came to, and the button that leads on.
     * In the browser's language, unless the way here left one behind (`language`).
     */
    const publicPage = (
      request: FastifyRequest,
      titleKey: MessageKey,
      textKey: MessageKey,
      { values, action = { href: `${MANAGE_PATH}/login`, label: 'manage.signIn' }, language }: { values?: Values; action?: { href: string; label: MessageKey }; language?: string } = {},
    ) => {
      const view = ui.pages.for(ui.i18n.pick(language, acceptedLanguages(request)))
      return view.notice(view.t(titleKey), view.t(textKey, values), { href: action.href, label: view.t(action.label) })
    }

    // --- Signing in: pforte's own login, as any application, and always with the second factor

    const signIn = createOwnSignIn(app, { issuer, cookieKeys, clientId: ADMIN_UI_CLIENT_ID, basePath: MANAGE_PATH, loginCookie: LOGIN_COOKIE, scope: 'openid profile', acceptedLanguages })

    // `again` asks for a new sign-in although the browser has a session: the way on for somebody who came with an
    // account that is not an administrator's. When another person signs in, pforte ends the sign-in of the first.
    app.get<{ Querystring: { next?: string; again?: string } }>(`${MANAGE_PATH}/login`, async (request, reply) =>
      signIn.begin(request, reply, safeNext(request.query.next, MANAGE_PATH), request.query.again === '1'),
    )

    const failed = (request: FastifyRequest, reply: FastifyReply, status = 400) =>
      reply.code(status).type('text/html').header('Set-Cookie', signIn.clearCookie()).send(publicPage(request, 'manage.loginFailed.title', 'manage.loginFailed.text'))

    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(`${MANAGE_PATH}/callback`, async (request, reply) => {
      const outcome = await signIn.finish(request, reply)
      if (outcome.kind === 'redirected') return reply
      if (outcome.kind === 'failed') return failed(request, reply, outcome.status)
      const { claims } = outcome

      const who = await callApi(request, outcome.accessToken, { method: 'GET', url: '/whoami' })
      if (who.statusCode === 401) {
        // The plain "Sign in" would lead straight back here: the browser is signed in at pforte, as this person.
        const other = new URLSearchParams({ again: '1', next: outcome.next })
        return reply
          .code(403)
          .type('text/html')
          .header('Set-Cookie', signIn.clearCookie())
          .send(
            publicPage(request, 'manage.notAdmin.title', 'manage.notAdmin.text', { values: { name: claims.name ?? claims.email ?? '' }, action: { href: `${MANAGE_PATH}/login?${other}`, label: 'manage.notAdmin.other' } }),
          )
      }
      if (who.statusCode !== 200) return failed(request, reply, 502)
      const person = who.json().user as { id: string; email: string; firstName: string; lastName: string; language: string }

      const lifetime = Math.min(outcome.expiresIn ?? 3600, MAX_SESSION_SECONDS)
      const session: ManageSession = {
        token: outcome.accessToken,
        idToken: outcome.idToken,
        user: { id: person.id, name: `${person.firstName} ${person.lastName}`.trim() || person.email, language: person.language },
        expiresAt: Date.now() + lifetime * 1000,
      }
      reply.header('Set-Cookie', [cookie(SESSION_COOKIE, sign(cookieKeys, session), lifetime), signIn.clearCookie()])
      return reply.redirect(outcome.next, 303)
    })

    // --- Signing out ends pforte's own session too: on a shared computer the next person must not walk in

    app.post(`${MANAGE_PATH}/logout`, async (request, reply) => {
      const session = sessionOf(request)
      reply.header('Set-Cookie', cookie(SESSION_COOKIE, '', 0))
      if (!session) return reply.redirect(`${MANAGE_PATH}/signed-out`, 303)
      const parameters = new URLSearchParams({
        id_token_hint: session.idToken,
        post_logout_redirect_uri: `${issuer}${MANAGE_PATH}/signed-out`,
      })
      return reply.redirect(`${issuer}/session/end?${parameters}`, 303)
    })

    // Only says so. The cookie was removed by the POST above, which another site cannot send; a page that removed
    // it too would let any link on any site end the session. In the language of the question pforte asked on the
    // way here, which was the administrator's own.
    app.get(`${MANAGE_PATH}/signed-out`, async (request, reply) => {
      const language = logoutLanguage.read(request.headers.cookie)
      if (language) reply.header('Set-Cookie', logoutLanguage.forget())
      return reply.type('text/html').send(publicPage(request, 'manage.signedOut.title', 'manage.signedOut.text', { language }))
    })

    // --- Start page

    app.get(MANAGE_PATH, async (request, reply) => {
      const session = requireSession(request, reply)
      if (!session) return reply
      const { t } = viewFor(request, session)
      return reply
        .type('text/html')
        .send(
          page(
            request,
            reply,
            session,
            'home',
            t('manage.home.title'),
            `<h1>${escapeHtml(t('manage.home.title'))}</h1>\n<div class="panel"><p>${escapeHtml(t('manage.home.intro', { organisation }))}</p></div>`,
          ),
        )
    })

    registerUsers(app, ctx)
    registerClients(app, ctx)
    registerClaimTypes(app, ctx)
    registerAudit(app, ctx)
    registerImport(app, ctx)
  }
