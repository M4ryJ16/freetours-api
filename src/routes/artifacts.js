// Registered with prefix '/artifacts'. Key-protected links.
// /public/* never returns the target URL without the right key; everything
// else requires x-publish-key.
import crypto from 'node:crypto'

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O, 1/I/L
const randomCode = (n) => Array.from({ length: n }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')

// Keys are case-insensitive so they are easy to dictate and type.
const normalizeKey = (key) => key.trim().toUpperCase()
const digest = (value) => crypto.createHash('sha256').update(value).digest()
const sameKey = (a, b) => crypto.timingSafeEqual(digest(a), digest(b))

// Wrong-key limiter, per link, in memory (resets on restart).
const WINDOW_MS = 10 * 60 * 1000
const MAX_FAILURES = 20
const failures = new Map()

const fields = {
  name: { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' },
  targetUrl: { type: 'string', maxLength: 2000, pattern: '^[Hh][Tt][Tt][Pp][Ss]?://\\S+$' },
  accessKey: { type: 'string', minLength: 6, maxLength: 64, pattern: '^\\S+$' },
  expiresAt: { type: 'string', format: 'date-time' }
}
const body = (extra) => ({ body: { type: 'object', properties: fields, additionalProperties: false, ...extra } })

const notFound = (reply) => reply.code(404).send({ error: 'Not Found', message: 'Link not found.' })

export default async function artifactRoutes(fastify) {
  const { pg } = fastify
  const admin = { preHandler: fastify.requirePublishKey }

  const findBySlug = async (slug) => (await pg.query(
    'SELECT *, expires_at <= now() AS expired FROM artifacts WHERE slug = $1', [slug]
  )).rows[0]

  fastify.get('/public/:slug', async (request, reply) => {
    const item = await findBySlug(request.params.slug)
    if (!item) return notFound(reply)
    return { name: item.name, expiresAt: item.expires_at, expired: item.expired }
  })

  fastify.post('/public/:slug/unlock', {
    schema: {
      body: {
        type: 'object',
        required: ['key'],
        properties: { key: { type: 'string', maxLength: 64 } },
        additionalProperties: false
      }
    }
  }, async (request, reply) => {
    const item = await findBySlug(request.params.slug)
    if (!item) return notFound(reply)
    if (item.expired) return reply.code(410).send({ error: 'Gone', message: 'This link has expired.' })

    const now = Date.now()
    let entry = failures.get(item.id)
    if (!entry || entry.until <= now) entry = { count: 0, until: now + WINDOW_MS }
    if (entry.count >= MAX_FAILURES) {
      return reply.code(429).send({ error: 'Too Many Requests', message: 'Too many attempts.' })
    }
    if (!sameKey(normalizeKey(request.body.key), item.access_key)) {
      entry.count++
      failures.set(item.id, entry)
      return reply.code(403).send({ error: 'Forbidden', message: 'Wrong key.' })
    }
    return { url: item.target_url }
  })

  fastify.get('/', admin, async () =>
    (await pg.query('SELECT * FROM artifacts ORDER BY created_at DESC')).rows)

  fastify.post('/', { schema: body({ required: ['name', 'targetUrl', 'expiresAt'] }), ...admin }, async (request, reply) => {
    const { name, targetUrl, accessKey, expiresAt } = request.body
    const { rows } = await pg.query(
      `INSERT INTO artifacts (slug, name, target_url, access_key, expires_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [randomCode(10), name.trim(), targetUrl, accessKey ? normalizeKey(accessKey) : randomCode(8), expiresAt]
    )
    reply.code(201)
    return rows[0]
  })

  fastify.patch('/:id', { schema: body({ minProperties: 1 }), ...admin }, async (request, reply) => {
    const { name, targetUrl, accessKey, expiresAt } = request.body
    const { rows } = await pg.query(
      `UPDATE artifacts SET
         name = COALESCE($1, name), target_url = COALESCE($2, target_url),
         access_key = COALESCE($3, access_key), expires_at = COALESCE($4, expires_at)
       WHERE id = $5 RETURNING *`,
      [name?.trim(), targetUrl, accessKey && normalizeKey(accessKey), expiresAt, request.params.id]
    )
    if (!rows.length) return notFound(reply)
    failures.delete(rows[0].id)
    return rows[0]
  })

  fastify.delete('/:id', admin, async (request, reply) => {
    const { rowCount } = await pg.query('DELETE FROM artifacts WHERE id = $1', [request.params.id])
    if (!rowCount) return notFound(reply)
    return { message: 'Link deleted.' }
  })
}
