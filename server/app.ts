import express from 'express'
import type { ErrorRequestHandler } from 'express'
import helmet from 'helmet'
import path from 'node:path'
import type { Pool } from 'pg'
import { registerAccounts } from './accounts.ts'
import { avatarSync, registerAvatars, type Avatars } from './avatars.ts'
import { registerChat } from './chat.ts'
import { registerFriends } from './friends.ts'
import { HttpError } from './db.ts'
import { registerHistory } from './history.ts'
import { registerPractice } from './practice.ts'
import { registerPresence } from './presence.ts'
import { registerRooms } from './rooms.ts'
import { registerTournaments } from './tournaments.ts'

interface AppOptions {
  production: boolean
  origin?: string
  alternateOrigin?: string
  telegramToken?: string
  avatars?: Avatars
}

export function createApp(
  pool: Pool,
  { production, origin, alternateOrigin, telegramToken, avatars }: AppOptions,
) {
  const app = express()
  const allowedOrigins = new Set([origin, alternateOrigin].filter((s): s is string => !!s))
  if (production) {
    if (
      !origin ||
      [...allowedOrigins].some((s) => !s.startsWith('https://') || new URL(s).origin !== s)
    ) {
      throw new Error('APP_ORIGIN and any APP_ORIGIN_ALT must be HTTPS origins without trailing slashes')
    }
    app.set('trust proxy', 1) // Only nginx can reach the loopback-bound upstream.
  }

  const security = (mini: boolean) =>
    helmet({
      frameguard: mini ? false : { action: 'deny' },
      strictTransportSecurity: production,
      contentSecurityPolicy: {
        directives: {
          'worker-src': ["'self'", 'blob:'],
          'connect-src': ["'self'", 'blob:', 'data:'],
          'img-src': ["'self'", 'data:', 'blob:'],
          'frame-ancestors': mini
            ? ['https://web.telegram.org', 'https://webk.telegram.org', 'https://weba.telegram.org']
            : ["'none'"],
          'upgrade-insecure-requests': production ? [] : null,
        },
      },
    })
  const standard = security(false),
    embedded = security(true)
  app.use((req, res, next) => {
    if (req.path === '/' && req.query.tg === '1') return embedded(req, res, next)
    return standard(req, res, next)
  })

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    if (['GET', 'HEAD'].includes(req.method)) return next()
    const source = req.get('origin')
    const local =
      !production && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(source ?? '')
    if (
      (source && !allowedOrigins.has(source) && !local) ||
      req.get('sec-fetch-site') === 'cross-site'
    ) {
      throw new HttpError(403, 'Запрос с другого сайта отклонён')
    }
    if (req.method === 'PUT' && req.path === '/profile/avatar') return next()
    if (req.method !== 'DELETE' && !req.is('application/json')) {
      throw new HttpError(415, 'Ожидается запрос в формате JSON')
    }
    next()
  })

  app.get('/api/health', async (_, res) => {
    await pool.query('SELECT 1')
    res.json({ ok: true })
  })

  app.use('/api', express.json({ limit: '8kb' }), (req, _, next) => {
    if (['POST', 'PATCH'].includes(req.method) && (!req.body || Array.isArray(req.body))) {
      throw new HttpError(400, 'Проверьте формат данных')
    }
    next()
  })

  const sync = avatarSync(pool, avatars)
  registerAccounts(app, pool, production, telegramToken, sync)
  registerAvatars(app, pool, avatars)
  app.get('/api/me', (_, res, next) => {
    sync(res.locals.user)
    next()
  })
  registerHistory(app, pool)
  registerPractice(app, pool)
  registerChat(app, pool)
  const presence = registerPresence(app, production)
  registerFriends(app, pool, presence)
  registerRooms(app, pool)
  registerTournaments(app, pool)
  app.use('/api', (_, res) => {
    res.status(404).json({ error: 'Страница не найдена' })
  })

  const dist = path.resolve('dist')
  app.use(
    '/assets',
    express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }),
  )
  app.use(express.static(dist, { index: false }))
  app.get('/{*path}', (_, res) => res.sendFile(path.join(dist, 'index.html')))

  const handleError: ErrorRequestHandler = (err, _, res, next) => {
    if (res.headersSent) return next(err)
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message })
    if (err.status === 413)
      return void res.status(413).json({ error: 'Слишком большой файл или запрос' })
    if (err.status >= 400 && err.status < 500) {
      return void res.status(err.status).json({ error: 'Некорректный запрос' })
    }
    // Driver details may contain private data. Keep them out of logs and responses.
    console.error('Request failed', err.code ?? err.name)
    res.status(500).json({ error: 'Ошибка сервера. Повторите попытку позже' })
  }
  app.use(handleError)
  return app
}
