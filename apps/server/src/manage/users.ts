import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { allowPictures } from '../pictures/show.js'
import { escapeHtml } from '../ui/pages.js'
import { lines } from './common.js'
import { MANAGE_PATH } from './constants.js'
import type { ManageContext, ManageSession } from './context.js'
import { badge, checkbox, field, link, select } from './html.js'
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
  /** What the field of a claim the person has showed when the page was opened. */
  shown: Map<string, string>
  /** The claim types whose box "Include" is ticked: the claims the person is to have. */
  included: Set<string>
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

/**
 * The claims as the form sent them: for each claim type a field `claim_<type>`, the box `include_<type>` when it is
 * ticked, and `was_<type>` with what the field showed at first, for a claim the person has.
 */
const claimsFrom = (body: Record<string, unknown> | undefined): ClaimsForm => {
  const claims: ClaimsForm = { fields: new Map(), shown: new Map(), included: new Set() }
  for (const [name, value] of Object.entries(body ?? {})) {
    const [, kind, key] = /^(claim|was|include)_(.+)$/.exec(name) ?? []
    if (!key || !CLAIM_KEY.test(key) || typeof value !== 'string') continue
    if (kind === 'include') claims.included.add(key)
    else (kind === 'claim' ? claims.fields : claims.shown).set(key, value)
  }
  // A box that is ticked has a field, also where none came along: an empty one, which the form then asks to fill.
  for (const key of claims.included) if (!claims.fields.has(key)) claims.fields.set(key, '')
  return claims
}

/**
 * The form as the page opens it: a ticked box and a filled field for each claim the person has, and what each field
 * shows remembered. A claim of one value is in a field of one line, which cannot hold a line break and drops it: a
 * value with one, which the API accepts, is remembered as the browser will send it back, or it would look edited in
 * a form nobody touched.
 */
const claimsOf = (held: Record<string, string[]>, claimTypes: ClaimType[] = []): ClaimsForm => {
  const oneLine = new Set(claimTypes.filter((type) => !type.multiValued).map((type) => type.key))
  const now = Object.entries(held).map(([key, values]) => [key, oneLine.has(key) ? values.join('').replace(/[\r\n]+/g, '') : values.join('\n')] as const)
  return { fields: new Map(now), shown: new Map(now), included: new Set(now.map(([key]) => key)) }
}

/** The claims the person has and whose box was unticked: saving removes them. */
const removedFrom = (claims: ClaimsForm) => [...claims.shown.keys()].filter((key) => claims.fields.has(key) && !claims.included.has(key))

/**
 * What the box and the field of a row say against each other, by claim type. The pages have no script, so a field
 * cannot be closed while its box is not ticked, and the form has to say what it makes of the two. It never guesses: a
 * ticked box without a value saves nothing, and neither does a value beside a box that is not ticked. A value that
 * was dropped without a word is what #128 was about.
 */
const claimProblems = (claims: ClaimsForm) => {
  const problems = new Map<string, 'manage.claims.valueMissing' | 'manage.claims.notIncluded'>()
  for (const [key, value] of claims.fields) {
    const empty = lines(value).length === 0
    if (claims.included.has(key) && empty) problems.set(key, 'manage.claims.valueMissing')
    // Not ticked, and the person has the claim: it is removed, whatever the field holds. The box decides.
    else if (!claims.included.has(key) && !empty && !claims.shown.has(key)) problems.set(key, 'manage.claims.notIncluded')
  }
  return problems
}

/**
 * What saving sends to the API: the claims the administrator changed, and no other. A ticked row whose field still
 * holds what it showed at first is not mentioned; a claim the person has and whose box was unticked gets no values.
 * Of a claim type that is gone nothing can be removed any more: the API would only refuse the whole form for it.
 */
