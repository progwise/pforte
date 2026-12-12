import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { allowPictures } from '../pictures/show.js'
import { escapeHtml } from '../ui/pages.js'
import { lines } from './common.js'
import { MANAGE_PATH } from './constants.js'
import type { ManageContext, ManageSession } from './context.js'
import { badge, checkbox, field, link, select, textarea } from './html.js'
import { actionButtons, registerUserActions, userPanels } from './user-actions.js'
import { backToList, cameFromView, type STATUSES, withList } from './user-list-view.js'
import { registerUsersList } from './users-list.js'

const BASE = `${MANAGE_PATH}/users`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface ApiUser {
  id: string
  email: string
  firstName: string
  lastName: string
  phone: string | null
  phoneVerifiedAt: string | null
  phoneSetByUserAt: string | null
  /** The address of the picture the person gave themselves. */
  picture: string | null
  language: string
  languageSetByUserAt: string | null
  status: (typeof STATUSES)[number]
  /** Since when the person is locked, and who did it: an application or a person. Both empty for somebody who is not locked. */
  lockedAt: string | null
  lockedBy: { type: 'user' | 'client' | 'system'; id: string | null } | null
  isAdmin: boolean
  lastLoginAt: string | null
  createdAt: string
  updatedAt: string
}

interface ClaimType {
  key: string
  description: string
  valuePattern: string | null
  multiValued: boolean
}

/** What a person typed into the profile form, kept so that a refused form comes back as it was filled in. */
interface ProfileForm {
  firstName: string
  lastName: string
  email: string
  phone: string
  language: string
  isAdmin: boolean
}

/**
 * The claims in the form. A claim type is in the form when it has a field. The form also carries what each field
 * showed when the page was opened: saving sends only what the administrator changed, so a claim they did not touch
 * keeps the value it has by then, also when a sync gave it another one in the meantime.
 */
interface ClaimsForm {
  /** What is typed into the field of each claim type, one value per line. */
  fields: Map<string, string>
  /** What the field of a claim the person has showed when the page was opened. A type that is here and has no field was removed from the form. */
  shown: Map<string, string>
}

/** What is wrong with a form, by profile field and by claim type, in the API's words. */
interface FormErrors {
  profile: Record<string, string>
  claims: Map<string, string>
}

const CLAIM_KEY = /^[a-z][a-z0-9_]{0,62}$/
const PROFILE_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'language', 'isAdmin']

const fullName = (user: Pick<ApiUser, 'firstName' | 'lastName'>) => `${user.firstName} ${user.lastName}`.trim()
const text = (body: Record<string, unknown> | undefined, key: string) => (typeof body?.[key] === 'string' ? (body[key] as string).trim() : '')
const profileOf = (user: ApiUser): ProfileForm => ({
  firstName: user.firstName,
  lastName: user.lastName,
  email: user.email,
  phone: user.phone ?? '',
  language: user.language,
  isAdmin: user.isAdmin,
})
const profileFrom = (body: Record<string, unknown> | undefined): ProfileForm => ({
  firstName: text(body, 'firstName'),
  lastName: text(body, 'lastName'),
  email: text(body, 'email'),
  phone: text(body, 'phone'),
  language: text(body, 'language'),
  isAdmin: body?.isAdmin === 'on',
})

/** The claims as the form sent them: a field `claim_<type>` for each type in the form, and `was_<type>` with what the field showed at first. */
const claimsFrom = (body: Record<string, unknown> | undefined): ClaimsForm => {
  const claims: ClaimsForm = { fields: new Map(), shown: new Map() }
  for (const [name, value] of Object.entries(body ?? {})) {
    const [, kind, key] = /^(claim|was)_(.+)$/.exec(name) ?? []
    if (!key || !CLAIM_KEY.test(key) || typeof value !== 'string') continue
    ;(kind === 'claim' ? claims.fields : claims.shown).set(key, value)
  }
  return claims
}

