// Registered with prefix '/places', so final paths are
// /places, /places/:id, /places/:placeId/posts ...
//
// Interactive Dublin map: points of interest (pois) plus a mini-blog of
// entries (poi_posts) with images (poi_post_images) for each one. See
// tables/pois.sql, tables/poi_posts.sql and tables/poi_post_images.sql.
//
// Reading is public (x-api-key only) and only returns published content.
// Sending a valid x-publish-key on a GET additionally returns unpublished
// places/posts — that's what the admin panel does. Every write requires
// x-publish-key, same as tours/gallery/images.
import { config } from '#config/env.js'

const CATEGORIES = ['historia', 'cultura', 'comida', 'pub', 'naturaleza', 'compras', 'otros']

const SLUG_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$'

const placeProperties = {
  name: { type: 'string', minLength: 1, maxLength: 255 },
  slug: { type: 'string', minLength: 1, maxLength: 160, pattern: SLUG_PATTERN },
  category: { type: 'string', enum: CATEGORIES },
  summary: { type: 'string', maxLength: 5000 },
  address: { type: 'string', maxLength: 500 },
  lat: { type: 'number', minimum: -90, maximum: 90 },
  lng: { type: 'number', minimum: -180, maximum: 180 },
  osmId: { type: 'string', maxLength: 255 },
  coverImageId: { type: ['string', 'null'], format: 'uuid' },
  position: { type: 'integer', minimum: 0 },
  isPublished: { type: 'boolean' }
}

const placeCreateSchema = {
  body: {
    type: 'object',
    required: ['name', 'lat', 'lng'],
    properties: placeProperties,
    additionalProperties: false
  }
}

const placeUpdateSchema = {
  body: {
    type: 'object',
    minProperties: 1,
    properties: placeProperties,
    additionalProperties: false
  }
}

const postCreateSchema = {
  body: {
    type: 'object',
    required: ['title'],
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 255 },
      body: { type: 'string', maxLength: 50000 },
      isPublished: { type: 'boolean' }
    },
    additionalProperties: false
  }
}

const postUpdateSchema = {
  body: {
    type: 'object',
    minProperties: 1,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 255 },
      body: { type: 'string', maxLength: 50000 },
      isPublished: { type: 'boolean' }
    },
    additionalProperties: false
  }
}

const postImageCreateSchema = {
  body: {
    type: 'object',
    required: ['imageId'],
    properties: {
      imageId: { type: 'string', format: 'uuid' },
      caption: { type: 'string', maxLength: 1000 },
      position: { type: 'integer', minimum: 0 }
    },
    additionalProperties: false
  }
}

const postImageUpdateSchema = {
  body: {
    type: 'object',
    minProperties: 1,
    properties: {
      caption: { type: 'string', maxLength: 1000 },
      position: { type: 'integer', minimum: 0 }
    },
    additionalProperties: false
  }
}

const placeSelect = `
  p.id, p.slug, p.name, p.category, p.summary, p.address, p.lat, p.lng, p.osm_id,
  p.cover_image_id, p.position, p.is_published, p.created_at, p.updated_at,
  ci.url AS cover_url, ci.alt AS cover_alt
`

function slugify(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120) || 'lugar'
}

// True when the request carries a valid x-publish-key (admin panel).
function isPublisher(request) {
  const key = request.headers['x-publish-key']
  return Boolean(key) && key === config.publishKey
}