const changedClaims = (claims: ClaimsForm, known?: Set<string>) => {
  const wanted: Record<string, string[]> = {}
  for (const key of removedFrom(claims)) if (!known || known.has(key)) wanted[key] = []
  for (const [key, value] of claims.fields) {
    if (!claims.included.has(key)) continue
    const values = [...new Set(lines(value))]
    const shown = claims.shown.get(key)
    if (shown === undefined ? values.length > 0 : lines(shown).join('\n') !== lines(value).join('\n')) wanted[key] = values
  }
  return wanted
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
   * The claims of the form: a row for every claim type, by name, with a box that says whether the person has the claim
   * and the field for its values. A type that was deleted while the form was open keeps its row as long as something
   * is in it, so that what the API says about it has a place. What each field showed at first goes along unseen.
   *
   * A form that came back from the browser is shown as it was typed, line for line. Lines in the field of a claim that
   * takes one value were typed while the type took several, and the type was changed since: they stay lines, in a field
   * of several, and are never joined into one value that nobody typed. The API then says that the claim takes one.
   */
  const claimsSection = (t: ReturnType<typeof viewFor>['t'], heading: 'h2' | 'h3', claimTypes: ClaimType[], claims: ClaimsForm, errors: Map<string, string>) => {
    const title = `<${heading}>${escapeHtml(t('manage.claims.title'))}</${heading}>`
    const known = new Set(claimTypes.map((type) => type.key))
    const rows: ClaimType[] = [
      ...claimTypes,
      ...[...claims.fields]
        .filter(([key, value]) => !known.has(key) && (claims.included.has(key) || lines(value).length > 0))
        // Whether a type that is gone took several values is not known any more: its field keeps every line.
        .map(([key]) => ({ key, description: '', valuePattern: null, multiValued: true })),
    ].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    if (rows.length === 0) return `<section>\n${title}\n<p class="muted">${escapeHtml(t('manage.claims.none'))}</p>\n</section>`

    // The page opens at the first row that has something wrong with it: in a long list it is not on the screen otherwise.
    const focus = rows.find((type) => errors.has(type.key))?.key
    const body = rows
      .map((type) => {
        const id = `claim_${type.key}`
        const value = claims.fields.get(type.key) ?? ''
        const several = type.multiValued || /[\r\n]/.test(value)
        const shown = claims.shown.get(type.key)
        const error = errors.get(type.key)
        const state = `${error ? ' aria-invalid="true"' : ''}${focus === type.key ? ' autofocus' : ''}`
        const hint = [type.valuePattern ? t('manage.claims.format', { pattern: type.valuePattern }) : '', type.multiValued && known.has(type.key) ? t('manage.claims.perLine') : ''].filter(Boolean).join(' · ')
        return `<tr>
<td><label class="include"><input type="checkbox" name="include_${escapeHtml(type.key)}" aria-label="${escapeHtml(t('manage.claims.includeNamed', { claim: type.key }))}"${claims.included.has(type.key) ? ' checked' : ''}></label></td>
<th scope="row"><label for="${escapeHtml(id)}">${escapeHtml(type.key)}</label>${type.description ? `<small class="muted">${escapeHtml(type.description)}</small>` : ''}</th>
<td>${
          several
            ? `<textarea id="${escapeHtml(id)}" name="${escapeHtml(id)}" rows="${Math.max(2, value.split('\n').length + 1)}"${state}>${escapeHtml(value)}</textarea>`
            : `<input id="${escapeHtml(id)}" name="${escapeHtml(id)}" type="text" value="${escapeHtml(value)}"${state}>`
        }
${hint ? `<small class="muted">${escapeHtml(hint)}</small>` : ''}${error ? `<small class="field-error">${escapeHtml(error)}</small>` : ''}${shown === undefined ? '' : `<input type="hidden" name="was_${escapeHtml(type.key)}" value="${escapeHtml(shown)}">`}</td>
</tr>`
      })
      .join('\n')

    return `<section>
${title}
<p class="muted">${escapeHtml(t('manage.claims.help'))}</p>
<table class="claims">
<thead><tr><th scope="col">${escapeHtml(t('manage.claims.include'))}</th><th scope="col">${escapeHtml(t('manage.claims.name'))}</th><th scope="col">${escapeHtml(t('manage.claims.value'))}</th></tr></thead>
<tbody>
${body}
</tbody></table>
</section>`
  }

  /**
   * Profile and claims in one form. Its heading has the two buttons beside it, "Cancel" and the one that sends the
   * form, and stays in sight while the form is scrolled: the list of claims is as long as there are claim types. The
   * button is the only one of the form, so it is the one the Enter key presses.
   */
  const userForm = (
    t: ReturnType<typeof viewFor>['t'],
    options: {
      action: string
      /** The heading of the form, and whether it is the heading of the page as well. */
      title: string
      level: 1 | 2
      /** Where "Cancel" leads: the list as it was left. */
      back: string
      submit: string
      creating?: boolean
      profile: ProfileForm
      claims: ClaimsForm
      claimTypes: ClaimType[]
      errors?: FormErrors
    },
  ) => {
    const part = options.level === 1 ? 'h2' : 'h3'
    return `<div class="panel"><form class="parts" method="post" action="${escapeHtml(options.action)}">
<div class="form-head"><h${options.level}>${escapeHtml(options.title)}</h${options.level}><div class="buttons">${link(options.back, t('manage.cancel'), 'button secondary')} <button type="submit">${escapeHtml(options.submit)}</button></div></div>
<section>
<${part}>${escapeHtml(t('manage.user.profile'))}</${part}>
<div class="fields">
${profileFields(t, options.profile, options.errors?.profile ?? {}, options.creating)}
</div>
</section>
${claimsSection(t, part, options.claimTypes, options.claims, options.errors?.claims ?? new Map())}
</form></div>`
  }

  /** What a form that was refused says above itself, and the status it is answered with. */
  const refusal = (t: ReturnType<typeof viewFor>['t'], response: { statusCode: number }, body: unknown, errors: { loose: boolean }) => ({
    error: response.statusCode === 400 && !errors.loose ? t('manage.form.invalid') : t('manage.form.failed', { reason: problemText(body) }),
    status: response.statusCode === 400 ? 422 : response.statusCode,
  })

  /** What a form says that was not sent to the API, because a box and its field say different things. */
  const unsent = (t: ReturnType<typeof viewFor>['t'], problems: ReturnType<typeof claimProblems>) => ({
    errors: { profile: {}, claims: new Map([...problems].map(([key, problem]) => [key, t(problem)])) },
    error: t('manage.form.invalid'),
    status: 422,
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
    extra: { errors?: FormErrors; error?: string; status?: number } = {},
  ) => {
    const { t } = viewFor(request, session)
    const types = await api(request, session, { method: 'GET', url: '/claim-types' })
    if (types.statusCode === 401) return sessionEnded(reply)
    // Without the claim types the form could offer no claim, and would look like the form of an installation that has none.
    if (types.statusCode !== 200) return failed(request, reply, session, types)
    const claimTypes = types.json().items as ClaimType[]

    const back = backToList(request.query)
    const content = `<p>${link(back, `← ${t(cameFromView(request.query) ? 'manage.user.backToList' : 'manage.user.back')}`)}</p>
${userForm(t, { action: withList(BASE, request.query), title: t('manage.create.title'), level: 1, back, submit: t('manage.create.submit'), creating: true, ...form, claimTypes, errors: extra.errors })}`
    const html = page(request, reply, session, 'users', t('manage.create.title'), content)
    return reply.code(extra.status ?? 200).type('text/html').send(extra.error ? withFlash(html, extra.error) : html)
  }

  app.get(`${BASE}/new`, async (request, reply) => {
    const session = requireSession(request, reply)
    if (!session) return reply
    return createPage(request, reply, session, { profile: emptyProfile(), claims: claimsOf({}) })
  })

  app.post<{ Body: Record<string, unknown> }>(BASE, async (request, reply) => {
    const session = requireSession(request, reply)
    if (!session) return reply
    const { t } = viewFor(request, session)
    const profile = profileFrom(request.body)
    // Somebody who does not exist yet has no claims: there is nothing a field showed at first, and nothing to remove.
    const claims: ClaimsForm = { ...claimsFrom(request.body), shown: new Map() }
    const problems = claimProblems(claims)
    if (problems.size > 0) return createPage(request, reply, session, { profile, claims }, unsent(t, problems))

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
    extra: { profile?: ProfileForm; claims?: ClaimsForm; errors?: FormErrors; error?: string; status?: number } = {},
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
    const claimsForm = extra.claims ?? claimsOf(held, claimTypes)

    // The way back leads to the list as it was left, at the row of this user: every page of the user carries the view along.
    const back = backToList(request.query, user.id)
    const content = `<p>${link(back, `← ${t(cameFromView(request.query) ? 'manage.user.backToList' : 'manage.user.back')}`)}</p>
<h1>${escapeHtml(fullName(user) || user.email)}</h1>
<div class="panel">${facts}</div>

<h2>${escapeHtml(t('manage.actions.title'))}</h2>
${actionButtons(user, t, request.query)}

${userForm(t, { action: withList(`${BASE}/${user.id}`, request.query), title: t('manage.user.edit'), level: 2, back, submit: t('manage.user.save'), profile: extra.profile ?? profileOf(user), claims: claimsForm, claimTypes, errors: extra.errors })}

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
    const problems = claimProblems(claims)
    if (problems.size > 0) return detail(request, reply, session, user, { profile, claims, ...unsent(t, problems) })

    // Which claim types there are, only where a claim is to be removed: one whose type is gone has gone with it.
    const types = removedFrom(claims).length > 0 ? await api(request, session, { method: 'GET', url: '/claim-types' }) : undefined
    if (types?.statusCode === 401) return sessionEnded(reply)
    if (types && types.statusCode !== 200) return failed(request, reply, session, types)
    const wanted = changedClaims(claims, types && new Set((types.json().items as ClaimType[]).map((type) => type.key)))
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
