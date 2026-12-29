import type { Express } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Pool, PoolClient } from 'pg'
import type { LobbyRoom, Player } from '../shared/api.ts'
import type { Friends } from '../shared/friends.ts'
import { HttpError, transaction } from './db.ts'
import { checkSession, lockPlayers, userId } from './lobby.ts'
import { createRoom, lobbyColumns, roomCode } from './rooms.ts'
import { enqueue, notifyChallenge } from './notifications.ts'
import type { Presence } from './presence.ts'

function otherPlayer(value: unknown, id: string) {
  const other = typeof value === 'string' ? value.toLowerCase() : ''
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(other) || other === id)
    throw new HttpError(400, 'Выберите другого игрока')
  return other
}

async function getFriends(pool: Pool, id: string, presence: Presence): Promise<Friends> {
  type Contact = Player & { group: 'incoming' | 'outgoing' | 'friends' }
  const { rows: contacts } = await pool.query<Contact>(
    `SELECT p.id,p.name,p.avatar,p.rating,p.wins,p.draws,p.losses,
       CASE WHEN f.accepted THEN 'friends' WHEN f.sender_id=$1 THEN 'outgoing' ELSE 'incoming' END AS "group"
     FROM friendships f JOIN users p ON p.id=(CASE WHEN f.sender_id=$1 THEN f.recipient_id ELSE f.sender_id END)
     WHERE (f.sender_id=$1 OR f.recipient_id=$1) AND p.status='active'
     ORDER BY f.updated_at DESC,p.id`,
    [id],
  )
  const { rows: challenges } = await pool.query<LobbyRoom>(
    `SELECT ${lobbyColumns} FROM rooms r JOIN users h ON h.id=r.host_id
     WHERE r.invited_id=$1 AND r.status='waiting' AND r.invite_expires_at>now() AND h.status='active'
     ORDER BY r.created_at DESC,r.code`,
    [id],
  )
  const result: Friends = { friends: [], incoming: [], outgoing: [], challenges }
  for (const { group, ...player } of contacts) {
    if (group === 'friends') result.friends.push({ ...player, online: presence.online(player.id) })
    else result[group].push(player)
  }
  return result
}

async function updateFriend(
  db: PoolClient,
  id: string,
  other: string,
  session: string,
  action: unknown,
) {
  await lockPlayers(db, [id, other])
  await checkSession(db, id, session)
  let changed
  switch (action) {
    case 'request':
      changed = await db.query(
        'INSERT INTO friendships(sender_id,recipient_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [id, other],
      )
      if (!changed.rowCount) throw new HttpError(409, 'Вы уже друзья или заявка уже отправлена')
      break
    case 'accept':
      changed = await db.query(
        `UPDATE friendships SET accepted=true, updated_at=clock_timestamp()
         WHERE sender_id=$1 AND recipient_id=$2 AND NOT accepted`,
        [other, id],
      )
      break
    case 'cancel':
    case 'decline':
      changed = await db.query(
        'DELETE FROM friendships WHERE sender_id=$1 AND recipient_id=$2 AND NOT accepted',
        action === 'cancel' ? [id, other] : [other, id],
      )
      break
    case 'remove':
      changed = await db.query(
        `DELETE FROM friendships WHERE accepted AND
         ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1))`,
        [id, other],
      )
      break
    default:
      throw new HttpError(400, 'Выберите действие с заявкой')
  }
  if (!changed.rowCount) throw new HttpError(409, 'Список друзей изменился. Обновите его')
}

async function decline(db: PoolClient, code: string, id: string, session: string) {
  const unavailable = () => new HttpError(409, 'Приглашение больше недоступно')
  const {
    rows: [room],
  } = await db.query('SELECT host_id, invited_id, status FROM rooms WHERE code=$1', [code])
  if (!room || room.status !== 'waiting') throw unavailable()
  if (room.invited_id !== id) throw new HttpError(403, 'Это приглашение адресовано другому игроку')
  await lockPlayers(db, [room.host_id, id])
  await checkSession(db, id, session)
  const cancelled = await db.query(
    `UPDATE rooms SET status='cancelled', reason='cancel'
     WHERE code=$1 AND invited_id=$2 AND status='waiting' AND invite_expires_at>clock_timestamp()`,
    [code, id],
  )
  if (!cancelled.rowCount) throw unavailable()
}

export function registerFriends(app: Express, pool: Pool, presence: Presence) {
  function throttle(limit: number, requestsOnly = false) {
    return rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req, res) => !res.locals.user || (requestsOnly && req.body.action !== 'request'),
      skipFailedRequests: true,
      keyGenerator: (_, res) => userId(res),
      message: { error: 'Слишком много приглашений. Подождите минуту' },
    })
  }

  app.get('/api/friends', async (_, res) => {
    res.json(await getFriends(pool, userId(res), presence))
  })
  app.post('/api/friends/:id', throttle(20, true), async (req, res) => {
    const id = userId(res)
    const other = otherPlayer(req.params.id, id)
    await transaction(pool, async (db) => {
      await updateFriend(db, id, other, res.locals.sessionKey, req.body.action)
      if (req.body.action === 'request') {
        await enqueue(db, other, id, {
          kind: 'friend',
          text: res.locals.user.name + ' хочет добавить вас в друзья.',
          button: 'Посмотреть заявку',
          query: { friends: 'requests' },
        })
      }
    })
    res.json({ ok: true })
  })
  app.post('/api/challenges/:id', throttle(12), async (req, res) => {
    const id = userId(res)
    const other = otherPlayer(req.params.id, id)
    const room = await transaction(pool, async (db) => {
      const game = await createRoom(db, id, res.locals.sessionKey, req.body, other)
      await notifyChallenge(db, game, other)
      return game
    })
    res.json({ room })
  })
  app.post('/api/challenges/:code/decline', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    await transaction(pool, (db) => decline(db, code, id, res.locals.sessionKey))
    res.json({ ok: true })
  })
}
