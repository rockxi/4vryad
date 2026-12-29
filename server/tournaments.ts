import { bracket } from '../shared/bracket.ts'
import { randomInt } from 'node:crypto'
import type { Express } from 'express'
import type { Pool, PoolClient } from 'pg'
import type {
  Room,
  Tournament,
  TournamentMatch,
  TournamentSource,
  TournamentSummary,
} from '../shared/api.ts'
import { control, initialClock } from '../shared/clock.ts'
import { emptyBoard, type Color } from '../shared/game.ts'
import { HttpError, transaction } from './db.ts'
import {
  activeTournament,
  checkSession,
  ensureFree,
  expiredSignup,
  lockPlayers,
  newCode,
  userId,
} from './lobby.ts'

const summary = `t.code, t.name, t.format, t.size, t.mode, t.seconds, t.rated, t.created_at AS "createdAt",
  t.owner_id AS "ownerId", CASE WHEN ${expiredSignup} THEN 'cancelled' ELSE t.status END AS status,
  CASE WHEN w.id IS NOT NULL THEN coalesce(u.name,'Удалённый игрок') END AS champion`
const tables = `FROM tournaments t
  LEFT JOIN tournament_entries w ON w.tournament_code=t.code AND w.place=1
  LEFT JOIN users u ON u.id=w.user_id`

function checkedCode(value: string) {
  const code = value.trim().toUpperCase()
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new HttpError(400, 'Проверьте код турнира')
  return code
}

export async function expireTournaments(pool: Pool) {
  await pool.query(
    `UPDATE tournaments t SET status='cancelled', finished_at=clock_timestamp() WHERE ${expiredSignup}`,
  )
}

async function read(db: Pool | PoolClient, code: string) {
  const {
    rows: [t],
  } = await db.query<Tournament>(
    `
    SELECT ${summary}, t.matches, roster.count, roster.entries
    ${tables}
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS count, coalesce(json_agg(json_build_object(
        'avatar', CASE WHEN p.status='active' THEN p.avatar END,
        'id', e.id, 'userId', e.user_id, 'name', coalesce(p.name, 'Удалённый игрок'),
        'rating', coalesce(p.rating, 0), 'out', e.eliminated, 'place', e.place)
        ORDER BY e.created_at, e.id), '[]') AS entries
      FROM tournament_entries e LEFT JOIN users p ON p.id=e.user_id WHERE e.tournament_code=t.code
    ) roster
    WHERE t.code=$1`,
    [code],
  )
  if (!t) throw new HttpError(404, 'Турнир не найден')
  return t
}

async function lockBracket(db: PoolClient, code: string) {
  // Take this lock after the acting players' account locks. A separate SELECT
  // gets the current roster even if a simultaneous finish or signup just committed.
  await db.query('SELECT code FROM tournaments WHERE code=$1 FOR UPDATE', [code])
  return read(db, code)
}

function seed({ entries, format }: Tournament) {
  const seats = entries.map((e) => e.id)
  for (let i = seats.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[seats[i], seats[j]] = [seats[j], seats[i]]
  }
  return bracket(seats, format)
}

