import fp from 'fastify-plugin'
import pg from 'pg'
import { config } from '#config/env.js'

const { Pool } = pg

// NUMERIC (oid 1700) comes back from pg as a string by default. Prices and
// percentages are 2-decimal values, so a plain float is safe and keeps the
// JSON API returning numbers (15.5, not "15.50").
pg.types.setTypeParser(1700, (value) => parseFloat(value))

/**
 * Decorates the Fastify instance with `fastify.pg`, a shared connection
 * pool. Registered with fastify-plugin so the decoration is visible
 * across every encapsulated child context (all route files).
 */
export default fp(async function dbPlugin(fastify) {
  const pool = new Pool({ connectionString: config.databaseUrl })

  pool.on('error', (err) => {
    fastify.log.error({ err }, 'Unexpected error on idle PostgreSQL client')
  })

  fastify.decorate('pg', pool)

  fastify.addHook('onClose', async (instance) => {
    await instance.pg.end()
  })
})
