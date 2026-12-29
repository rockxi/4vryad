import express from 'express'
import type { ErrorRequestHandler } from 'express'
import helmet from 'helmet'
import path from 'node:path'
import type { Pool } from 'pg'
import { registerAccounts } from './accounts.ts'
import { HttpError } from './db.ts'
import { registerRooms } from './rooms.ts'

interface AppOptions {
  production: boolean
  origin?: string
}

export function createApp(pool: Pool, { production, origin }: AppOptions) {
  const app = express()
  if (production) {
    if (!origin || !origin.startsWith('https://') || new URL(origin).origin !== origin) {
      throw new Error('APP_ORIGIN must be an HTTPS origin without a trailing slash')
    }
    app.set('trust proxy', 1) // Only nginx can reach the loopback-bound upstream.
  }

  app.use(
    helmet({
      strictTransportSecurity: production,
      contentSecurityPolicy: {
        directives: {
          'worker-src': ["'self'", 'blob:'],
          'connect-src': ["'self'", 'blob:', 'data:'],
          'img-src': ["'self'", 'data:', 'blob:'],
          'frame-ancestors': ["'none'"],
          'upgrade-insecure-requests': production ? [] : null,
        },
      },
    }),
  )

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    if (['GET', 'HEAD'].includes(req.method)) return next()
    const source = req.get('origin')
    const local =
      !production && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(source ?? '')
    if ((source && source !== origin && !local) || req.get('sec-fetch-site') === 'cross-site') {
      throw new HttpError(403, 'Запрос с другого сайта отклонён')
    }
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

  registerAccounts(app, pool, production)
  registerRooms(app, pool)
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
