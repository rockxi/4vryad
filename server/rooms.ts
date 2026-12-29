import type { Express } from 'express'
import type { Pool, PoolClient } from 'pg'
import { emptyBoard, play, turn } from '../shared/game.ts'
import { afterMove, control, initialClock, remaining, type TimeControl } from '../shared/clock.ts'
import type { Color } from '../shared/game.ts'
import type { Room, User } from '../shared/api.ts'
import { HttpError, transaction } from './db.ts'
import {
  activeTournament,
  cancelInvitations,
  lockPlayers,
  checkSession,
  ensureFree,
  userId,
  newCode,
} from './lobby.ts'
import { completePairing, expireTournaments } from './tournaments.ts'
import { enqueue, notifyResult } from './notifications.ts'

type DB = Pool | PoolClient

export function roomCode(code: string) {
  const normalized = code.trim().toUpperCase()
  if (!/^[A-Z0-9]{6}$/.test(normalized))
    throw new HttpError(400, 'Код комнаты должен содержать 6 символов')
  return normalized
}

function opposite(color: Color) {
  return color === 'white' ? 'black' : 'white'
}

const publicProfile = (alias: 'h' | 'g' | 'i') => `json_build_object(
  'avatar', CASE WHEN ${alias}.status='active' THEN ${alias}.avatar END,
  'id', coalesce(${alias}.id::text, ''), 'name', coalesce(${alias}.name, 'Удалённый игрок'),
  'rating', coalesce(${alias}.rating, 0), 'wins', coalesce(${alias}.wins, 0),
  'draws', coalesce(${alias}.draws, 0), 'losses', coalesce(${alias}.losses, 0))`
export const lobbyColumns = `r.code, r.mode, r.seconds, r.host_color as "hostColor", r.is_private as "isPrivate",
  r.rated, r.invite_expires_at AS "expiresAt",
  r.created_at as "createdAt", ${publicProfile('h')} as host`
// Finishing opens a rematch. Creating or joining any other room closes it under
// the same player locks, so polling never has to search for competing games.
const canRematch = `r.status='finished' AND r.rematch_open AND h.status='active' AND g.status='active'`
const pendingRematch = `${canRematch} AND r.rematch_expires_at > clock_timestamp()`
const roomQuery = `SELECT ${lobbyColumns}, r.round, r.tournament_code AS tournament, r.status, r.board, r.moves, r.clock, r.last_cell as "lastCell",
  r.winner, r.line, r.reason, r.host_delta as "hostDelta",
  CASE WHEN r.status='waiting' AND i.status='active' THEN ${publicProfile('i')} END as invited,
  coalesce(${canRematch}, false) as "canRematch",
  CASE WHEN ${pendingRematch} THEN json_build_object(
    'id', r.rematch_id, 'by', r.rematch_by,
    'expiresAt', floor(extract(epoch FROM r.rematch_expires_at) * 1000)::bigint) END as rematch,
  CASE WHEN r.guest_id IS NOT NULL OR r.status='finished' THEN ${publicProfile('g')} END as guest
  FROM rooms r LEFT JOIN users h ON r.host_id=h.id LEFT JOIN users g ON r.guest_id=g.id
    LEFT JOIN users i ON r.invited_id=i.id`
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

export async function createRoom(
  db: PoolClient,
  id: string,
  session: string,
  options: { hostColor: Color; isPrivate?: boolean; rated?: boolean; mode?: unknown; seconds?: unknown },
  invited?: string,
) {
  const { hostColor, rated = !invited, isPrivate = invited ? true : undefined } = options
  if (typeof rated !== 'boolean') throw new HttpError(400, 'Выберите, играть ли на рейтинг')
  if (!['white', 'black'].includes(hostColor) || typeof isPrivate !== 'boolean') {
    throw new HttpError(400, 'Выберите цвет и тип комнаты')
  }
  let tc: TimeControl
  try {
    tc = control(options.mode, options.seconds)
  } catch (error) {
    if (error instanceof RangeError) throw new HttpError(400, error.message)
    throw error
  }
  await lockPlayers(db, invited ? [id, invited] : [id])
  await ensureFree(db, id, session, { inviting: invited })
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode()
    const result = await db.query(
      `INSERT INTO rooms(code, host_id, host_color, is_private, board, mode, seconds, clock, rated, invited_id, invite_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         CASE WHEN $10::uuid IS NOT NULL THEN clock_timestamp()+interval '5 minutes' END)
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
        rated,
        invited ?? null,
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
  if (before.expiresAt && before.isPrivate && before.invited?.id !== id)
    throw new HttpError(403, 'Это приглашение адресовано другому игроку')
  await lockPlayers(db, [before.host.id, id])
  await ensureFree(db, id, session, { joining: code })
  const joined = await db.query(
    `UPDATE rooms SET guest_id=$1, status='playing', clock=$3, invited_id=NULL, invite_expires_at=NULL
     WHERE code=$2 AND status='waiting' AND (invite_expires_at IS NULL
       OR ((NOT is_private OR invited_id=$1) AND invite_expires_at > clock_timestamp()))`,
    [id, code, initialClock(before, Date.now())],
  )
  if (!joined.rowCount)
    throw new HttpError(
      409,
      before.expiresAt ? 'Приглашение больше недоступно' : 'Эту комнату уже заняли',
    )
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
  const delta = room.rated === false ? 0 : Math.round(32 * (score - expected))

  await db.query(
    `UPDATE rooms SET status='finished', finished_at=clock_timestamp(), rematch_open=(tournament_code IS NULL),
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
      `UPDATE users SET rating=rating+$1, wins=wins+$2, draws=draws+$3, losses=losses+$4, rated_wins=rated_wins+$6
                    WHERE id=$5`,
      [
        points,
        Number(outcome === 1),
        Number(outcome === 0.5),
        Number(outcome === 0),
        player.id,
        Number(room.rated && outcome === 1),
      ],
    )
    await notifyResult(db, room, reason, player === room.host, outcome, points)
  }
  if (room.tournament) await completePairing(db, room, winner)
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
  if (room.status === 'waiting' && room.expiresAt && new Date(room.expiresAt).valueOf() <= Date.now()) {
    await pool.query(
      `UPDATE rooms SET status='cancelled', reason='cancel'
      WHERE code=$1 AND status='waiting' AND invite_expires_at<=clock_timestamp()`,
      [room.code],
    )
    return readRoom(pool, room.code)
  }
  if (!overdue(room)) return room
  return transaction(pool, async (db) => {
    await lockPlayers(db, [room.host.id, room.guest!.id])
    return settle(db, await readRoom(db, room.code))
  })
}