/** The claim types that were taken out of the form: saving removes their values. */
const removedFrom = (claims: ClaimsForm) => [...claims.shown.keys()].filter((key) => !claims.fields.has(key))

/**
 * What a field holds as a browser sends it back: a field of one line cannot hold a line break and drops it. A value
 * with one, which the API accepts, would otherwise look edited in a form nobody touched.
 */
const asShown = (value: string, multiValued: boolean) => (multiValued ? value : value.replace(/[\r\n]+/g, ''))

/**
 * What saving sends to the API: the claims the administrator changed, and no other. A field that still holds what it
 * showed at first is not mentioned, nor is a field that was added and left empty; a type that was removed gets no values.
 */
const changedClaims = (claims: ClaimsForm) => {
  const wanted: Record<string, string[]> = {}
  for (const key of removedFrom(claims)) wanted[key] = []
  for (const [key, value] of claims.fields) {
    const values = [...new Set(lines(value))]
    const shown = claims.shown.get(key)
    if (shown === undefined ? values.length > 0 : lines(shown).join('\n') !== lines(value).join('\n')) wanted[key] = values
  }
  return wanted
}

/**
 * The buttons that change the form and save nothing: "Add claim" puts the field of the chosen type into the form,
 * "Remove" takes one out. Says where the cursor goes on the page that follows, or nothing when the form is to be saved.
 */
const changeClaims = (body: Record<string, unknown> | undefined, claims: ClaimsForm): { focus: string } | undefined => {
  const remove = text(body, 'removeClaim')
  if (CLAIM_KEY.test(remove)) {
    claims.fields.delete(remove)
    return { focus: 'claimToAdd' }
  }
  if (body?.addClaim === undefined) return undefined
  const add = text(body, 'claimToAdd')
  if (!CLAIM_KEY.test(add)) return { focus: 'claimToAdd' }
  if (!claims.fields.has(add)) claims.fields.set(add, '')
  return { focus: `claim_${add}` }
}

