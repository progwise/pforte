import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Pages } from './pages.js'

/**
 * A script of pforte's own pages, as a file pforte serves. Its address contains a hash of its content, so the answer
 * for an address never changes, and the policy of a page that runs it allows that one address and no other: not a
 * second file of pforte, and nothing written into the page. A page says itself that it runs one (`allow`); every
 * other page keeps the policy without any script.
 */
export const servedScript = ({ name, source, issuer, ui }: { /** The first part of the file's name. */ name: string; source: string; issuer: string; ui: { pages: Pick<Pages, 'contentSecurityPolicy'> } }) => {
  const path = `/assets/${name}-${createHash('sha256').update(source).digest('hex').slice(0, 16)}.js`
  const policy = `${ui.pages.contentSecurityPolicy}; script-src ${new URL(issuer).origin}${path}`

  return {
    path,
    source,
    /** The policy of a page that runs the script: the one of every page, and this one file. */
    policy,
    /** Makes this answer a page that may run the script. */
    allow: (reply: FastifyReply) => reply.header('Content-Security-Policy', policy),
    /** The element that loads it, for the end of such a page. */
    tag: `<script src="${path}" defer></script>`,
    routes: async (app: FastifyInstance) => {
      app.get(path, async (_request, reply) =>
        reply
          .header('Cache-Control', 'public, max-age=31536000, immutable')
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cross-Origin-Resource-Policy', 'same-origin')
          .type('text/javascript; charset=utf-8')
          .send(source),
      )
    },
  }
}

export type ServedScript = ReturnType<typeof servedScript>