export default async function placeRoutes(fastify) {
  const { pg } = fastify

  // Finds a slug that isn't used by another place, appending -2, -3, ...
  async function uniqueSlug(base, excludeId = null) {
    let slug = base
    let n = 1
    for (;;) {
      const { rows } = await pg.query(
        'SELECT 1 FROM pois WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2::uuid)',
        [slug, excludeId]
      )
      if (!rows.length) return slug
      n += 1
      slug = `${base}-${n}`.slice(0, 160)
    }
  }

  async function loadPlace(id) {
    const { rows } = await pg.query(
      `SELECT ${placeSelect}
       FROM pois p
       LEFT JOIN images ci ON ci.id = p.cover_image_id
       WHERE p.id = $1`,
      [id]
    )
    return rows[0]
  }

  // ----------------------------------------------------------------------
  // Places
  // ----------------------------------------------------------------------

  // List. Public: published only. With a valid x-publish-key and
  // ?all=true: everything, including unpublished places.
  fastify.get('/', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          all: { type: 'boolean' },
          category: { type: 'string', enum: CATEGORIES }
        },
        additionalProperties: false
      }
    }
  }, async (request, reply) => {
    const { all = false, category } = request.query
    const publisher = isPublisher(request)

    if (all && !publisher) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Listing unpublished places requires a valid x-publish-key header.'
      })
    }

    const conditions = []
    const values = []
    if (!all) conditions.push('p.is_published = true')
    if (category) {
      values.push(category)
      conditions.push(`p.category = $${values.length}`)
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const postFilter = all ? '' : 'AND pp.is_published = true'

    const { rows } = await pg.query(
      `SELECT ${placeSelect},
              (SELECT COUNT(*)::int FROM poi_posts pp WHERE pp.poi_id = p.id ${postFilter}) AS post_count
       FROM pois p
       LEFT JOIN images ci ON ci.id = p.cover_image_id
       ${where}
       ORDER BY p.position ASC, p.name ASC`,
      values
    )
    return rows
  })

  // Detail by uuid or slug, including the mini-blog posts (newest first)
  // and each post's images.
  fastify.get('/:id', async (request, reply) => {
    const { id } = request.params
    const publisher = isPublisher(request)

    const found = await pg.query(
      `SELECT ${placeSelect}
       FROM pois p
       LEFT JOIN images ci ON ci.id = p.cover_image_id
       WHERE p.id::text = $1 OR p.slug = $1`,
      [id]
    )
    const place = found.rows[0]
    if (!place || (!place.is_published && !publisher)) {
      return reply.code(404).send({ error: 'Not Found', message: 'Place not found.' })
    }

    const postFilter = publisher ? '' : 'AND pp.is_published = true'
    const { rows: posts } = await pg.query(
      `SELECT pp.id, pp.title, pp.body, pp.is_published, pp.created_at, pp.updated_at,
              COALESCE((
                SELECT json_agg(jsonb_build_object(
                  'link_id', l.id, 'image_id', i.id, 'url', i.url, 'alt', i.alt,
                  'caption', l.caption, 'position', l.position
                ) ORDER BY l.position ASC, l.created_at ASC)
                FROM poi_post_images l
                JOIN images i ON i.id = l.image_id
                WHERE l.post_id = pp.id
              ), '[]') AS images
       FROM poi_posts pp
       WHERE pp.poi_id = $1 ${postFilter}
       ORDER BY pp.created_at DESC`,
      [place.id]
    )

    return { ...place, posts }
  })

  fastify.post('/', { schema: placeCreateSchema, preHandler: fastify.requirePublishKey }, async (request, reply) => {
    const {
      name, slug, category = 'otros', summary, address, lat, lng, osmId,
      coverImageId, position = 0, isPublished = true
    } = request.body

    const finalSlug = await uniqueSlug(slug ?? slugify(name))

    try {
      const { rows } = await pg.query(
        `INSERT INTO pois (slug, name, category, summary, address, lat, lng, osm_id, cover_image_id, position, is_published)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [finalSlug, name, category, summary ?? null, address ?? null, lat, lng, osmId ?? null, coverImageId ?? null, position, isPublished]
      )
      reply.code(201)
      return await loadPlace(rows[0].id)
    } catch (err) {
      if (err.code === '23503') {
        return reply.code(400).send({ error: 'Bad Request', message: 'coverImageId does not match an uploaded image.' })
      }
      if (err.code === '23505') {
        return reply.code(409).send({ error: 'Conflict', message: 'A place with that slug already exists.' })
      }
      throw err
    }
  })

  fastify.patch('/:id', {
    schema: {
      ...placeUpdateSchema,
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } }
    },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { id } = request.params
    const body = { ...request.body }

    if (body.slug !== undefined) {
      body.slug = await uniqueSlug(body.slug, id)
    }

    const fieldMap = {
      name: 'name',
      slug: 'slug',
      category: 'category',
      summary: 'summary',
      address: 'address',
      lat: 'lat',
      lng: 'lng',
      osmId: 'osm_id',
      coverImageId: 'cover_image_id',
      position: 'position',
      isPublished: 'is_published'
    }
    const sets = []
    const values = []
    for (const [key, column] of Object.entries(fieldMap)) {
      if (body[key] !== undefined) {
        values.push(body[key])
        sets.push(`${column} = $${values.length}`)
      }
    }
    if (!sets.length) {
      return reply.code(400).send({ error: 'Bad Request', message: 'No updatable fields provided.' })
    }
    values.push(id)

    try {
      const { rows } = await pg.query(
        `UPDATE pois SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING id`,
        values
      )
      if (!rows.length) {
        return reply.code(404).send({ error: 'Not Found', message: 'Place not found.' })
      }
      return await loadPlace(rows[0].id)
    } catch (err) {
      if (err.code === '23503') {
        return reply.code(400).send({ error: 'Bad Request', message: 'coverImageId does not match an uploaded image.' })
      }
      if (err.code === '23505') {
        return reply.code(409).send({ error: 'Conflict', message: 'A place with that slug already exists.' })
      }
      throw err
    }
  })

  // Hard delete: the place's posts and their image links go with it
  // (ON DELETE CASCADE). The image files themselves stay in `images`.
  fastify.delete('/:id', {
    schema: { params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { rows } = await pg.query('DELETE FROM pois WHERE id = $1 RETURNING id', [request.params.id])
    if (!rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Place not found.' })
    }
    return { message: 'Place deleted.' }
  })

  // ----------------------------------------------------------------------
  // Mini-blog posts
  // ----------------------------------------------------------------------

  const postParams = {
    type: 'object',
    properties: {
      placeId: { type: 'string', format: 'uuid' },
      postId: { type: 'string', format: 'uuid' },
      linkId: { type: 'string', format: 'uuid' }
    }
  }

  fastify.post('/:placeId/posts', {
    schema: { ...postCreateSchema, params: postParams },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { placeId } = request.params
    const { title, body = '', isPublished = true } = request.body

    const place = await pg.query('SELECT id FROM pois WHERE id = $1', [placeId])
    if (!place.rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Place not found.' })
    }

    const { rows } = await pg.query(
      `INSERT INTO poi_posts (poi_id, title, body, is_published)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [placeId, title, body, isPublished]
    )
    reply.code(201)
    return { ...rows[0], images: [] }
  })

  fastify.patch('/:placeId/posts/:postId', {
    schema: { ...postUpdateSchema, params: postParams },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { placeId, postId } = request.params

    const fieldMap = { title: 'title', body: 'body', isPublished: 'is_published' }
    const sets = []
    const values = []
    for (const [key, column] of Object.entries(fieldMap)) {
      if (request.body[key] !== undefined) {
        values.push(request.body[key])
        sets.push(`${column} = $${values.length}`)
      }
    }
    if (!sets.length) {
      return reply.code(400).send({ error: 'Bad Request', message: 'No updatable fields provided.' })
    }
    values.push(postId, placeId)

    const { rows } = await pg.query(
      `UPDATE poi_posts SET ${sets.join(', ')}
       WHERE id = $${values.length - 1} AND poi_id = $${values.length}
       RETURNING *`,
      values
    )
    if (!rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Post not found.' })
    }
    return rows[0]
  })

  fastify.delete('/:placeId/posts/:postId', {
    schema: { params: postParams },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { placeId, postId } = request.params
    const { rows } = await pg.query(
      'DELETE FROM poi_posts WHERE id = $1 AND poi_id = $2 RETURNING id',
      [postId, placeId]
    )
    if (!rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Post not found.' })
    }
    return { message: 'Post deleted.' }
  })

  // ----------------------------------------------------------------------
  // Post images — upload the file first via POST /images, then attach it
  // here by id (same two-step flow as the tour gallery).
  // ----------------------------------------------------------------------

  fastify.post('/:placeId/posts/:postId/images', {
    schema: { ...postImageCreateSchema, params: postParams },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { placeId, postId } = request.params
    const { imageId, caption, position = 0 } = request.body

    const post = await pg.query('SELECT id FROM poi_posts WHERE id = $1 AND poi_id = $2', [postId, placeId])
    if (!post.rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Post not found.' })
    }

    const image = await pg.query('SELECT id, url, alt FROM images WHERE id = $1', [imageId])
    if (!image.rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Image not found. Upload it via POST /images first.' })
    }

    try {
      const { rows } = await pg.query(
        `INSERT INTO poi_post_images (post_id, image_id, caption, position)
         VALUES ($1, $2, $3, $4)
         RETURNING id AS link_id, image_id, caption, position`,
        [postId, imageId, caption ?? null, position]
      )
      reply.code(201)
      return { ...rows[0], url: image.rows[0].url, alt: image.rows[0].alt }
    } catch (err) {
      if (err.code === '23505') {
        return reply.code(409).send({ error: 'Conflict', message: 'That image is already attached to this post.' })
      }
      throw err
    }
  })

  fastify.patch('/:placeId/posts/:postId/images/:linkId', {
    schema: { ...postImageUpdateSchema, params: postParams },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { placeId, postId, linkId } = request.params

    const sets = []
    const values = []
    if (request.body.caption !== undefined) {
      values.push(request.body.caption)
      sets.push(`caption = $${values.length}`)
    }
    if (request.body.position !== undefined) {
      values.push(request.body.position)
      sets.push(`position = $${values.length}`)
    }
    if (!sets.length) {
      return reply.code(400).send({ error: 'Bad Request', message: 'No updatable fields provided.' })
    }
    values.push(linkId, postId, placeId)

    const { rows } = await pg.query(
      `UPDATE poi_post_images l SET ${sets.join(', ')}
       FROM poi_posts pp
       WHERE l.id = $${values.length - 2} AND l.post_id = $${values.length - 1}
         AND pp.id = l.post_id AND pp.poi_id = $${values.length}
       RETURNING l.id AS link_id, l.image_id, l.caption, l.position`,
      values
    )
    if (!rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Post image not found.' })
    }
    return rows[0]
  })

  fastify.delete('/:placeId/posts/:postId/images/:linkId', {
    schema: { params: postParams },
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { placeId, postId, linkId } = request.params
    const { rows } = await pg.query(
      `DELETE FROM poi_post_images l
       USING poi_posts pp
       WHERE l.id = $1 AND l.post_id = $2 AND pp.id = l.post_id AND pp.poi_id = $3
       RETURNING l.id`,
      [linkId, postId, placeId]
    )
    if (!rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Post image not found.' })
    }
    return { message: 'Image removed from post.' }
  })
}
