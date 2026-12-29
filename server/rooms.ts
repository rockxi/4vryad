import { randomInt } from 'node:crypto'
import type { Express, Response } from 'express'
import type { Pool, PoolClient } from 'pg'
import { emptyBoard, play, turn } from '../shared/game.ts'
import { afterMove, control, initialClock, remaining, type TimeControl } from '../shared/clock.ts'
import type { Color } from '../shared/game.ts'
import type { Room, User } from '../shared/api.ts'
import { HttpError, transaction } from './db.ts'

type DB = Pool | PoolClient
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function roomCode(code: string) {
  const normalized = code.trim().toUpperCase()
  if (!/^[A-Z0-9]{6}$/.test(normalized))
    throw new HttpError(400, 'Код комнаты должен содержать 6 символов')
  return normalized
}

function userId(res: Response): string {
  const user: User | null = res.locals.user
  if (!user) throw new HttpError(401, 'Войдите в аккаунт')
  return user.id
}

function opposite(color: Color) {
  return color === 'white' ? 'black' : 'white'
}

const publicProfile = (alias: 'h' | 'g') => `json_build_object(
  'id', coalesce(${alias}.id::text, ''), 'name', coalesce(${alias}.name, 'Удалённый игрок'),
  'rating', coalesce(${alias}.rating, 0), 'wins', coalesce(${alias}.wins, 0),
  'draws', coalesce(${alias}.draws, 0), 'losses', coalesce(${alias}.losses, 0))`
const lobbyColumns = `r.code, r.mode, r.seconds, r.host_color as "hostColor", r.is_private as "isPrivate",
  r.created_at as "createdAt", ${publicProfile('h')} as host`
// Finishing opens a rematch. Creating or joining any other room closes it under
// the same player locks, so polling never has to search for competing games.
const canRematch = `r.status='finished' AND r.rematch_open AND h.status='active' AND g.status='active'`
const pendingRematch = `${canRematch} AND r.rematch_expires_at > clock_timestamp()`
const roomQuery = `SELECT ${lobbyColumns}, r.round, r.status, r.board, r.moves, r.clock, r.last_cell as "lastCell",
  r.winner, r.line, r.reason, r.host_delta as "hostDelta",
  coalesce(${canRematch}, false) as "canRematch",
  CASE WHEN ${pendingRematch} THEN json_build_object(
    'id', r.rematch_id, 'by', r.rematch_by,
    'expiresAt', floor(extract(epoch FROM r.rematch_expires_at) * 1000)::bigint) END as rematch,
  CASE WHEN r.guest_id IS NOT NULL OR r.status='finished' THEN ${publicProfile('g')} END as guest
  FROM rooms r LEFT JOIN users h ON r.host_id=h.id LEFT JOIN users g ON r.guest_id=g.id`
const participant = '(r.host_id=$1 OR r.guest_id=$1)'

function position(room: Room) {
  room.serverNow = Date.now()
  room.turn = turn(room.board)
  return room
}

async function readRoom(db: DB, code: string): Promise<Room> {
  const {
    rows: [room],
  } = await db.query<Room>(`${roomQuery} WHERE r.code=$1`, [code])
  if (!room) throw new HttpError(404, 'Комната не найдена')
  return position(room)
}

function checkParticipant(room: Room, id: string) {
  if (room.host.id !== id && room.guest?.id !== id)
    throw new HttpError(403, 'Доступно только участникам партии')
}

function checkRound(room: Room, round: unknown = 1) {
  if (round !== room.round) throw new HttpError(409, 'В комнате уже другая партия')
}

async function checkSession(db: PoolClient, id: string, session: string) {
  // A profile link may have revoked the requesting session while we waited for the player lock.
  const live = await db.query(
    'SELECT 1 FROM sessions WHERE user_id=$1 AND digest=$2 AND expires_at>clock_timestamp() FOR SHARE',
    [id, session],
  )
  if (!live.rowCount) throw new HttpError(401, 'Войдите в аккаунт заново')
}

