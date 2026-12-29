import { createServer } from 'node:http'
import { listenPrivate, validTelegramId } from './avatar.mjs'

const labels = {
  mention: 'Упоминания в общем чате',
  friend: 'Заявки в друзья',
  challenge: 'Вызовы и реванши',
  result: 'Результаты партий',
}
const kinds = Object.keys(labels)

// Store only overrides. Neither message text nor game links belong in the bot's database.
export function notificationStore(db) {
  db.exec(
    [
      'CREATE TABLE IF NOT EXISTS notification_settings (telegram_id TEXT PRIMARY KEY, mention INTEGER NOT NULL, friend INTEGER NOT NULL, challenge INTEGER NOT NULL, result INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS notification_receipts (id TEXT PRIMARY KEY, received INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS receipts_age ON notification_receipts(received)',
    ].join(';'),
  )
  const read = db.prepare(
    'SELECT mention, friend, challenge, result FROM notification_settings WHERE telegram_id=?',
  )
  const save = db.prepare(
    'INSERT OR REPLACE INTO notification_settings (telegram_id,mention,friend,challenge,result) VALUES(?,?,?,?,?)',
  )
  const reset = db.prepare('DELETE FROM notification_settings WHERE telegram_id=?')
  const find = db.prepare('SELECT 1 FROM notification_receipts WHERE id=?')
  const record = db.prepare('INSERT OR IGNORE INTO notification_receipts VALUES(?,?)')
  const expire = db.prepare('DELETE FROM notification_receipts WHERE received <= ?')
  const settings = (id) => read.get(String(id)) ?? { mention: 1, friend: 1, challenge: 1, result: 1 }
  return {
    settings,
    set(id, kind, value) {
      const prefs = settings(id)
      for (const key of kinds) if (key === kind || kind === 'all') prefs[key] = value
      if (kinds.every((key) => prefs[key])) reset.run(String(id))
      else save.run(String(id), prefs.mention, prefs.friend, prefs.challenge, prefs.result)
    },
    done: (id) => Boolean(find.get(id)),
    finish: (id) => record.run(id, Date.now()),
    cleanup: () => expire.run(Date.now() - 2 * 86400_000),
  }
}

export function notificationMenu(store, id) {
  const prefs = store.settings(id)
  const count = kinds.filter((key) => prefs[key]).length
  const state =
    count === 0
      ? 'Все уведомления выключены.'
      : count === kinds.length
        ? 'Все уведомления включены.'
        : 'Включено ' + count + ' из ' + kinds.length + '.'
  // Buttons set an explicit state. Replaying a failed edit cannot toggle a setting twice.
  return {
    text:
      'Уведомления игры\n\n' +
      state +
      ' Нажмите на категорию, чтобы изменить её. Выбор сохранится сразу.',
    reply_markup: {
      inline_keyboard: [
        ...kinds.map((key) => [
          {
            text: (prefs[key] ? '✅ ' : '🔕 ') + labels[key],
            callback_data: 'notify:' + key + ':' + (prefs[key] ? '0' : '1'),
          },
        ]),
        [
          { text: 'Включить все', callback_data: 'notify:all:1' },
          { text: 'Отключить все', callback_data: 'notify:all:0' },
        ],
      ],
    },
  }
}

