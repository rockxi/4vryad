import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { reply } from './commands.mjs'
import { notificationStore } from './notifications.mjs'

const limit = 512 * 1024
const digest = (value) => createHash('sha256').update(value).digest()

export function inbox(filename, { notifications = false } = {}) {
  const db = new DatabaseSync(filename)
  const preferences = notifications ? notificationStore(db) : undefined
  db.exec(
    'CREATE TABLE IF NOT EXISTS seen (id INTEGER PRIMARY KEY, received INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS received_idx ON seen(received)',
  )
  const record = db.prepare('INSERT OR IGNORE INTO seen VALUES (?, ?)')
  const expire = db.prepare('DELETE FROM seen WHERE received <= ?')
  const prune = db.prepare(
    'DELETE FROM seen WHERE id IN (SELECT id FROM seen ORDER BY received DESC, id DESC LIMIT -1 OFFSET 18000)',
  )
  const size = db.prepare('SELECT count(*) AS total FROM seen')
  const find = db.prepare('SELECT 1 FROM seen WHERE id = ?')
  const probe = db.prepare('SELECT 1 FROM seen LIMIT 1')
  let total = 0
  function cleanup() {
    preferences?.cleanup()
    expire.run(Date.now() - 86400_000)
    total = size.get().total
    if (total >= 20000) {
      prune.run()
      total = size.get().total
    }
  }
  cleanup()
  const timer = setInterval(cleanup, 900_000)
  timer.unref()
  return {
    notifications: preferences,
    // Commit before replying. A retry or restart cannot emit a second message.
    claim(id) {
      if (total >= 20000) cleanup()
      const inserted = record.run(id, Date.now()).changes
      total += inserted
      return inserted > 0
    },
    seen: (id) => Boolean(find.get(id)),
    check: () => probe.get(),
    close() {
      clearInterval(timer)
      db.close()
    },
  }
}

export function webhook({ secret, appURL, filename }) {
  if (!/^[a-zA-Z0-9_-]{1,256}$/.test(secret ?? '')) throw Error('Некорректный TG_WEBHOOK_SECRET')
  const url = new URL(appURL)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw Error('Некорректный MINI_APP_URL')
  const key = digest(secret)
  const store = inbox(filename)
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000, connectionsCheckingInterval: 2000 },
    (req, res) => {
      function send(code, body = {}) {
        if (res.writableEnded) return
        res.writeHead(code, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(JSON.stringify(body))
      }
      if (req.url === '/health' && req.method === 'GET') {
        try {
          store.check()
          send(200, { ok: true })
        } catch {
          send(503)
        }
        return
      }
      if (req.url !== '/api/telegram/webhook') return send(404)
      if (req.method !== 'POST') return send(405)
      const supplied = req.headers['x-telegram-bot-api-secret-token'] ?? ''
      if (!timingSafeEqual(key, digest(supplied))) return send(403)
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return send(415)
      if (Number(req.headers['content-length']) > limit) return send(413)
      const chunks = []
      let bytes = 0
      req.on('error', () => send(400))
      req.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > limit) return send(413)
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (res.writableEnded) return
        let update
        try {
          update = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          return send(400)
        }
        const id = update?.update_id
        if (!Number.isSafeInteger(id) || id < 0) return send(400)
        const body = reply(update.message, url)
        if (!body) return send(200)
        try {
          send(200, store.claim(id) ? body : {})
        } catch {
          send(503)
        }
      })
    },
  )
  server.once('close', () => store.close())
  return server
}

if (import.meta.main) {
  try {
    const server = webhook({
      secret: process.env.TG_WEBHOOK_SECRET,
      appURL: process.env.MINI_APP_URL,
      filename: '/var/lib/fourbot/events.sqlite',
    })
    const stop = () => {
      server.close()
      setTimeout(() => server.closeAllConnections(), 5000).unref()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    server.listen(3001, '0.0.0.0', () => console.log('Бот готов принимать обновления'))
  } catch {
    console.error('Не удалось запустить бота. Проверьте TG_WEBHOOK_SECRET, MINI_APP_URL и том данных.')
    process.exitCode = 1
  }
}