// Called under the affected account locks. Even after a new game ends or a
// new lobby closes, an old tab must never be able to revive the earlier game.
export async function invalidateRematches(db: PoolClient, ids: string[]) {
  await db.query(
    `UPDATE rooms SET rematch_open=false, rematch_id=NULL, rematch_by=NULL, rematch_expires_at=NULL
     WHERE rematch_open AND (host_id=ANY($1::uuid[]) OR guest_id=ANY($1::uuid[]))`,
    [ids],
  )
}

async function ensureFree(db: PoolClient, id: string, session: string) {
  await checkSession(db, id, session)
  const result = await db.query(
    `SELECT 1 FROM rooms r WHERE ${participant} AND r.status IN ('waiting','playing')`,
    [id],
  )
  if (result.rowCount) throw new HttpError(409, 'Сначала завершите текущую партию')
  await invalidateRematches(db, [id])
  await db.query('DELETE FROM unseen_timeout WHERE user_id=$1', [id])
}

// All room writes lock the participating accounts, in the same UUID order.
// This also serializes competing joins, moderation and concurrent tabs, without
// blocking other matches. Always re-read the position after obtaining the locks.
async function lockPlayers(db: PoolClient, ids: string[]) {
  const result = await db.query(
    `SELECT id FROM users WHERE id=ANY($1::uuid[]) AND status='active' ORDER BY id FOR UPDATE`,
    [ids],
  )
  if (result.rowCount !== ids.length) throw new HttpError(409, 'Игрок больше недоступен')
}

async function createRoom(
  db: PoolClient,
  id: string,
  session: string,
  hostColor: Color,
  isPrivate: boolean,
  tc: TimeControl,
) {
  if (!['white', 'black'].includes(hostColor) || typeof isPrivate !== 'boolean') {
    throw new HttpError(400, 'Выберите цвет и тип комнаты')
  }
  await lockPlayers(db, [id])
  await ensureFree(db, id, session)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
    const result = await db.query(
      `INSERT INTO rooms(code, host_id, host_color, is_private, board, mode, seconds, clock) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT DO NOTHING`,
      [
        code,
        id,
        hostColor,
        isPrivate,
        JSON.stringify(emptyBoard()),
        tc.mode,
        tc.seconds,
        initialClock(tc, null),
      ],
    )
    if (result.rowCount) return readRoom(db, code)
  }
  throw new HttpError(503, 'Попробуйте создать комнату ещё раз')
}

async function joinRoom(db: PoolClient, code: string, id: string, session: string) {
  const before = await readRoom(db, code)
  if (before.status !== 'waiting') throw new HttpError(409, 'Эта комната уже закрыта')
  if (before.host.id === id) throw new HttpError(409, 'Вы уже в этой комнате')
  await lockPlayers(db, [before.host.id, id])
  await ensureFree(db, id, session)
  const joined = await db.query(
    "UPDATE rooms SET guest_id=$1, status='playing', clock=$3 WHERE code=$2 AND status='waiting'",
    [id, code, initialClock(before, Date.now())],
  )
  if (!joined.rowCount) throw new HttpError(409, 'Эту комнату уже заняли')
  return readRoom(db, code)
}

async function lockedRoom(db: PoolClient, code: string, id: string, round: unknown) {
  const before = await readRoom(db, code)
  checkParticipant(before, id)
  checkRound(before, round)
  if (before.reason === 'timeout') return before
  if (before.status !== 'waiting' && before.status !== 'playing')
    throw new HttpError(409, 'Партия уже завершена')
  await lockPlayers(db, before.guest ? [before.host.id, before.guest.id] : [before.host.id])
  const room = await readRoom(db, code)
  checkRound(room, round)
  if (room.reason === 'timeout') return room
  if (room.status !== before.status) throw new HttpError(409, 'Состояние комнаты изменилось')
  return settle(db, room)
}

