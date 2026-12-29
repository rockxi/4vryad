import { randomInt } from 'node:crypto'
import type { Express, Response } from 'express'
import type { Pool, PoolClient } from 'pg'
import { emptyBoard, play, turn } from '../shared/game.ts'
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
const lobbyColumns = `r.code, r.host_color as "hostColor", r.is_private as "isPrivate",
  r.created_at as "createdAt", ${publicProfile('h')} as host`
const roomQuery = `SELECT ${lobbyColumns}, r.status, r.board, r.moves, r.last_cell as "lastCell",
  r.winner, r.line, r.reason, r.host_delta as "hostDelta",
  CASE WHEN r.guest_id IS NOT NULL OR r.status='finished' THEN ${publicProfile('g')} END as guest
  FROM rooms r LEFT JOIN users h ON r.host_id=h.id LEFT JOIN users g ON r.guest_id=g.id`
const active = `(r.host_id=$1 OR r.guest_id=$1) AND r.status IN ('waiting','playing')`

async function readRoom(db: DB, code: string): Promise<Room> {
  const {
    rows: [room],
  } = await db.query<Room>(`${roomQuery} WHERE r.code=$1`, [code])
  if (!room) throw new HttpError(404, 'Комната не найдена')
  room.turn = turn(room.board)
  return room
}

function checkParticipant(room: Room, id: string) {
  if (room.host.id !== id && room.guest?.id !== id)
    throw new HttpError(403, 'Доступно только участникам партии')
}

async function ensureFree(db: DB, id: string) {
  const result = await db.query(`SELECT 1 FROM rooms r WHERE ${active}`, [id])
  if (result.rowCount) throw new HttpError(409, 'Сначала завершите текущую партию')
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

async function createRoom(db: PoolClient, id: string, hostColor: Color, isPrivate: boolean) {
  if (!['white', 'black'].includes(hostColor) || typeof isPrivate !== 'boolean') {
    throw new HttpError(400, 'Выберите цвет и тип комнаты')
  }
  await lockPlayers(db, [id])
  await ensureFree(db, id)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
    const result = await db.query(
      `INSERT INTO rooms(code, host_id, host_color, is_private, board) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [code, id, hostColor, isPrivate, JSON.stringify(emptyBoard())],
    )
    if (result.rowCount) return readRoom(db, code)
  }
  throw new HttpError(503, 'Попробуйте создать комнату ещё раз')
}

async function joinRoom(db: PoolClient, code: string, id: string) {
  const before = await readRoom(db, code)
  if (before.status !== 'waiting') throw new HttpError(409, 'Эта комната уже закрыта')
  if (before.host.id === id) throw new HttpError(409, 'Вы уже в этой комнате')
  await lockPlayers(db, [before.host.id, id])
  await ensureFree(db, id)
  const joined = await db.query(
    "UPDATE rooms SET guest_id=$1, status='playing' WHERE code=$2 AND status='waiting'",
    [id, code],
  )
  if (!joined.rowCount) throw new HttpError(409, 'Эту комнату уже заняли')
  return readRoom(db, code)
}

async function lockedRoom(db: PoolClient, code: string, id: string) {
  const before = await readRoom(db, code)
  checkParticipant(before, id)
  if (before.status !== 'waiting' && before.status !== 'playing')
    throw new HttpError(409, 'Партия уже завершена')
  await lockPlayers(db, before.guest ? [before.host.id, before.guest.id] : [before.host.id])
  const room = await readRoom(db, code)
  if (room.status !== before.status) throw new HttpError(409, 'Состояние комнаты изменилось')
  return room
}

async function finish(db: PoolClient, room: Room, winner: Color | 'draw', reason: Room['reason']) {
  const guest = room.guest!
  const score = winner === 'draw' ? 0.5 : winner === room.hostColor ? 1 : 0
  const expected = 1 / (1 + 10 ** ((guest.rating - room.host.rating) / 400))
  const delta = Math.round(32 * (score - expected))

  await db.query(
    `UPDATE rooms SET status='finished', winner=$1, reason=$2, host_delta=$3 WHERE code=$4`,
    [winner, reason, delta, room.code],
  )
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

async function move(db: PoolClient, code: string, id: string, cell: number, moves: number) {
  const room = await lockedRoom(db, code, id)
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
  await db.query('UPDATE rooms SET board=$1, line=$2, moves=moves+1, last_cell=$3 WHERE code=$4', [
    JSON.stringify(next.board),
    JSON.stringify(next.line),
    cell,
    code,
  ])
  if (next.winner) await finish(db, room, next.winner, next.winner === 'draw' ? 'draw' : 'line')
  return readRoom(db, code)
}

async function leave(db: PoolClient, code: string, id: string, expectedStatus: unknown) {
  const room = await lockedRoom(db, code, id)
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

export function registerRooms(app: Express, pool: Pool) {
  app.get('/api/me', async (_, res) => {
    const user: User | null = res.locals.user
    if (!user) return void res.json({ user: null, room: null })
    const {
      rows: [room],
    } = await pool.query<Room>(`${roomQuery} WHERE ${active}`, [user.id])
    if (room) room.turn = turn(room.board)
    res.json({ user, room: room ?? null })
  })

  app.get('/api/rooms', async (_, res) => {
    const { rows: rooms } = await pool.query(`SELECT ${lobbyColumns} FROM rooms r
      JOIN users h ON r.host_id=h.id WHERE r.status='waiting' AND NOT r.is_private
      AND r.created_at > now() - interval '1 hour' ORDER BY r.created_at DESC LIMIT 100`)
    res.json({ rooms })
  })

  app.post('/api/rooms', async (req, res) => {
    const id = userId(res)
    const { hostColor, isPrivate } = req.body
    res.json({ room: await transaction(pool, (db) => createRoom(db, id, hostColor, isPrivate)) })
  })

  app.get('/api/rooms/:code', async (req, res) => {
    const id = userId(res)
    const room = await readRoom(pool, roomCode(req.params.code))
    checkParticipant(room, id)
    res.json({ room })
  })

  app.post('/api/rooms/:code/join', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    res.json({ room: await transaction(pool, (db) => joinRoom(db, code, id)) })
  })

  app.post('/api/rooms/:code/move', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    const { cell, moves } = req.body
    res.json({ room: await transaction(pool, (db) => move(db, code, id, cell, moves)) })
  })

  app.post('/api/rooms/:code/leave', async (req, res) => {
    const id = userId(res)
    const code = roomCode(req.params.code)
    res.json({ room: await transaction(pool, (db) => leave(db, code, id, req.body.status)) })
  })
}
