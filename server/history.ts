import type { Express } from 'express'
import type { Pool } from 'pg'
import { historyPageSize, type GameHistory, type PlayerHistory } from '../shared/history.ts'
import { HttpError } from './db.ts'
import { expiredSignup } from './lobby.ts'

function playerId(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new HttpError(400, 'Проверьте ссылку на игрока')
  return id
}

function offset(page: unknown = '0') {
  if (typeof page !== 'string' || !/^\d{1,7}$/.test(page))
    throw new HttpError(400, 'Неверная страница истории')
  return Number(page) * historyPageSize
}

const playerColumns = 'id, name, rating, wins, draws, losses, avatar'

// $1 is the profile, $2 is the authenticated viewer (or NULL). Current and
// archived rounds share the parent room's ownership and visibility. Apply
// both checks before counting, paginating or returning a specific position.
function visibleGames(position: boolean) {
  return `SELECT r.code, r.mode, r.seconds, r.rated, r.is_private, r.tournament_code,
      CASE WHEN r.host_id=$1 THEN r.guest_id ELSE r.host_id END AS opponent_id,
      CASE WHEN r.host_id=$1 THEN g.host_color
           WHEN g.host_color='white' THEN 'black' ELSE 'white' END AS color,
      CASE WHEN r.host_id=$1 THEN g.host_delta ELSE -g.host_delta END AS delta,
      g.round, g.winner, g.reason, g.moves, g.created_at, g.finished_at
      ${position ? ', g.board, g.line, g.last_cell, g.clock, g.move_log' : ''}
    FROM rooms r CROSS JOIN LATERAL (
      SELECT r.round, r.host_color, r.host_delta, r.winner, r.reason, r.moves, r.created_at, r.finished_at
        ${position ? ', r.board, r.line, r.last_cell, r.clock, r.move_log' : ''}
        WHERE r.status='finished' AND r.winner IS NOT NULL
      UNION ALL
      SELECT a.round, a.host_color, a.host_delta, a.winner, a.reason, a.moves, a.created_at, a.finished_at
        ${position ? ', a.board, a.line, a.last_cell, a.clock, a.move_log' : ''}
        FROM room_rounds a WHERE a.code=r.code
    ) g
    WHERE (r.host_id=$1 OR r.guest_id=$1)
      AND (NOT r.is_private OR $2::uuid IN (r.host_id,r.guest_id))
      ${position ? 'AND r.code=$3 AND g.round=$4' : ''}`
}

const gameColumns = `g.code, g.round, g.mode, g.seconds, g.rated, g.is_private AS "isPrivate", g.color,
  g.moves, g.winner, g.reason, g.delta, g.created_at AS "createdAt", g.finished_at AS "finishedAt",
  CASE WHEN g.winner='draw' THEN 'draw' WHEN g.winner=g.color THEN 'win' ELSE 'loss' END AS result,
  json_build_object('id', CASE WHEN o.status='active' THEN o.id END,
    'avatar', CASE WHEN o.status='active' THEN o.avatar END,
    'name', coalesce(o.name,'Удалённый игрок')) AS opponent,
  CASE WHEN t.code IS NOT NULL THEN json_build_object('code',t.code,'name',t.name) END AS tournament`
const gameJoins = `LEFT JOIN users o ON o.id=g.opponent_id
  LEFT JOIN tournaments t ON t.code=g.tournament_code`

// One snapshot keeps both page totals and results consistent across a
// simultaneous rematch, account link or tournament advancement.
const history = `
  WITH profile AS (
    SELECT ${playerColumns}, p.created_at AS "createdAt",
      (SELECT (1 + count(*))::int FROM users u
       WHERE u.status='active' AND (NOT u.admin OR u.wins+u.losses+u.draws>0)
         AND ((u.rating,u.rated_wins) > (p.rating,p.rated_wins)
           OR ((u.rating,u.rated_wins) = (p.rating,p.rated_wins) AND u.created_at < p.created_at))) AS rank
    FROM users p WHERE p.id=$1 AND p.status='active'
  ), games AS (${visibleGames(false)}),
  game_page AS (
    SELECT ${gameColumns} FROM games g ${gameJoins}
    ORDER BY coalesce(g.finished_at,g.created_at) DESC, g.code, g.round DESC
    LIMIT ${historyPageSize} OFFSET $3
  ), entries AS (
    SELECT t.code, t.name, t.size, t.mode, t.seconds, t.format, t.rated,
      CASE WHEN ${expiredSignup} THEN 'cancelled' ELSE t.status END AS status,
      t.created_at AS "createdAt", t.finished_at AS "finishedAt",
      coalesce(t.owner_id=$1,false) AS organizer, e.eliminated AS out, e.place
    FROM tournament_entries e JOIN tournaments t ON t.code=e.tournament_code
    WHERE e.user_id=$1
  ), event_page AS (
    SELECT * FROM entries ORDER BY "createdAt" DESC, code LIMIT ${historyPageSize} OFFSET $4
  )
  SELECT row_to_json(p) AS player,
    coalesce((SELECT json_agg(g) FROM game_page g),'[]') AS games,
    (SELECT count(*)::int FROM games) AS "gamesTotal",
    coalesce((SELECT json_agg(e) FROM event_page e),'[]') AS tournaments,
    (SELECT count(*)::int FROM entries) AS "tournamentsTotal"
  FROM profile p`

const position = `
  WITH profile AS (
    SELECT ${playerColumns} FROM users WHERE id=$1 AND status='active'
  ), games AS (${visibleGames(true)}),
  detail AS (
    SELECT ${gameColumns}, g.board, g.line, g.last_cell AS "lastCell", g.clock, g.move_log AS "moveLog"
    FROM games g ${gameJoins}
  )
  SELECT row_to_json(p) AS player, row_to_json(d) AS game FROM profile p CROSS JOIN detail d`

export function registerHistory(app: Express, pool: Pool) {
  app.get('/api/players/:id', async (req, res) => {
    const { rows } = await pool.query<PlayerHistory>(history, [
      playerId(req.params.id),
      res.locals.user?.id ?? null,
      offset(req.query.games),
      offset(req.query.tournaments),
    ])
    if (!rows[0]) throw new HttpError(404, 'Профиль игрока недоступен')
    res.json(rows[0])
  })

  app.get('/api/players/:id/games/:code/:round', async (req, res) => {
    const { id, code, round } = req.params
    if (!/^[a-z0-9]{6}$/i.test(code) || !/^[1-9]\d{0,9}$/.test(round) || Number(round) > 2147483647)
      throw new HttpError(400, 'Проверьте ссылку на партию')
    const { rows } = await pool.query<GameHistory>(position, [
      playerId(id),
      res.locals.user?.id ?? null,
      code.toUpperCase(),
      Number(round),
    ])
    if (!rows[0]) throw new HttpError(404, 'Эта партия недоступна для просмотра')
    res.json(rows[0])
  })
}