async function finish(db: PoolClient, room: Room, winner: Color | 'draw', reason: Room['reason']) {
  const guest = room.guest!
  const score = winner === 'draw' ? 0.5 : winner === room.hostColor ? 1 : 0
  const expected = 1 / (1 + 10 ** ((guest.rating - room.host.rating) / 400))
  const delta = Math.round(32 * (score - expected))

  await db.query(
    `UPDATE rooms SET status='finished', finished_at=clock_timestamp(), rematch_open=true,
     winner=$1, reason=$2, host_delta=$3, clock=$5 WHERE code=$4`,
    [winner, reason, delta, room.code, afterMove(room, room.clock, room.turn, room.serverNow, true)],
  )
  if (reason === 'timeout') {
    await db.query(
      `INSERT INTO unseen_timeout(user_id,code,round) VALUES ($1,$3,$4),($2,$3,$4)
      ON CONFLICT (user_id) DO UPDATE SET code=excluded.code, round=excluded.round`,
      [room.host.id, guest.id, room.code, room.round],
    )
  }
  for (const [player, points, outcome] of [
    [room.host, delta, score],
    [guest, -delta, 1 - score],
  ] as const) {
    await db.query(
      `UPDATE users SET rating=rating+$1, wins=wins+$2, draws=draws+$3, losses=losses+$4
                    WHERE id=$5`,
      [points, Number(outcome === 1), Number(outcome === 0.5), Number(outcome === 0), player.id],
    )
  }
}

function overdue(room: Room) {
  return (
    room.status === 'playing' &&
    room.mode !== 'classic' &&
    remaining(room.clock, room.turn, room.turn, room.serverNow) === 0
  )
}

// The account locks serialize expiry with turns and moderation. Never use the
// candidate's stale time or player balances after waiting on another request.
async function settle(db: PoolClient, room: Room): Promise<Room> {
  if (!overdue(room)) return room
  await finish(db, room, opposite(room.turn), 'timeout')
  return readRoom(db, room.code)
}

async function currentRoom(pool: Pool, room: Room): Promise<Room> {
  if (!overdue(room)) return room
  return transaction(pool, async (db) => {
    await lockPlayers(db, [room.host.id, room.guest!.id])
    return settle(db, await readRoom(db, room.code))
  })
}

export async function expireRooms(pool: Pool) {
  const { rows } = await pool.query<{ code: string }>(
    `
    SELECT code FROM rooms WHERE status='playing' AND mode <> 'classic'
      AND (clock->>'startedAt')::bigint + (clock->>(CASE WHEN moves%2=0 THEN 'white' ELSE 'black' END))::bigint <= $1
    LIMIT 128`,
    [Date.now()],
  )
  for (const { code } of rows) {
    try {
      await currentRoom(pool, await readRoom(pool, code))
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 409)) throw error
    }
  }
}

async function move(
  db: PoolClient,
  code: string,
  id: string,
  cell: number,
  moves: number,
  round: unknown,
) {
  const room = await lockedRoom(db, code, id, round)
  if (room.reason === 'timeout') return room
  if (room.status !== 'playing') throw new HttpError(409, 'Дождитесь второго игрока')
  if (moves !== room.moves) throw new HttpError(409, 'Соперник уже сделал ход или поле изменилось')
  const color = room.host.id === id ? room.hostColor : opposite(room.hostColor)
  if (room.turn !== color) throw new HttpError(409, 'Сейчас ход соперника')
  let next
  try {
    next = play(room.board, cell, color)
  } catch (err) {
    if (err instanceof RangeError) throw new HttpError(400, err.message)
    throw err
  }
  await db.query(
    'UPDATE rooms SET board=$1, line=$2, moves=moves+1, last_cell=$3, clock=$5 WHERE code=$4',
    [
      JSON.stringify(next.board),
      JSON.stringify(next.line),
      cell,
      code,
      afterMove(room, room.clock, room.turn, room.serverNow, !!next.winner),
    ],
  )
  if (next.winner) await finish(db, room, next.winner, next.winner === 'draw' ? 'draw' : 'line')
  return readRoom(db, code)
}

async function leave(db: PoolClient, code: string, id: string, expectedStatus: unknown, round: unknown) {
  const room = await lockedRoom(db, code, id, round)
  if (room.reason === 'timeout') return room
  // A cancellation submitted while the lobby was open must not become a
  // rated resignation if a guest joined before the next poll.
  if (expectedStatus !== undefined && room.status !== expectedStatus) {
    throw new HttpError(409, 'Состояние комнаты изменилось. Проверьте партию')
  }
  if (room.status === 'waiting') {
    await db.query("UPDATE rooms SET status='cancelled', reason='cancel' WHERE code=$1", [code])
  } else {
    const winner = room.host.id === id ? opposite(room.hostColor) : room.hostColor
    await finish(db, room, winner, 'resign')
  }
  return readRoom(db, code)
}