async function openGame(db: PoolClient, t: Tournament, match: TournamentMatch, color: Color) {
  const player = (key: string | null) => t.entries.find((e) => e.id === key && !e.out)?.userId
  const a = player(match.a),
    b = player(match.b)
  if (!a || !b) throw new Error('Invalid tournament pairing')
  await db.query('DELETE FROM unseen_timeout WHERE user_id IN ($1,$2)', [a, b])
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode()
    // Give a returning spectator enough time to see the new board. The
    // opening move may still be played immediately, which starts the next clock.
    const result = await db.query(
      `INSERT INTO rooms
      (code, tournament_code, host_id, guest_id, host_color, is_private, status, board, mode, seconds, clock, rated)
      VALUES ($1,$2,$3,$4,$5,false,'playing',$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
      [
        code,
        t.code,
        a,
        b,
        color,
        JSON.stringify(emptyBoard()),
        t.mode,
        t.seconds,
        initialClock(t, Date.now() + 15_000),
        t.rated,
      ],
    )
    if (result.rowCount) {
      match.room = code
      match.status = 'playing'
      return
    }
  }
  throw new HttpError(503, 'Не удалось создать партию. Повторите попытку')
}

function resolved(match: TournamentMatch) {
  return match.status === 'finished' || match.status === 'bye'
}

function loser(match: TournamentMatch) {
  return match.winner === match.a ? match.b : match.a
}

function fromSource(t: Tournament, source: TournamentSource | null) {
  if (!source) return null
  const prior = t.matches[source.index]
  if (!resolved(prior)) return null
  return source.outcome === 'winner' ? prior.winner : loser(prior)
}

// Brackets already running at upgrade have only stage and slot coordinates.
// Their opening seats, winners and active room codes must remain untouched.
function upgradeClassic(t: Tournament) {
  if (t.format !== 'classic' || t.matches[0].kind) return
  const layout = bracket(t.entries.map((e) => e.id))
  t.matches = t.matches.map((match, i) => ({ ...layout[i], ...match }))
}

async function assignPlace(db: PoolClient, t: Tournament, id: string | null, place?: number) {
  if (!id || !place) return
  const e = t.entries.find((e) => e.id === id)!
  if (e.place === place) return
  if (e.place !== null) throw new Error('Conflicting tournament place')
  e.place = place
  if (t.format === 'places') e.out = true
  await db.query('UPDATE tournament_entries SET place=$2, eliminated=$3 WHERE id=$1', [id, place, e.out])
}

// A single pass in dependency order may resolve several byes, assign final
// places and launch simultaneous games across independent placement groups.
async function advance(db: PoolClient, t: Tournament) {
  upgradeClassic(t)
  const live = (id: string | null) => t.entries.some((e) => e.id === id && !e.out)
  for (const match of t.matches) {
    if (match.status === 'pending') {
      if (match.sources) {
        match.a = fromSource(t, match.sources[0])
        match.b = fromSource(t, match.sources[1])
        if (match.sources.some((source) => source && !resolved(t.matches[source.index]))) continue
      }
      if (live(match.a) && live(match.b)) {
        await openGame(db, t, match, randomInt(2) ? 'white' : 'black')
      } else {
        match.status = 'bye'
        // A withdrawn entry forfeits all subsequent games without changing Elo.
        // If both dropped out, keep their original draw order to settle the ranks.
        const fallback = t.format === 'places' ? (match.a ?? match.b) : null
        match.winner = [match.a, match.b].find(live) ?? fallback
      }
    }
    if (!resolved(match)) continue
    await assignPlace(db, t, match.winner, match.winPlace)
    if (t.format === 'places' || match.status === 'finished')
      await assignPlace(db, t, loser(match), match.lossPlace)
  }
  const status = t.matches.every(resolved)
    ? t.entries.some((e) => e.place === 1)
      ? 'finished'
      : 'cancelled'
    : 'playing'
  await db.query(
    `UPDATE tournaments SET status=$2,matches=$3,
    finished_at=CASE WHEN $2='playing' THEN NULL ELSE clock_timestamp() END WHERE code=$1`,
    [t.code, status, JSON.stringify(t.matches)],
  )
}

async function eliminate(db: PoolClient, t: Tournament, entry: string) {
  const loser = t.entries.find((e) => e.id === entry)!
  loser.out = true
  await db.query('UPDATE tournament_entries SET eliminated=true WHERE id=$1', [entry])
}

// Called by the room transaction after awarding Elo, including on resignation
// and worker-driven timeout. Never open a conventional rematch for these rooms.
export async function completePairing(db: PoolClient, room: Room, winner: Color | 'draw') {
  const t = await lockBracket(db, room.tournament!)
  const match = t.matches.find((m) => m.room === room.code && m.status === 'playing')
  if (!match || !match.a || !match.b || t.status !== 'playing')
    throw new HttpError(409, 'Партия в турнире уже завершена')
  if (winner === 'draw') {
    await openGame(db, t, match, room.hostColor === 'white' ? 'black' : 'white')
  } else {
    const first = winner === room.hostColor
    match.status = 'finished'
    match.winner = first ? match.a : match.b
    if (t.format === 'classic') await eliminate(db, t, first ? match.b : match.a)
  }
  await advance(db, t)
}

async function cancel(db: PoolClient, t: Tournament) {
  await db.query(
    "UPDATE tournaments SET status='cancelled', finished_at=clock_timestamp() WHERE code=$1",
    [t.code],
  )
}

async function withdraw(db: PoolClient, t: Tournament, id: string, moderation = false) {
  const entry = t.entries.find((e) => e.userId === id)
  if (!entry) throw new HttpError(403, 'Вы не участвуете в этом турнире')
  if (t.status === 'waiting') {
    if (t.ownerId === id) {
      if (!moderation) throw new HttpError(409, 'Организатор может отменить турнир до начала')
      await cancel(db, t)
    } else await db.query('DELETE FROM tournament_entries WHERE id=$1', [entry.id])
    return
  }
  if (t.status !== 'playing' || entry.out) throw new HttpError(409, 'Участие в турнире завершено')
  const game = t.matches.find((m) => m.status === 'playing' && (m.a === entry.id || m.b === entry.id))
  if (game) {
    if (!moderation) throw new HttpError(409, 'Сначала завершите свою партию')
    // The moderator cancels the room without changing ratings. Its other
    // participant advances by walkover and the rest of the bracket survives.
    game.status = 'bye'
    game.winner = game.a === entry.id ? game.b : game.a
  }
  await eliminate(db, t, entry.id)
  await advance(db, t)
}

export async function removeFromTournament(db: PoolClient, id: string) {
  const code = await activeTournament(db, [id])
  if (!code) return
  const t = await lockBracket(db, code)
  // A parallel finish may have just settled this player's place by walkover.
  if (!t.entries.some((e) => e.userId === id && !e.out)) return
  if (t.status === 'waiting' || t.status === 'playing') await withdraw(db, t, id, true)
}

async function addEntry(db: PoolClient, code: string, id: string) {
  await db.query('INSERT INTO tournament_entries(tournament_code,user_id) VALUES($1,$2)', [code, id])
}

async function create(db: PoolClient, id: string, session: string, body: Record<string, unknown>) {
  const { size, mode, seconds, format = 'classic', rated = true } = body
  if (typeof rated !== 'boolean') throw new HttpError(400, 'Выберите, учитывать ли рейтинг')
  if (format !== 'classic' && format !== 'places') throw new HttpError(400, 'Выберите формат турнира')
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if ([...name].length < 2 || name.length > 48 || /[\p{C}\p{Zl}\p{Zp}]/u.test(name))
    throw new HttpError(400, 'Введите название турнира от 2 до 48 символов')
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 3 || size > 16)
    throw new HttpError(400, 'Выберите от 3 до 16 игроков')
  if (mode !== 'blitz' && mode !== 'timed')
    throw new HttpError(400, 'Выберите режим с ограничением времени')
  let tc
  try {
    tc = control(mode, seconds)
  } catch (err) {
    if (err instanceof RangeError) throw new HttpError(400, err.message)
    throw err
  }
  await lockPlayers(db, [id])
  await ensureFree(db, id, session)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode()
    const inserted = await db.query(
      `INSERT INTO tournaments(code,owner_id,name,size,mode,seconds,format,rated)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [code, id, name, size, mode, tc.seconds, format, rated],
    )
    if (!inserted.rowCount) continue
    await addEntry(db, code, id)
    return read(db, code)
  }
  throw new HttpError(503, 'Попробуйте создать турнир ещё раз')
}

