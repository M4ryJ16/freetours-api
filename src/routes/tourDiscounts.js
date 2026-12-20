// Registered with prefix '/tours', so final paths are
// /tours/:tourId/discounts ...
//
// Percentage discounts applied to the TOTAL cost of a booking (price x
// adults). See tables/tour_discounts.sql. Reading is public (active
// discounts only); with a valid x-publish-key and ?all=true the admin panel
// also gets inactive ones. All writes need x-publish-key.
import { config } from '#config/env.js'

const percentageSchema = { type: 'number', exclusiveMinimum: 0, maximum: 100 }

const createSchema = {
  body: {
    type: 'object',
    required: ['title', 'percentage'],
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 255 },
      description: { type: 'string', maxLength: 2000 },
      percentage: percentageSchema,
      isActive: { type: 'boolean' }
    },
    additionalProperties: false
  }
}

const updateSchema = {
  body: {
    type: 'object',
    minProperties: 1,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 255 },
      description: { type: 'string', maxLength: 2000 },
      percentage: percentageSchema,
      isActive: { type: 'boolean' }
    },
    additionalProperties: false
  }
}

const round2 = (n) => Math.round(n * 100) / 100

export default async function tourDiscountRoutes(fastify) {
  const { pg } = fastify

  fastify.get('/:tourId/discounts', {
    schema: {
      querystring: {
        type: 'object',
        properties: { all: { type: 'boolean' } },
        additionalProperties: false
      }
    }
  }, async (request, reply) => {
    const { tourId } = request.params
    const { all = false } = request.query
    const key = request.headers['x-publish-key']
    const publisher = Boolean(key) && key === config.publishKey

    if (all && !publisher) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Listing inactive discounts requires a valid x-publish-key header.'
      })
    }

    const tour = await pg.query('SELECT id FROM tours WHERE id = $1', [tourId])
    if (!tour.rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Tour not found.' })
    }

    const { rows } = await pg.query(
      `SELECT * FROM tour_discounts
       WHERE tour_id = $1 ${all ? '' : 'AND is_active = true'}
       ORDER BY percentage DESC, created_at ASC`,
      [tourId]
    )
    return rows
  })

  fastify.post('/:tourId/discounts', {
    schema: createSchema,
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { tourId } = request.params
    const { title, description, percentage, isActive = true } = request.body

    const tour = await pg.query('SELECT id FROM tours WHERE id = $1', [tourId])
    if (!tour.rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Tour not found.' })
    }

    const { rows } = await pg.query(
      `INSERT INTO tour_discounts (tour_id, title, description, percentage, is_active)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [tourId, title.trim(), description?.trim() || null, round2(percentage), isActive]
    )
    reply.code(201)
    return rows[0]
  })

  fastify.patch('/:tourId/discounts/:discountId', {
    schema: updateSchema,
    preHandler: fastify.requirePublishKey
  }, async (request, reply) => {
    const { tourId, discountId } = request.params
    const body = { ...request.body }
    if (body.title !== undefined) body.title = body.title.trim()
    if (body.description !== undefined) body.description = body.description.trim() || null
    if (body.percentage !== undefined) body.percentage = round2(body.percentage)

    const fieldMap = { title: 'title', description: 'description', percentage: 'percentage', isActive: 'is_active' }
    const sets = []
    const values = []
    for (const [key, column] of Object.entries(fieldMap)) {
      if (body[key] !== undefined) {
        values.push(body[key])
        sets.push(`${column} = $${values.length}`)
      }
    }
    values.push(discountId, tourId)

    const { rows } = await pg.query(
      `UPDATE tour_discounts SET ${sets.join(', ')}
       WHERE id = $${values.length - 1} AND tour_id = $${values.length}
       RETURNING *`,
      values
    )
    if (!rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Discount not found.' })
    }
    return rows[0]
  })

  // Hard delete is safe: bookings keep their own snapshot of the discount
  // (title + percentage), so history isn't affected.
  fastify.delete('/:tourId/discounts/:discountId', { preHandler: fastify.requirePublishKey }, async (request, reply) => {
    const { tourId, discountId } = request.params
    const { rows } = await pg.query(
      'DELETE FROM tour_discounts WHERE id = $1 AND tour_id = $2 RETURNING id',
      [discountId, tourId]
    )
    if (!rows.length) {
      return reply.code(404).send({ error: 'Not Found', message: 'Discount not found.' })
    }
    return { message: 'Discount removed.' }
  })
}