async function nextRound(db: PoolClient, room: Room) {
  const fields = `code, round, host_color, board, moves, last_cell, clock, winner, line,
                  reason, host_delta, created_at, finished_at`
  await db.query(`INSERT INTO room_rounds(${fields}) SELECT ${fields} FROM rooms WHERE code=$1`, [
    room.code,
  ])
  await db.query('DELETE FROM unseen_timeout WHERE user_id IN ($1,$2)', [room.host.id, room.guest!.id])
  const started = await db.query(
    `UPDATE rooms SET round=round+1, status='playing', host_color=$2, board=$3, clock=$4,
       moves=0, last_cell=NULL, winner=NULL, line='[]', reason=NULL, host_delta=0,
       created_at=clock_timestamp(), finished_at=NULL, rematch_open=false,
       rematch_id=NULL, rematch_by=NULL, rematch_expires_at=NULL
     WHERE code=$1 AND rematch_expires_at > clock_timestamp()`,
    [room.code, opposite(room.hostColor), JSON.stringify(emptyBoard()), initialClock(room, Date.now())],
  )
  if (!started.rowCount) throw new HttpError(409, 'Предложение реванша истекло')
}

async function rematch(
  db: PoolClient,
  code: string,
  id: string,
  session: string,
  { action, round, offerId }: { action: unknown; round: unknown; offerId?: unknown },
) {
  if (
    typeof round !== 'number' ||
    !Number.isSafeInteger(round) ||
    round < 1 ||
    (action !== 'offer' && action !== 'accept' && action !== 'decline' && action !== 'cancel')
  )
    throw new HttpError(400, 'Проверьте параметры реванша')

  const before = await readRoom(db, code)
  checkParticipant(before, id)
  checkRound(before, round)
  if (!before.canRematch || !before.guest) throw new HttpError(409, 'Реванш недоступен')
  await lockPlayers(db, [before.host.id, before.guest.id])
  await checkSession(db, id, session)
  const room = await readRoom(db, code)
  checkRound(room, round)
  if (!room.canRematch || room.status !== 'finished') throw new HttpError(409, 'Реванш недоступен')

  if (action === 'offer') {
    if (room.rematch) throw new HttpError(409, 'Реванш уже предложен')
    await db.query(
      `UPDATE rooms SET rematch_id=gen_random_uuid(), rematch_by=$2,
       rematch_expires_at=clock_timestamp()+interval '2 minutes' WHERE code=$1`,
      [code, id],
    )
  } else {
    // A replacement offer can be from the same player in the same round.
    if (!room.rematch || offerId !== room.rematch.id)
      throw new HttpError(409, 'Предложение реванша уже недоступно')
    const sender = room.rematch.by === id
    if (action === 'cancel' && !sender)
      throw new HttpError(403, 'Отозвать предложение может только отправитель')
    if (action !== 'cancel' && sender)
      throw new HttpError(403, 'Ответить на предложение может только соперник')
    if (action === 'accept') await nextRound(db, room)
    else
      await db.query(
        'UPDATE rooms SET rematch_id=NULL, rematch_by=NULL, rematch_expires_at=NULL WHERE code=$1',
        [code],
      )
  }
  return readRoom(db, code)
}

async function acknowledge(pool: Pool, room: Room, id: string) {
  if (room.reason === 'timeout') {
    await pool.query('DELETE FROM unseen_timeout WHERE user_id=$1 AND code=$2 AND round=$3', [
      id,
      room.code,
      room.round,
    ])
  }
}