async function update(
  db: PoolClient,
  code: string,
  id: string,
  session: string,
  action: 'join' | 'leave' | 'cancel',
) {
  await lockPlayers(db, [id])
  if (action === 'join') await ensureFree(db, id, session)
  else await checkSession(db, id, session)
  const t = await lockBracket(db, code)
  if (action === 'cancel') {
    if (t.ownerId !== id) throw new HttpError(403, 'Отменить турнир может только организатор')
    if (t.status !== 'waiting') throw new HttpError(409, 'Отменить турнир можно только до начала')
    await cancel(db, t)
  } else if (action === 'leave') await withdraw(db, t, id)
  else {
    if (t.status !== 'waiting' || t.count >= t.size) throw new HttpError(409, 'Набор в турнир закрыт')
    await addEntry(db, code, id)
    if (t.count + 1 === t.size) {
      const full = await read(db, code)
      full.matches = seed(full)
      await advance(db, full)
    }
  }
  return read(db, code)
}

export function registerTournaments(app: Express, pool: Pool) {
  app.get('/api/tournaments', async (_, res) => {
    const { rows: tournaments } = await pool.query<TournamentSummary>(`
      SELECT ${summary}, (SELECT count(*)::int FROM tournament_entries e WHERE e.tournament_code=t.code) AS count
      ${tables}
      WHERE (t.status IN ('playing','waiting') AND NOT (${expiredSignup}))
         OR (t.status='finished' AND t.finished_at>now()-interval '24 hours')
      ORDER BY CASE t.status WHEN 'waiting' THEN 1 WHEN 'playing' THEN 2 ELSE 3 END,
               coalesce(t.finished_at,t.created_at) DESC LIMIT 100`)
    res.json({ tournaments })
  })
  app.get('/api/tournaments/:code', async (req, res) => {
    res.json({ tournament: await read(pool, checkedCode(req.params.code)) })
  })
  app.post('/api/tournaments', async (req, res) => {
    const id = userId(res)
    res.json({
      tournament: await transaction(pool, (db) => create(db, id, res.locals.sessionKey, req.body)),
    })
  })
  for (const action of ['join', 'leave', 'cancel'] as const) {
    app.post(`/api/tournaments/:code/${action}`, async (req, res) => {
      const id = userId(res)
      const code = checkedCode(req.params.code)
      res.json({
        tournament: await transaction(pool, (db) => update(db, code, id, res.locals.sessionKey, action)),
      })
    })
  }
}
