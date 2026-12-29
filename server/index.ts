import { Pool } from 'pg'
import { bootstrapAdmin } from './accounts.ts'
import { createApp } from './app.ts'
import { expireRooms } from './rooms.ts'
import { migrate } from './db.ts'
import { purgeChat } from './chat.ts'
import { purgeLinks } from './links.ts'
import { maintainAvatars } from './avatars.ts'
import { avatarStorage } from './minio.ts'
import { telegramAvatar } from './telegram-avatar.ts'
import { startNotifications } from './notifications.ts'

const pool = new Pool({ connectionTimeoutMillis: 5000, statement_timeout: 10000 })
pool.on('error', (err) => console.error('PostgreSQL pool error', err.name))

async function main() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, NODE_ENV, APP_ORIGIN, PORT } = process.env
  const production = NODE_ENV === 'production'
  const storage = avatarStorage(process.env)
  const avatars = storage && {
    storage,
    telegram: telegramAvatar(process.env.TG_BOT_TOKEN, process.env.TG_AVATAR_SOCKET),
  }
  const app = createApp(pool, {
    avatars,
    production,
    origin: APP_ORIGIN,
    alternateOrigin: process.env.APP_ORIGIN_ALT,
    telegramToken: process.env.TG_BOT_TOKEN,
  })
  await migrate(pool)
  if (production || ADMIN_EMAIL || ADMIN_PASSWORD) {
    await bootstrapAdmin(pool, ADMIN_EMAIL ?? '', ADMIN_PASSWORD ?? '')
  }
  const port = Number(PORT ?? 3000)
  const server = app.listen(port, () => console.log(`Listening on port ${port}`))
  const stopNotifications = startNotifications(pool, process.env.TG_NOTIFICATIONS_SOCKET)
  let ticking = false
  const tick = async () => {
    if (ticking) return
    ticking = true
    try {
      await expireRooms(pool)
    } catch (err) {
      console.error('Clock update failed', err instanceof Error ? err.name : 'unknown')
    } finally {
      ticking = false
    }
  }
  void tick()
  const interval = setInterval(tick, 1000)
  function cleanup() {
    if (avatars) void maintainAvatars(pool, avatars).catch(() => console.error('Avatar cleanup failed'))
    void purgeChat(pool).catch(() => console.error('Chat cleanup failed'))
    void purgeLinks(pool).catch(() => console.error('Link cleanup failed'))
    void pool
      .query('DELETE FROM telegram_logins WHERE expires_at<=now()')
      .catch(() => console.error('Login cleanup failed'))
  }
  cleanup()
  const cleanupInterval = setInterval(cleanup, 15 * 60 * 1000)
  const stop = () => {
    clearInterval(interval)
    clearInterval(cleanupInterval)
    stopNotifications()
    server.close(() => void pool.end())
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

main().catch(async (err) => {
  console.error('Startup failed', err.code ?? err.message)
  await pool.end()
  process.exitCode = 1
})