/** What the API found wrong, sorted to the fields of the form. `loose` says that some of it belongs to no field of the form. */
const formErrors = (body: unknown, claims: ClaimsForm): FormErrors & { loose: boolean } => {
  const errors: FormErrors & { loose: boolean } = { profile: {}, claims: new Map(), loose: false }
  for (const { path, message } of (body as { errors?: { path: string; message: string }[] } | undefined)?.errors ?? []) {
    const [first = '', second = ''] = path.replace(/^\//, '').split('/')
    if (first === 'claims' && claims.fields.has(second)) errors.claims.set(second, [errors.claims.get(second), message].filter(Boolean).join(' '))
    else if (PROFILE_FIELDS.includes(first)) errors.profile[first] = message
    else errors.loose = true
  }
  return errors
}

/** The users of pforte: find them, see everything about one, create and change them. */
export const registerUsers = (app: FastifyInstance, ctx: ManageContext) => {
  const { requireSession, api, page, viewFor, redirectWith, problemText, formatTime, sessionEnded, ui } = ctx

  const notFound = (request: FastifyRequest, reply: FastifyReply, session: ManageSession) => {
    const { t } = viewFor(request, session)
    return reply
      .code(404)
      .type('text/html')
      .send(
        page(
          request,
          reply,
          session,
          'users',
          t('manage.notFound.title'),
          `<h1>${escapeHtml(t('manage.notFound.title'))}</h1>\n<p>${escapeHtml(t('manage.notFound.text'))}</p>\n<p>${link(backToList(request.query), t('manage.user.back'), 'button')}</p>`,
        ),
      )
  }

  const failed = (request: FastifyRequest, reply: FastifyReply, session: ManageSession, response: { statusCode: number; body: string }) => {
    const { t } = viewFor(request, session)
    let body: unknown
    try {
      body = JSON.parse(response.body)
    } catch {
      body = undefined
    }
    return reply
      .code(response.statusCode >= 400 && response.statusCode < 600 ? response.statusCode : 502)
      .type('text/html')
      .send(page(request, reply, session, 'users', t('manage.error.title'), `<h1>${escapeHtml(t('manage.error.title'))}</h1>\n<p>${escapeHtml(problemText(body))}</p>`))
  }

  const statusBadge = (t: ReturnType<typeof viewFor>['t'], status: ApiUser['status']) => badge(status, t(`manage.status.${status}`))

  registerUsersList(app, ctx)

  // --- The form of a user: profile and claims, saved together

  const profileFields = (t: ReturnType<typeof viewFor>['t'], values: ProfileForm, errors: Record<string, string>, creating = false) => `${field({ id: 'firstName', label: t('manage.field.firstName'), value: values.firstName, error: errors.firstName, required: true, maxLength: 200 })}
${field({ id: 'lastName', label: t('manage.field.lastName'), value: values.lastName, error: errors.lastName, required: true, maxLength: 200 })}
${field({ id: 'email', type: 'email', label: t('manage.field.email'), value: values.email, error: errors.email, required: true })}
${field({ id: 'phone', type: 'tel', label: t('manage.field.phone'), value: values.phone, hint: t('manage.field.phoneHint'), error: errors.phone })}
${select({ id: 'language', label: t('manage.field.language'), value: values.language || (creating ? ui.i18n.defaultLanguage : ''), choices: [...new Set([...ui.i18n.languages, ...(values.language ? [values.language] : [])])].map((language) => ({ value: language, label: language })) })}
${checkbox({ id: 'isAdmin', label: t('manage.field.isAdmin'), checked: values.isAdmin })}`

  /**
   * The claims of the form: a field for each type that is in it, and "Add claim" with the types that are not. A type
   * that was deleted while the form was open keeps its field, so that what the API says about it has a place. What
   * each field showed at first goes along unseen, as the browser would send the field back.
   */
  const claimsSection = (t: ReturnType<typeof viewFor>['t'], claimTypes: ClaimType[], claims: ClaimsForm, errors: Map<string, string>, focus?: string) => {
    const title = `<h2>${escapeHtml(t('manage.claims.title'))}</h2>`
    if (claimTypes.length === 0 && claims.fields.size === 0) return `<section>\n${title}\n<p class="muted">${escapeHtml(t('manage.claims.none'))}</p>\n</section>`

    const known = new Set(claimTypes.map((type) => type.key))
    const inForm: ClaimType[] = [
      ...claimTypes.filter((type) => claims.fields.has(type.key)),
      ...[...claims.fields.keys()].filter((key) => !known.has(key)).map((key) => ({ key, description: '', valuePattern: null, multiValued: false })),
    ]
    const toAdd = claimTypes.filter((type) => !claims.fields.has(type.key))
    const multiValued = new Map(inForm.map((type) => [type.key, type.multiValued]))
    // Of a type that is gone nothing can be removed any more: saving would only be refused for it.
    const shown = [...claims.shown].filter(([key]) => claims.fields.has(key) || known.has(key))
    const removed = shown.map(([key]) => key).filter((key) => !claims.fields.has(key))

    const fields = inForm
      .map((type) => {
        const id = `claim_${type.key}`
        const value = asShown(claims.fields.get(type.key) ?? '', type.multiValued)
        const options = {
          id,
          label: type.key,
          value,
          hint: [type.description, type.valuePattern ? t('manage.claims.format', { pattern: type.valuePattern }) : '', type.multiValued ? t('manage.claims.perLine') : ''].filter(Boolean).join(' · '),
          error: errors.get(type.key),
          autofocus: focus === id,
          button: { name: 'removeClaim', value: type.key, label: t('manage.claims.remove'), description: t('manage.claims.removeNamed', { claim: type.key }) },
        }
        return type.multiValued ? textarea({ ...options, rows: Math.max(2, value.split('\n').length + 1) }) : field(options)
      })
      .join('\n')

    const add = toAdd.length
      ? `<div class="add"><select name="claimToAdd" aria-label="${escapeHtml(t('manage.claims.toAdd'))}"${focus === 'claimToAdd' ? ' autofocus' : ''}>
<option value="">${escapeHtml(t('manage.claims.choose'))}</option>
${toAdd.map((type) => `<option value="${escapeHtml(type.key)}">${escapeHtml(type.key)}</option>`).join('\n')}
</select> <button type="submit" class="secondary" name="addClaim" value="1" formnovalidate>${escapeHtml(t('manage.claims.add'))}</button></div>`
      : ''

    return `<section>
<div class="heading">${title}${add}</div>
<p class="muted">${escapeHtml(t('manage.claims.help'))}</p>
${inForm.length ? `<div class="fields">\n${fields}\n</div>` : removed.length ? '' : `<p class="muted">${escapeHtml(t('manage.claims.empty'))}</p>`}
${removed.length ? `<p class="muted">${escapeHtml(t('manage.claims.removed', { claims: removed.join(', ') }))}</p>` : ''}
${shown.map(([key, value]) => `<input type="hidden" name="was_${escapeHtml(key)}" value="${escapeHtml(asShown(value, multiValued.get(key) ?? true))}">`).join('\n')}
</section>`
  }

  /**
   * Profile and claims in one form with one button. "Add claim" and "Remove" send the same form and get it back
   * changed, with everything that was typed: the pages have no script. The Enter key saves, so the first button of the
   * form is the one that does.
   */
  const userForm = (
    t: ReturnType<typeof viewFor>['t'],
    options: { action: string; /** Where "Cancel" leads: the list as it was left. */ back: string; submit: string; creating?: boolean; profile: ProfileForm; claims: ClaimsForm; claimTypes: ClaimType[]; errors?: FormErrors; focus?: string },
  ) => `<div class="panel"><form class="parts" method="post" action="${escapeHtml(options.action)}">
<button type="submit" class="default-submit" tabindex="-1" aria-hidden="true">${escapeHtml(options.submit)}</button>
<section>
<h2>${escapeHtml(t('manage.user.profile'))}</h2>
<div class="fields">
${profileFields(t, options.profile, options.errors?.profile ?? {}, options.creating)}
</div>
</section>
${claimsSection(t, options.claimTypes, options.claims, options.errors?.claims ?? new Map(), options.focus)}
<div class="submit"><button type="submit">${escapeHtml(options.submit)}</button> ${link(options.back, t('manage.cancel'), 'button secondary')}</div>
</form></div>`

  /** What a form that was refused says above itself, and the status it is answered with. */
  const refusal = (t: ReturnType<typeof viewFor>['t'], response: { statusCode: number }, body: unknown, errors: { loose: boolean }) => ({
    error: response.statusCode === 400 && !errors.loose ? t('manage.form.invalid') : t('manage.form.failed', { reason: problemText(body) }),
    status: response.statusCode === 400 ? 422 : response.statusCode,
  })

  /** Puts an error message above the content of a page that was rendered without one. */
  const withFlash = (html: string, message: string) => html.replace('<main class="page" id="content">', `<main class="page" id="content">\n<p class="flash error" role="alert">${escapeHtml(message)}</p>`)

  // --- New user

  const emptyProfile = (): ProfileForm => ({ firstName: '', lastName: '', email: '', phone: '', language: ui.i18n.defaultLanguage, isAdmin: false })

  const createPage = async (
    request: FastifyRequest,
    reply: FastifyReply,
    session: ManageSession,
    form: { profile: ProfileForm; claims: ClaimsForm },
    extra: { errors?: FormErrors; focus?: string; error?: string; status?: number } = {},
  ) => {
    const { t } = viewFor(request, session)
    const types = await api(request, session, { method: 'GET', url: '/claim-types' })
    if (types.statusCode === 401) return sessionEnded(reply)
    // Without the claim types the form could offer no claim, and would look like the form of an installation that has none.
    if (types.statusCode !== 200) return failed(request, reply, session, types)
    const claimTypes = types.json().items as ClaimType[]

    const back = backToList(request.query)
    const content = `<h1>${escapeHtml(t('manage.create.title'))}</h1>
<p>${link(back, `← ${t(cameFromView(request.query) ? 'manage.user.backToList' : 'manage.user.back')}`)}</p>
${userForm(t, { action: withList(BASE, request.query), back, submit: t('manage.create.submit'), creating: true, ...form, claimTypes, errors: extra.errors, focus: extra.focus })}`
    const html = page(request, reply, session, 'users', t('manage.create.title'), content)
    return reply.code(extra.status ?? 200).type('text/html').send(extra.error ? withFlash(html, extra.error) : html)
  }

  app.get(`${BASE}/new`, async (request, reply) => {
    const session = requireSession(request, reply)
    if (!session) return reply
    return createPage(request, reply, session, { profile: emptyProfile(), claims: { fields: new Map(), shown: new Map() } })
  })

  app.post<{ Body: Record<string, unknown> }>(BASE, async (request, reply) => {
    const session = requireSession(request, reply)
    if (!session) return reply
    const { t } = viewFor(request, session)
    const profile = profileFrom(request.body)
    // Somebody who does not exist yet has no claims: there is nothing a field showed at first, and nothing to remove.
    const claims: ClaimsForm = { fields: claimsFrom(request.body).fields, shown: new Map() }
    const changed = changeClaims(request.body, claims)
    if (changed) return createPage(request, reply, session, { profile, claims }, changed)

    const wanted = changedClaims(claims)
    const response = await api(request, session, {
      method: 'POST',
      url: '/users',
      body: {
        email: profile.email,
        firstName: profile.firstName,
        lastName: profile.lastName,
        ...(profile.phone ? { phone: profile.phone } : {}),
        ...(profile.language ? { language: profile.language } : {}),
        ...(profile.isAdmin ? { isAdmin: true } : {}),
        ...(Object.keys(wanted).length > 0 ? { claims: wanted } : {}),
      },
    })
    if (response.statusCode === 401) return sessionEnded(reply)
    if (response.statusCode === 201) {
      const user = response.json() as ApiUser
      return redirectWith(reply, withList(`${BASE}/${user.id}`, request.query), { kind: 'ok', key: 'manage.create.created', values: { name: fullName(user) || user.email } })
    }

    const body = response.json()
    const errors = formErrors(body, claims)
    return createPage(request, reply, session, { profile, claims }, { errors, ...refusal(t, response, body, errors) })
  })

  // --- One user

  /**
   * Who locked a person, in a sentence: the administrator by name, the application by its id. Whether a lock was set
   * by hand or by a sync says whether lifting it is theirs to decide, and so far only the audit log knew.
   */
  const lockedBy = async (request: FastifyRequest, session: ManageSession, user: ApiUser) => {
    const { t } = viewFor(request, session)
    const by = user.lockedBy
    if (!by) return t('manage.fact.lockedBy.unknown')
    if (by.type === 'system') return t('manage.fact.lockedBy.system')
    if (by.type === 'client') return t('manage.fact.lockedBy.client', { client: by.id ?? '' })
    if (by.id === session.user.id) return t('manage.fact.lockedBy.user', { name: session.user.name })
    // Somebody who was deleted since is named by what is left of them: their id, which the audit log has too.
    const person = by.id && UUID.test(by.id) ? await api(request, session, { method: 'GET', url: `/users/${by.id}` }) : undefined
    return t('manage.fact.lockedBy.user', { name: (person?.statusCode === 200 && fullName(person.json() as ApiUser)) || by.id || '' })
  }

  const detail = async (
    request: FastifyRequest,
    reply: FastifyReply,
    session: ManageSession,
    user: ApiUser,
    extra: { profile?: ProfileForm; claims?: ClaimsForm; errors?: FormErrors; focus?: string; error?: string; status?: number } = {},
  ) => {
    const { t, language } = viewFor(request, session)
    const [claims, types] = await Promise.all([api(request, session, { method: 'GET', url: `/users/${user.id}/claims` }), api(request, session, { method: 'GET', url: '/claim-types' })])
    if (claims.statusCode === 401 || types.statusCode === 401) return sessionEnded(reply)
    // A reading that failed is not "none": the page would show a person without claims, or a form that can add none,
    // and somebody would act on what it shows. It says that something went wrong instead.
    if (claims.statusCode !== 200) return failed(request, reply, session, claims)
    if (types.statusCode !== 200) return failed(request, reply, session, types)
    const held = claims.json().claims as Record<string, string[]>
    const claimTypes = types.json().items as ClaimType[]

    const facts = `<dl class="facts">
<dt>${escapeHtml(t('manage.fact.status'))}</dt><dd>${statusBadge(t, user.status)}${user.isAdmin ? ` ${badge('admin', t('manage.badge.admin'))}` : ''}</dd>
${user.lockedAt ? `<dt>${escapeHtml(t('manage.fact.locked'))}</dt><dd>${escapeHtml(formatTime(user.lockedAt, language))}<br><span class="muted">${escapeHtml(await lockedBy(request, session, user))}</span></dd>
` : ''}<dt>${escapeHtml(t('manage.fact.lastSignIn'))}</dt><dd>${user.lastLoginAt ? escapeHtml(formatTime(user.lastLoginAt, language)) : escapeHtml(t('manage.never'))}</dd>
<dt>${escapeHtml(t('manage.fact.created'))}</dt><dd>${escapeHtml(formatTime(user.createdAt, language))}</dd>
<dt>${escapeHtml(t('manage.fact.email'))}</dt><dd>${escapeHtml(t(user.status === 'created' ? 'manage.no' : 'manage.yes'))}</dd>
<dt>${escapeHtml(t('manage.fact.phone'))}</dt><dd>${user.phone ? escapeHtml(t(user.phoneVerifiedAt ? 'manage.yes' : 'manage.no')) : escapeHtml(t('manage.none'))}</dd>
${user.phoneSetByUserAt ? `<dt>${escapeHtml(t('manage.fact.phoneOwn'))}</dt><dd>${escapeHtml(formatTime(user.phoneSetByUserAt, language))}<br><span class="muted">${escapeHtml(t('manage.fact.phoneOwnNote'))}</span></dd>
` : ''}${user.languageSetByUserAt ? `<dt>${escapeHtml(t('manage.fact.languageOwn'))}</dt><dd>${escapeHtml(formatTime(user.languageSetByUserAt, language))}<br><span class="muted">${escapeHtml(t('manage.fact.languageOwnNote'))}</span></dd>
` : ''}${user.picture ? `<dt>${escapeHtml(t('manage.fact.picture'))}</dt><dd><img class="avatar" src="${escapeHtml(user.picture)}" alt="${escapeHtml(t('manage.picture.alt', { name: fullName(user) || user.email }))}" width="96" height="96"><span class="muted">${escapeHtml(t('manage.picture.note'))}</span>
<form class="below" method="post" action="${escapeHtml(withList(`${BASE}/${user.id}/picture/remove`, request.query))}"><button type="submit" class="secondary">${escapeHtml(t('manage.picture.remove'))}</button></form></dd>
` : ''}</dl>`

    // The form opens with the claims the person has, and remembers them. One that came back from the browser says
    // what is in it now and what it showed at first: that is not read again, or a claim that was changed elsewhere
    // in the meantime would look like one the administrator had edited.
    const now = Object.entries(held).map(([key, values]) => [key, values.join('\n')] as const)
    const claimsForm: ClaimsForm = extra.claims ?? { fields: new Map(now), shown: new Map(now) }

    // The way back leads to the list as it was left, at the row of this user: every page of the user carries the view along.
    const back = backToList(request.query, user.id)
    const content = `<p>${link(back, `← ${t(cameFromView(request.query) ? 'manage.user.backToList' : 'manage.user.back')}`)}</p>
<h1>${escapeHtml(fullName(user) || user.email)}</h1>
<div class="panel">${facts}</div>

<h2>${escapeHtml(t('manage.actions.title'))}</h2>
${actionButtons(user, t, request.query)}

${userForm(t, { action: withList(`${BASE}/${user.id}`, request.query), back, submit: t('manage.user.save'), profile: extra.profile ?? profileOf(user), claims: claimsForm, claimTypes, errors: extra.errors, focus: extra.focus })}

${await userPanels(ctx, request, session, user)}`

    if (user.picture) allowPictures(reply, ui.pages.contentSecurityPolicy)
    const html = page(request, reply, session, 'users', fullName(user) || user.email, content)
    return reply.code(extra.status ?? 200).type('text/html').send(extra.error ? withFlash(html, extra.error) : html)
  }

  const loadUser = async (request: FastifyRequest, reply: FastifyReply, session: ManageSession, id: string) => {
    if (!UUID.test(id)) return { response: notFound(request, reply, session) }
    const response = await api(request, session, { method: 'GET', url: `/users/${id}` })
    if (response.statusCode === 401) return { response: sessionEnded(reply) }
    if (response.statusCode === 404) return { response: notFound(request, reply, session) }
    if (response.statusCode !== 200) return { response: failed(request, reply, session, response) }
    return { user: response.json() as ApiUser }
  }

  app.get<{ Params: { id: string } }>(`${BASE}/:id`, async (request, reply) => {
    const session = requireSession(request, reply)
    if (!session) return reply
    const { user, response } = await loadUser(request, reply, session, request.params.id)
    return user ? detail(request, reply, session, user) : response
  })

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(`${BASE}/:id`, async (request, reply) => {
    const session = requireSession(request, reply)
    if (!session) return reply
    const { user, response: stop } = await loadUser(request, reply, session, request.params.id)
    if (!user) return stop
    const { t } = viewFor(request, session)
    const profile = profileFrom(request.body)
    const claims = claimsFrom(request.body)
    const changed = changeClaims(request.body, claims)
    if (changed) return detail(request, reply, session, user, { profile, claims, ...changed })

    const wanted = changedClaims(claims)
    // What the person has now, only to say afterwards whether anything was changed.
    const before = Object.keys(wanted).length > 0 ? await api(request, session, { method: 'GET', url: `/users/${user.id}/claims` }) : undefined
    if (before?.statusCode === 401) return sessionEnded(reply)
    const held = (before?.statusCode === 200 ? before.json().claims : {}) as Record<string, string[]>

    const response = await api(request, session, {
      method: 'PATCH',
      url: `/users/${user.id}`,
      body: {
        firstName: profile.firstName,
        lastName: profile.lastName,
        email: profile.email,
        phone: profile.phone || null,
        ...(profile.language ? { language: profile.language } : {}),
        isAdmin: profile.isAdmin,
        ...(Object.keys(wanted).length > 0 ? { claims: wanted } : {}),
      },
    })
    if (response.statusCode === 401) return sessionEnded(reply)
    if (response.statusCode === 200) {
      const saved = response.json() as ApiUser
      const claimsChanged = Object.entries(wanted).some(([key, values]) => {
        const had = Object.hasOwn(held, key) ? held[key]! : []
        return values.length !== had.length || values.some((value) => !had.includes(value))
      })
      return redirectWith(
        reply,
        withList(`${BASE}/${user.id}`, request.query),
        saved.updatedAt === user.updatedAt && !claimsChanged ? { kind: 'ok', key: 'manage.user.unchanged' } : { kind: 'ok', key: 'manage.user.saved', values: { name: fullName(saved) || saved.email } },
      )
    }
    if (response.statusCode === 404) return notFound(request, reply, session)

    const body = response.json()
    const errors = formErrors(body, claims)
    return detail(request, reply, session, user, { profile, claims, errors, ...refusal(t, response, body, errors) })
  })

  registerUserActions(app, ctx)
}