export function registerRooms(app: Express, pool: Pool) {
  app.get('/api/me', async (_, res) => {
    const user: User | null = res.locals.user
    if (!user) return void res.json({ user: null, room: null })
    const {
      rows: [entry],
    } = await pool.query<Room>(
      `${roomQuery} WHERE ${participant} AND (
         r.status IN ('waiting','playing') OR (${pendingRematch})
         OR r.code=(SELECT code FROM unseen_timeout WHERE user_id=$1))
       LIMIT 1`,
      [user.id],
    )
    if (!entry) return void res.json({ user, room: null })
    const room = await currentRoom(pool, position(entry))
    checkParticipant(room, user.id)
    await acknowledge(pool, room, user.id)
    // A clock could have expired in this very request.
    const player = room.host.id === user.id ? room.host : room.guest
    res.json({ user: { ...user, ...player }, room })
  })

  app.get('/api/rooms', async (_, res) => {
    const { rows: rooms } = await pool.query(`SELECT ${lobbyColumns} FROM rooms r
      JOIN users h ON r.host_id=h.id WHERE r.status='waiting' AND NOT r.is_private
      AND r.created_at > now() - interval '1 hour' ORDER BY r.created_at DESC LIMIT 100`)
    res.json({ rooms })
  })

  app.get('/api/watch', async (req, res) => {
    const page = req.query.page ?? '0'
    if (typeof page !== 'string' || !/^\d{1,5}$/.test(page))
      throw new HttpError(400, 'Неверная страница')
    const { rows } = await pool.query(
      `SELECT ${lobbyColumns}, ${publicProfile('g')} as guest, r.moves
       FROM rooms r JOIN users h ON h.id=r.host_id JOIN users g ON g.id=r.guest_id
       WHERE r.status='playing' AND NOT r.is_private
       ORDER BY r.created_at DESC, r.code LIMIT 21 OFFSET $1`,
      [Number(page) * 20],
    )
    res.json({ rooms: rows.slice(0, 20), more: rows.length > 20 })
  })

  // Only expose game state. Spectators never consume a player's pending result or
  // run a move, resignation or clock settlement. The clock worker handles expiry.
  app.get('/api/rooms/:code/watch', async (req, res) => {
    const code = roomCode(req.params.code)
    const {
      rows: [room],
    } = await pool.query<Room>(
      `${roomQuery} WHERE r.code=$1 AND NOT r.is_private
       AND (r.status='playing' OR (r.status='finished' AND r.finished_at > now() - interval '10 minutes'))`,
      [code],
    )
    if (!room) throw new HttpError(404, 'Эта партия недоступна для просмотра')
    delete room.canRematch
    delete room.rematch
    res.json({ room: position(room) })
  })

  app.post('/api/rooms', async (req, res) => {
    const id = userId(res)
    const { hostColor, isPrivate } = req.body
    let tc: TimeControl
    try {
      tc = control(req.body.mode, req.body.seconds)
    } catch (error) {
      if (error instanceof RangeError) throw new HttpError(400, error.message)
      throw error
    }
    res.json({
      room: await transaction(pool, (db) =>
        createRoom(db, id, res.locals.sessionKey, hostColor, isPrivate, tc),
      ),
    })
  })

  app.get('/api/rooms/:code/preview', async (req, res) => {
    const code = roomCode(req.params.code)
    const {
      rows: [room],
    } = await pool.query(
      `SELECT ${lobbyColumns} FROM rooms r
      JOIN users h ON h.id=r.host_id WHERE r.code=$1 AND r.status='waiting'`,
      [code],
    )
    if (!room) throw new HttpError(404, 'Комната не найдена или уже занята')
    res.json({ room })
  })

  app.get('/api/rooms/:code', async (req, res) => {
    const id = userId(res)
    const before = await readRoom(pool, roomCode(req.params.code))
    checkParticipant(before, id)
    const room = await currentRoom(pool, before)
    await acknowledge(pool, room, id)
    res.json({ room })
  })

  app.post('/api/rooms/:code/join', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    res.json({ room: await transaction(pool, (db) => joinRoom(db, code, id, res.locals.sessionKey)) })
  })

  app.post('/api/rooms/:code/rematch', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    const room = await transaction(pool, (db) => rematch(db, code, id, res.locals.sessionKey, req.body))
    await acknowledge(pool, room, id)
    res.json({ room })
  })

  app.post('/api/rooms/:code/move', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    const { cell, moves, round } = req.body
    const room = await transaction(pool, (db) => move(db, code, id, cell, moves, round))
    await acknowledge(pool, room, id)
    res.json({ room })
  })

  app.post('/api/rooms/:code/leave', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    const room = await transaction(pool, (db) => leave(db, code, id, req.body.status, req.body.round))
    await acknowledge(pool, room, id)
    res.json({ room })
  })
}
