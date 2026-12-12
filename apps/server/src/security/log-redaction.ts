import type { FastifyRequest } from 'fastify'
import { PICTURES_PATH } from '../pictures/address.js'

/**
 * Query parameters whose values are secret or personal: the one-time token of an activation link, an
 * e-mail address, a hint that holds one, a signed token, a code. They are in the address of a request, so
 * they would end up in the access log of pforte and of anything that collects its logs.
 *
 * Also what somebody looked for in the list of users: the search, which is a name or an e-mail address, and the value
 * of a claim (`claimValue` in the administration, `claim` in the admin API, where the value follows the claim type).
 * The pages of a user carry the list along in their address, so without this the log would put what was searched for
 * beside the user who was opened and what was done to them.
 */
const SENSITIVE_PARAMETERS = ['token', 'email', 'login_hint', 'id_token_hint', 'code', 'client_secret', 'password', 'access_token', 'refresh_token', 'search', 'claimValue', 'claim']

/**
 * The path of a request without what is secret in it: the random part of the address of a picture. A picture is
 * served to whoever has its address, so a log with the address in it would hand out the picture.
 *
 * Everything below `/pictures/` is hidden, whether it is a picture or not, and the path is read as the router
 * reads it: an address written with `%70` for `p` is served as well.
 */
const redactPath = (path: string) => {
  let read = path
  try {
    read = decodeURIComponent(path)
  } catch {
    // Not an address the router serves: it answers 400.
  }
  return read.startsWith(`${PICTURES_PATH}/`) ? `${PICTURES_PATH}/REDACTED` : path
}

/** The address of a request with the address of a picture and the values of sensitive parameters replaced, for the log. */
export const redactUrl = (url: string) => {
  const queryStart = url.indexOf('?')
  if (queryStart === -1) return redactPath(url)
  const parameters = new URLSearchParams(url.slice(queryStart + 1))
  for (const name of SENSITIVE_PARAMETERS) {
    if (parameters.has(name)) parameters.set(name, 'REDACTED')
  }
  return `${redactPath(url.slice(0, queryStart))}?${parameters}`
}

/** How a request appears in the log: what Fastify logs by default, with the address redacted. */
export const logSerializers = {
  req: (request: FastifyRequest) => ({
    method: request.method,
    url: redactUrl(request.url),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  }),
}
