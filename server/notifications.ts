import { request } from 'node:http'
import type { Pool, PoolClient } from 'pg'
import type { Room } from '../shared/api.ts'

type Kind = 'mention' | 'friend' | 'challenge' | 'result'
type Payload = { text: string; button: string; query: Record<string, string> }
type Delivery = Payload & { id: string; telegramId: string; kind: Kind }
type Event = Payload & { kind: Kind; code?: string; offer?: string; practice?: string }

// Insert from the event's transaction. The bot never needs database credentials,
// and a rolled-back move or invitation cannot trigger a Telegram message.
export async function enqueue(db: PoolClient, recipient: string, actor: string, event: Event) {
  if (!process.env.TG_NOTIFICATIONS_SOCKET || (actor === recipient && event.kind !== 'result')) return
  const { kind, code, offer, practice, ...payload } = event
  // A local game's ID belongs to one player. Keep its receipt ID stable across
  // browser retries even after the bot acknowledged and we deleted the row.
  await db.query(
    `INSERT INTO telegram_notifications(user_id,telegram_id,actor_id,kind,payload,room_code,offer_id,id)
    SELECT id,telegram_id,$2,$3,$4,$5,$6,
      coalesce(md5(id::text || ':' || $7::uuid::text)::uuid,gen_random_uuid()) FROM users
    WHERE id=$1 AND status='active' AND telegram_id IS NOT NULL ON CONFLICT (id) DO NOTHING`,
    [recipient, actor, kind, payload, code, offer, practice],
  )
}

export function notifyChallenge(db: PoolClient, room: Room, recipient: string) {
  const mode =
    room.mode === 'classic'
      ? 'Классика'
      : room.mode === 'blitz'
        ? 'Блиц, ' + room.seconds / 60 + ' мин'
        : 'По ' + room.seconds + ' с на ход'
  const access = room.isPrivate
    ? 'Закрытая комната'
    : 'Открытая комната, место может занять другой игрок'
  return enqueue(db, recipient, room.host.id, {
    kind: 'challenge',
    code: room.code,
    text:
      room.host.name +
      ' вызывает вас на бой.\n' +
      mode +
      ' · ' +
      (room.rated ? 'На рейтинг' : 'Без рейтинга') +
      '\n' +
      access +
      '. Вызов действует 5 минут с момента отправки.',
    button: 'Ответить на вызов',
    query: { friends: 'requests' },
  })
}

export function notifyResult(
  db: PoolClient,
  room: Room,
  reason: Room['reason'],
  host: boolean,
  score: number,
  delta: number,
) {
  const [player, opponent] = host ? [room.host, room.guest!] : [room.guest!, room.host]
  const outcome = score === 1 ? 'Победа' : score === 0.5 ? 'Ничья' : 'Поражение'
  const details =
    reason === 'timeout'
      ? score
        ? 'У соперника закончилось время.'
        : 'У вас закончилось время.'
      : reason === 'resign'
        ? score
          ? 'Соперник сдался.'
          : 'Вы сдались.'
        : reason === 'draw'
          ? 'Все фишки на поле.'
          : 'Четыре в ряд.'
  const rating = room.rated
    ? 'Эло ' + (player.rating + delta) + ' (' + (delta > 0 ? '+' : '') + delta + ')'
    : 'Без рейтинга · Эло не изменился'
  const query: Record<string, string> = { player: player.id }
  // Keep private room codes out of links, even in a private bot conversation.
  if (!room.isPrivate) query.game = room.code + '.' + room.round
  // Results belong to their recipient even if the opponent later leaves the site.
  return enqueue(db, player.id, player.id, {
    kind: 'result',
    text:
      outcome +
      (room.tournament ? ' в турнире' : '') +
      ' · Соперник — ' +
      opponent.name +
      '\n' +
      details +
      '\n' +
      rating,
    button: room.isPrivate ? 'Мои партии' : 'Посмотреть партию',
    query,
  })
}

// Reserve rows in a single statement, without holding database locks over IPC.
// The lease also makes deliveries recoverable after an application restart.
export async function dispatchNotifications(pool: Pool, send: (data: Delivery) => Promise<void>) {
  const { rows } = await pool.query<Delivery & { attempts: number; current: boolean }>(`
    WITH due AS (
      SELECT DISTINCT ON (telegram_id) id FROM telegram_notifications WHERE next_try<=now()
      ORDER BY telegram_id,(kind='challenge') DESC,next_try,id
    ), batch AS (
      SELECT n.id FROM telegram_notifications n JOIN due USING(id)
      ORDER BY n.next_try,n.id LIMIT 12 FOR UPDATE OF n SKIP LOCKED
    ), jobs AS (
      UPDATE telegram_notifications n SET next_try=now()+interval '45 seconds', attempts=n.attempts+1
      FROM batch WHERE n.id=batch.id RETURNING n.*
    )
    SELECT j.id,j.attempts,j.kind,j.telegram_id AS "telegramId",j.payload->>'text' AS text,
      j.payload->>'button' AS button,j.payload->'query' AS query,
      (j.expires_at>now() AND u.status='active' AND u.telegram_id=j.telegram_id AND a.status='active'
       AND CASE
         WHEN j.kind='friend' THEN EXISTS (
           SELECT FROM friendships f WHERE f.sender_id=j.actor_id AND f.recipient_id=j.user_id
            AND NOT f.accepted AND f.updated_at<=j.created_at)
         WHEN j.kind='challenge' AND j.offer_id IS NOT NULL THEN
           r.rematch_open AND r.rematch_id=j.offer_id AND r.rematch_expires_at>now()
         WHEN j.kind='challenge' THEN
           r.status='waiting' AND r.invited_id=j.user_id AND r.invite_expires_at>now()
         ELSE true END) AS current
    FROM jobs j JOIN users u ON u.id=j.user_id JOIN users a ON a.id=j.actor_id
    LEFT JOIN rooms r ON r.code=j.room_code ORDER BY j.created_at`)
  await Promise.all(
    rows.map(async ({ attempts, current, ...delivery }) => {
      if (current) {
        try {
          await send(delivery)
        } catch (error) {
          const retry = error instanceof RetryAfter ? error.seconds : 0
          const seconds = retry || Math.min(300, 2 ** Math.min(9, attempts))
          await pool.query(
            `UPDATE telegram_notifications SET next_try=least(expires_at,now()+$2*interval '1 second') WHERE id=$1`,
            [delivery.id, seconds],
          )
          return
        }
      }
      await pool.query('DELETE FROM telegram_notifications WHERE id=$1', [delivery.id])
    }),
  )
}

class RetryAfter extends Error {
  constructor(readonly seconds: number) {
    super()
  }
}

export function sendToBot(socketPath: string, data: Delivery) {
  return new Promise<void>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: '/notify',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        agent: false,
        signal: AbortSignal.timeout(20000),
      },
      (res) => {
        res.resume()
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode === 200) return resolve()
          if (res.statusCode === 400 || res.statusCode === 413) {
            console.error('Bot rejected a malformed notification')
            return resolve()
          }
          const retry = Number(res.headers['retry-after'])
          reject(new RetryAfter(Number.isSafeInteger(retry) && retry > 0 ? retry : 0))
        })
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(data))
  })
}

export function startNotifications(pool: Pool, socket?: string) {
  if (!socket) return () => {}
  let active = false
  const timer = setInterval(async () => {
    if (active) return
    active = true
    try {
      await dispatchNotifications(pool, (data) => sendToBot(socket, data))
    } catch {
      console.error('Notification queue failed')
    } finally {
      active = false
    }
  }, 1100)
  return () => clearInterval(timer)
}
