import type { Express } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Pool } from 'pg'
import {
  findMentions,
  mentionCandidates,
  stickers,
  type ChatPlayer,
  type Mention,
  type Sticker,
} from '../shared/chat.ts'
import { HttpError, transaction } from './db.ts'
import { enqueue } from './notifications.ts'

const routes = ['/api/chat', '/api/rooms/:code/chat']
const cutoff = "now() - interval '30 days'"
const denied = () => new HttpError(401, 'Войдите в аккаунт')
const forbidden = () => new HttpError(403, 'Чат партии доступен только её участникам')
const participant = `SELECT code FROM rooms WHERE code=$1 AND status IN ('playing','finished')
                     AND $2 IN (host_id, guest_id)`

export async function purgeChat(pool: Pool) {
  await pool.query(`DELETE FROM chat_messages WHERE created_at <= ${cutoff}`)
}

function roomCode(raw: unknown) {
  if (raw === undefined) return null
  if (typeof raw !== 'string' || !/^[a-z0-9]{6}$/i.test(raw))
    throw new HttpError(400, 'Проверьте код комнаты')
  return raw.toUpperCase()
}

function messageText(raw: unknown) {
  const text = typeof raw === 'string' ? raw.trim().replace(/[\r\n\t]+/g, ' ') : ''
  if (
    !/[^\s\p{C}]/u.test(text) ||
    [...text].length > 500 ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(text)
  )
    throw new HttpError(400, 'Введите сообщение от 1 до 500 символов')
  return text
}

function content(
  input: Record<string, unknown>,
  room: string | null,
): { text: string; sticker?: Sticker } {
  const keys = Object.keys(input)
  if (Object.hasOwn(input, 'sticker')) {
    if (!room) throw new HttpError(400, 'Стикеры доступны только в чате партии')
    if (
      keys.length !== 1 ||
      typeof input.sticker !== 'string' ||
      !Object.hasOwn(stickers, input.sticker)
    )
      throw new HttpError(400, 'Выберите один стикер из набора')
    const sticker = input.sticker as Sticker
    return { sticker, text: stickers[sticker] }
  }
  if (keys.some((key) => key !== 'text' && key !== 'mentions'))
    throw new HttpError(400, 'Проверьте формат сообщения')
  return { text: messageText(input.text) }
}

function resolveMentions(rows: Mention[], text: string, input: unknown = [], room: string | null) {
  if (!Array.isArray(input) || input.length > 5)
    throw new HttpError(400, 'В сообщении можно упомянуть до пяти игроков')
  if (room) {
    if (input.length) throw new HttpError(400, 'Упоминания доступны только в общем чате')
    return []
  }
  if (!text.includes('@') && !input.length) return []
  const invalid = new HttpError(400, 'Проверьте упоминания и выберите игроков из списка заново')
  const selected = input.map((item) => {
    const player = rows.find(({ id, name }) => id === item?.id && name === item.name)
    if (!player) throw invalid
    return player
  })
  const spans = findMentions(text, selected)
  const used = new Set(spans.map(({ mention }) => mention.id))
  if (used.size !== selected.length) throw invalid

  // A typed name only identifies an account if exactly one active user
  // matches it. A selection from the picker takes precedence over inference.
  const counts = new Map<string, number>()
  for (const { name } of rows) {
    const key = name.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const span of findMentions(text, rows)) {
    if (used.size === 5) break
    if (used.has(span.mention.id) || counts.get(span.mention.name.toLowerCase()) !== 1) continue
    if (spans.some(({ start, end }) => span.start < end && start < span.end)) continue
    used.add(span.mention.id)
    spans.push(span)
  }
  const ordered = new Map<string, Mention>()
  for (const { mention } of spans.sort((a, b) => a.start - b.start)) ordered.set(mention.id, mention)
  return [...ordered.values()]
}

