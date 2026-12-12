import { changeLanguage, type RequestContext } from '@progwise/pforte-db/admin'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { escapeHtml } from '../ui/pages.js'
import { ACCOUNT_PATH } from './constants.js'
import type { AccountContext } from './routes.js'
import type { AccountUser } from './session.js'

export const LANGUAGE = `${ACCOUNT_PATH}/language`

/** What the admin API takes as the language of a user: a code without a region. A language of this installation that is not one cannot be stored for a person. */
const USER_LANGUAGE = /^[a-z]{2,3}$/

/** The name of a language in a language: "Deutsch" for `de` in German, "German" in English. The code itself where the runtime knows no name. */
export const languageName = (code: string, shownIn: string) => {
  try {
    return new Intl.DisplayNames([shownIn], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

/**
 * A person chooses the language of their pages and mails. Until they do, the language is what the organisation
 * stored for them, and for many that is the default nobody chose.
 *
 * The choice is stored for the person, so it holds wherever the stored language does: these pages, the mails and
 * SMS, and the sign-in pages where the application asks for no other. From then on it is theirs
 * (`changeLanguage`): a sync or an import that names another language leaves it alone.
 *
 * It needs a recent sign-in, as every change on these pages does. Offered are the languages this installation has
 * texts for; each is named in its own language, so that somebody who landed in a language they cannot read finds theirs.
 *
 * A person can have a language the installation has no texts for: a source named it, or its texts were taken away.
 * It stays in the list, since it is what is stored, but the list says that it is not available and the page says what
 * follows: pages and messages come in another language, and saving it as it is makes it the person's own all the
 * same, which a sync then leaves alone.
 */
export const registerLanguagePages = (app: FastifyInstance, ctx: AccountContext) => {
  const { db, ui, gate, viewFor, page, redirectWith, requireRecentSignIn } = ctx

  const selfContext = (request: FastifyRequest, user: AccountUser): RequestContext => ({ actor: { type: 'user', id: user.id }, ip: request.ip, userAgent: request.headers['user-agent'], self: true })
  const offered = () => ui.i18n.languages.filter((code) => USER_LANGUAGE.test(code))

  const form = (request: FastifyRequest, reply: FastifyReply, user: AccountUser, problem?: string) => {
    const { t } = viewFor(request, user)
    // The language the person has is in the list also where the installation has no texts for it (any more).
    const choices = [...new Set([...offered(), user.language])]
    const available = (code: string) => ui.i18n.languages.includes(code)
    const label = (code: string) => (available(code) ? languageName(code, code) : t('account.language.unavailable', { language: languageName(code, code) }))
    const content = `<h1>${escapeHtml(t('account.language.title'))}</h1>
<div class="panel">
<p>${escapeHtml(t('account.language.help'))}</p>
${available(user.language) ? '' : `<p class="error">${escapeHtml(t('account.language.unavailableNote', { language: languageName(user.language, user.language) }))}</p>
`}<form method="post" action="${LANGUAGE}">
<label for="language">${escapeHtml(t('account.language.label'))}</label>
<select id="language" name="language">
${choices.map((code) => `<option value="${escapeHtml(code)}" lang="${escapeHtml(code)}"${code === user.language ? ' selected' : ''}>${escapeHtml(label(code))}</option>`).join('\n')}
</select>
<div class="actions">
<button type="submit">${escapeHtml(t('account.language.save'))}</button>
<a class="button secondary" href="${ACCOUNT_PATH}">${escapeHtml(t('common.cancel'))}</a>
</div>
</form>
</div>`
    const html = page(request, reply, user, 'start', t('account.language.title'), content)
    return reply
      .code(problem ? 422 : 200)
      .type('text/html')
      .send(problem ? html.replace('<main class="page" id="content">', `<main class="page" id="content">\n<p class="flash error" role="alert">${escapeHtml(problem)}</p>`) : html)
  }

  app.get(LANGUAGE, async (request, reply) => {
    const signedIn = await gate.requireAccountSession(request, reply)
    if (!signedIn) return reply
    if (!requireRecentSignIn(reply, signedIn.session, LANGUAGE)) return reply
    return form(request, reply, signedIn.user)
  })

  app.post<{ Body: Record<string, unknown> }>(LANGUAGE, async (request, reply) => {
    const signedIn = await gate.requireAccountSession(request, reply)
    if (!signedIn) return reply
    const { user, session } = signedIn
    if (!requireRecentSignIn(reply, session, LANGUAGE)) return reply
    const { t } = viewFor(request, user)

    const chosen = request.body?.language
    // Only a language of the list, or the one the person has: nothing else has texts, and nothing else was offered.
    if (typeof chosen !== 'string' || !(offered().includes(chosen) || chosen === user.language)) return form(request, reply, user, t('account.language.invalid'))

    await changeLanguage(db, selfContext(request, user), { userId: user.id, language: chosen })
    // The page that follows knows the person, and says it in the language they have just chosen.
    return redirectWith(reply, ACCOUNT_PATH, { kind: 'ok', key: 'account.language.saved' })
  })
}