export async function expireRooms(pool: Pool) {
  await expireTournaments(pool)
  await pool.query(`UPDATE rooms SET status='cancelled', reason='cancel'
    WHERE status='waiting' AND invite_expires_at<=now()`)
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
    `UPDATE rooms SET board=$1, line=$2, moves=moves+1, last_cell=$3, clock=$5,
       move_log=CASE WHEN moves=0 THEN ARRAY[$3::integer]
                     WHEN cardinality(move_log)=moves THEN array_append(move_log,$3::integer) END
     WHERE code=$4`,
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
  await cancelInvitations(db, [room.host.id, room.guest!.id])
  const fields = `code, round, host_color, board, moves, move_log, last_cell, clock, winner, line,
                  reason, host_delta, created_at, finished_at`
  await db.query(`INSERT INTO room_rounds(${fields}) SELECT ${fields} FROM rooms WHERE code=$1`, [
    room.code,
  ])
  await db.query('DELETE FROM unseen_timeout WHERE user_id IN ($1,$2)', [room.host.id, room.guest!.id])
  const started = await db.query(
    `UPDATE rooms SET round=round+1, status='playing', host_color=$2, board=$3, clock=$4,
       moves=0, move_log='{}', last_cell=NULL, winner=NULL, line='[]', reason=NULL, host_delta=0,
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
    const offer = await db.query(
      `UPDATE rooms SET rematch_id=gen_random_uuid(), rematch_by=$2,
       rematch_expires_at=clock_timestamp()+interval '2 minutes' WHERE code=$1 RETURNING rematch_id`,
      [code, id],
    )
    const [sender, recipient] = room.host.id === id ? [room.host, room.guest!] : [room.guest!, room.host]
    await enqueue(db, recipient.id, id, {
      kind: 'challenge',
      code,
      offer: offer.rows[0].rematch_id,
      text:
        sender.name +
        ' предлагает реванш. Предложение действует 2 минуты с момента отправки.\n' +
        (room.rated ? 'На рейтинг' : 'Без рейтинга'),
      button: 'Открыть партию',
      query: {},
    })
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
      `${roomQuery} WHERE ${participant} AND (r.invite_expires_at IS NULL OR r.invite_expires_at>now()) AND (
         r.status IN ('waiting','playing') OR (${pendingRematch})
         OR r.code=(SELECT code FROM unseen_timeout WHERE user_id=$1))
       LIMIT 1`,
      [user.id],
    )
    if (!entry)
      return void res.json({ user, room: null, tournament: await activeTournament(pool, [user.id]) })
    let room = await currentRoom(pool, position(entry))
    checkParticipant(room, user.id)
    await acknowledge(pool, room, user.id)
    // Restoring the session can itself settle an expired game and put its
    // winner on a new clock. Send that board immediately in this case.
    if (room.tournament && room.reason === 'timeout') {
      const {
        rows: [next],
      } = await pool.query<Room>(
        `${roomQuery} WHERE ${participant} AND r.tournament_code=$2 AND r.status='playing' LIMIT 1`,
        [user.id, room.tournament],
      )
      if (next) room = position(next)
    }
    const player = room.host.id === user.id ? room.host : room.guest
    res.json({
      user: { ...user, ...player },
      room,
      tournament: room.tournament ? await activeTournament(pool, [user.id]) : undefined,
    })
  })

  app.get('/api/rooms', async (_, res) => {
    const { rows: rooms } = await pool.query(`SELECT ${lobbyColumns} FROM rooms r
      JOIN users h ON r.host_id=h.id WHERE r.status='waiting' AND NOT r.is_private
      AND (r.invite_expires_at IS NULL OR r.invite_expires_at>now())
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
    res.json({
      room: await transaction(pool, (db) => createRoom(db, id, res.locals.sessionKey, req.body)),
    })
  })

  app.get('/api/rooms/:code/preview', async (req, res) => {
    const code = roomCode(req.params.code)
    const {
      rows: [room],
    } = await pool.query(
      `SELECT ${lobbyColumns} FROM rooms r
      JOIN users h ON h.id=r.host_id WHERE r.code=$1 AND r.status='waiting'
      AND (r.invite_expires_at IS NULL OR ((NOT r.is_private OR r.invited_id=$2) AND r.invite_expires_at>now()))`,
      [code, res.locals.user?.id ?? null],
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