export async function handleNotificationCallback(query, store, call) {
  if (typeof query?.id !== 'string' || !query.id || query.id.length > 128) return
  const msg = query.message
  const chat = msg?.chat
  const args =
    typeof query.data === 'string' &&
    /^notify:(mention|friend|challenge|result|all):([01])$/.exec(query.data)
  if (
    !args ||
    chat?.type !== 'private' ||
    !Number.isSafeInteger(chat.id) ||
    chat.id <= 0 ||
    query.from?.id !== chat.id ||
    query.from.is_bot ||
    !msg.from?.is_bot ||
    msg.forward_origin ||
    msg.via_bot ||
    !Number.isSafeInteger(msg.message_id) ||
    msg.message_id <= 0
  ) {
    await call('answerCallbackQuery', {
      callback_query_id: query.id,
      text: 'Откройте /notifications в личном чате с ботом.',
    })
    return
  }
  store.set(chat.id, args[1], Number(args[2]))
  try {
    await call('answerCallbackQuery', { callback_query_id: query.id, text: 'Настройки сохранены' })
  } catch (error) {
    // Telegram can expire the callback while a previous edit is being retried.
    if (error.code !== 400) throw error
  }
  await call('editMessageText', {
    chat_id: chat.id,
    message_id: msg.message_id,
    ...notificationMenu(store, chat.id),
  })
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const code = /^[A-Z0-9]{6}$/
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
function validQuery(query) {
  if (!object(query) || !Object.values(query).every((v) => typeof v === 'string')) return false
  switch (Object.keys(query).sort().join(',')) {
    case '':
      return Object.keys(query).length === 0
    case 'chat':
      return query.chat === 'global'
    case 'friends':
      return query.friends === 'requests'
    case 'room':
      return code.test(query.room)
    case 'tournament':
      return code.test(query.tournament)
    case 'player':
      return uuid.test(query.player)
    case 'game,player':
      return uuid.test(query.player) && /^[A-Z0-9]{6}\.[1-9]\d{0,8}$/.test(query.game)
    default:
      return false
  }
}
const nonempty = (value, limit) =>
  typeof value === 'string' && value.trim() && !value.includes('\0') && [...value].length <= limit
function valid(data) {
  return (
    object(data) &&
    Object.keys(data).length === 6 &&
    typeof data.id === 'string' &&
    uuid.test(data.id) &&
    validTelegramId(data.telegramId) &&
    kinds.includes(data.kind) &&
    nonempty(data.text, 600) &&
    nonempty(data.button, 48) &&
    !/[\r\n]/.test(data.button) &&
    validQuery(data.query)
  )
}

const limit = 8192

export async function listenForNotifications(socketPath, { call, appURL, store }) {
  const url = new URL(appURL)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || !store) throw Error()
  const pending = new Map()
  const busy = new Set()

  async function deliver(data, id) {
    const { telegramId, kind, text, button, query } = data
    if (!store.settings(telegramId)[kind]) {
      store.finish(id)
      return 200
    }
    // Give the outbox a retry time instead of blocking other chats behind this one.
    if (busy.has(telegramId)) throw { retryAfter: 1 }
    busy.add(telegramId)
    setTimeout(() => busy.delete(telegramId), 1000).unref()
    const target = new URL(url)
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value)
    try {
      await call('sendMessage', {
        chat_id: Number(telegramId),
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: button, web_app: { url: target.href } }]] },
      })
    } catch (error) {
      // A denied or permanently rejected message must not block the outbox.
      if (![400, 403].includes(error.code)) throw error
    }
    store.finish(id)
    return 200
  }

  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000, connectionsCheckingInterval: 2000 },
    async (req, res) => {
      const send = (status, headers = {}) =>
        res.writeHead(status, { 'Cache-Control': 'no-store', ...headers }).end()
      if (req.url !== '/notify') return send(404)
      if (req.method !== 'POST') return send(405)
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return send(415)
      let data
      try {
        const chunks = []
        let bytes = 0
        for await (const chunk of req) {
          bytes += chunk.length
          // Drain oversized requests so the caller sees 413 instead of a broken pipe.
          if (bytes <= limit) chunks.push(chunk)
        }
        if (bytes > limit) return send(413)
        data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
      } catch {
        return send(400)
      }
      if (!valid(data)) return send(400)
      try {
        const id = data.id.toLowerCase()
        if (store.done(id)) return send(200)
        if (!pending.has(id))
          pending.set(
            id,
            deliver(data, id).finally(() => pending.delete(id)),
          )
        send(await pending.get(id))
      } catch (error) {
        const retry = error?.retryAfter
        send(503, Number.isSafeInteger(retry) && retry > 0 ? { 'Retry-After': String(retry) } : {})
      }
    },
  )
  return listenPrivate(socketPath, server)
}