export function registerChat(app: Express, pool: Pool) {
  const limit = rateLimit({
    windowMs: 10_000,
    limit: 12,
    skip: (_, res) => !res.locals.user,
    keyGenerator: (_, res) => res.locals.user.id,
    // A double tap rejected by the sticker cooldown must not use the text budget.
    skipFailedRequests: true,
    requestWasSuccessful: (req, res) => !req.body.sticker || res.statusCode !== 429,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Слишком много сообщений. Подождите несколько секунд' },
  })

  app.get('/api/chat/players', async (req, res) => {
    if (!res.locals.user) throw denied()
    const q = req.query.q ?? ''
    if (typeof q !== 'string' || q.length > 24 || /\p{C}/u.test(q))
      throw new HttpError(400, 'Проверьте имя игрока')
    const { rows: players } = await pool.query<ChatPlayer>(
      `SELECT id, name, rating, avatar FROM users
       WHERE status='active' AND strpos(chat_name_key(name),chat_name_key($1))>0
       ORDER BY chat_name_key(name)=chat_name_key($1) DESC,
         strpos(chat_name_key(name),chat_name_key($1)), rating DESC, id LIMIT 10`,
      [q.trim()],
    )
    res.json({ players })
  })

  app.get(routes, async (req, res) => {
    const room = roomCode(req.params.code)
    if (room && !res.locals.user) throw denied()
    // One snapshot for access and content, without locking the game during
    // polling. An empty authorized feed yields one row with a null message.
    const { rows } = await pool.query(
      `SELECT m.id, m.text, m.sticker, m.created_at AS "createdAt",
         json_build_object('id', u.id, 'name', u.name, 'rating', u.rating,
           'avatar', CASE WHEN u.status='active' THEN u.avatar END) AS author,
         COALESCE((SELECT json_agg(json_build_object('id', x.user_id, 'name', x.name) ORDER BY x.position)
                   FROM chat_mentions x WHERE x.message_id=m.id), '[]') AS mentions
       FROM (${room ? participant : 'SELECT NULL::text AS code'}) AS scope
       LEFT JOIN LATERAL (
         SELECT id, author_id, text, sticker, created_at FROM chat_messages
         WHERE room_code ${room ? '=scope.code' : 'IS NULL'} AND created_at > ${cutoff}
         ORDER BY created_at DESC, id DESC LIMIT 60
       ) m ON true
       LEFT JOIN users u ON u.id=m.author_id
       ORDER BY m.created_at, m.id`,
      room ? [room, res.locals.user.id] : [],
    )
    if (!rows.length) throw forbidden()
    for (const message of rows) if (message.sticker === null) delete message.sticker
    res.json({ messages: rows[0].id ? rows : [] })
  })

  app.post(routes, limit, async (req, res) => {
    if (!res.locals.user) throw denied()
    const room = roomCode(req.params.code)
    const body = content(req.body, room)
    const { text, sticker } = body
    const names = room ? [] : [...new Set(mentionCandidates(text).map(({ name }) => name))]
    const message = await transaction(pool, async (db) => {
      // Stickers have only one author to lock. Serialize that player's sends
      // across sessions before checking the cooldown in a fresh SQL snapshot.
      const { rows: players } = await db.query<ChatPlayer>(
        `SELECT id, name, rating, avatar FROM users WHERE status='active'
         AND (id=$1 OR chat_name_key(name)=ANY(ARRAY(SELECT chat_name_key(n) FROM unnest($2::text[]) n)))
         ORDER BY id FOR ${sticker ? 'NO KEY UPDATE' : 'SHARE'}`,
        [res.locals.user.id, names],
      )
      const author = players.find(({ id }) => id === res.locals.user.id)
      if (!author) throw denied()
      const live = await db.query(
        'SELECT 1 FROM sessions WHERE user_id=$1 AND digest=$2 AND expires_at>clock_timestamp() FOR SHARE',
        [author.id, res.locals.sessionKey],
      )
      if (!live.rowCount) throw denied()
      if (room && !(await db.query(participant + ' FOR SHARE', [room, author.id])).rowCount)
        throw forbidden()
      if (sticker) {
        const recent = await db.query(
          `SELECT 1 FROM chat_messages WHERE author_id=$1 AND sticker IS NOT NULL
           AND created_at > statement_timestamp() - interval '2 seconds' LIMIT 1`,
          [author.id],
        )
        if (recent.rowCount) throw new HttpError(429, 'Стикеры можно отправлять раз в 2 секунды')
      }
      const mentions = resolveMentions(
        players.map(({ id, name }) => ({ id, name })),
        text,
        req.body.mentions,
        room,
      )
      const {
        rows: [saved],
      } = await db.query(
        `INSERT INTO chat_messages(room_code, author_id, text, sticker)
         VALUES ($1, $2, $3, $4) RETURNING id, created_at AS "createdAt"`,
        [room, author.id, text, sticker],
      )
      if (mentions.length) {
        await db.query(
          `INSERT INTO chat_mentions(message_id, user_id, name, position)
           SELECT $1, id, name, ord FROM unnest($2::uuid[], $3::text[]) WITH ORDINALITY AS t(id, name, ord)`,
          [saved.id, mentions.map((m) => m.id), mentions.map((m) => m.name)],
        )
        for (const target of mentions) {
          await enqueue(db, target.id, author.id, {
            kind: 'mention',
            text:
              author.name +
              ' упоминает вас в общем чате.\n\n' +
              ([...text].length > 220 ? [...text].slice(0, 220).join('') + '…' : text),
            button: 'Открыть общий чат',
            query: { chat: 'global' },
          })
        }
      }
      return { ...saved, ...body, author, mentions }
    })
    res.json({ message })
  })
}
