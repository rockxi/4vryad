import { Pool } from 'pg'
import { bootstrapAdmin } from './accounts.ts'
import { createApp } from './app.ts'
import { migrate } from './db.ts'

const pool = new Pool({ connectionTimeoutMillis: 5000, statement_timeout: 10000 })
pool.on('error', (err) => console.error('PostgreSQL pool error', err.name))

async function main() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, NODE_ENV, APP_ORIGIN, PORT } = process.env
  const production = NODE_ENV === 'production'
  const app = createApp(pool, { production, origin: APP_ORIGIN })
  await migrate(pool)
  if (production || ADMIN_EMAIL || ADMIN_PASSWORD) {
    await bootstrapAdmin(pool, ADMIN_EMAIL ?? '', ADMIN_PASSWORD ?? '')
  }
  const port = Number(PORT ?? 3000)
  const server = app.listen(port, () => console.log(`Listening on port ${port}`))
  const stop = () => server.close(() => void pool.end())
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

main().catch(async (err) => {
  console.error('Startup failed', err.code ?? err.message)
  await pool.end()
  process.exitCode = 1
})
