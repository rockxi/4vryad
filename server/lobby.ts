import { randomInt } from 'node:crypto'
import type { Response } from 'express'
import type { Pool, PoolClient } from 'pg'
import type { User } from '../shared/api.ts'
import { HttpError } from './db.ts'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function newCode() {
  return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
}

export function userId(res: Response): string {
  const user: User | null = res.locals.user
  if (!user) throw new HttpError(401, 'Войдите в аккаунт')
  return user.id
}

export const expiredSignup =
  "t.status='waiting' AND t.created_at <= clock_timestamp() - interval '1 hour'"

export async function activeTournament(
  db: Pool | PoolClient,
  ids: string[],
): Promise<string | undefined> {
  const {
    rows: [entry],
  } = await db.query<{ code: string; expired: boolean }>(
    `SELECT t.code, (${expiredSignup}) AS expired
    FROM tournaments t JOIN tournament_entries e ON e.tournament_code=t.code
    WHERE e.user_id=ANY($1::uuid[]) AND NOT e.eliminated
      AND t.status IN ('waiting','playing')
    LIMIT 1`,
    [ids],
  )
  if (entry?.expired) {
    // A last signup may already hold the bracket lock and be opening games.
    // Never release a seat on wall time alone. Wait for that transaction first.
    await db.query(
      `UPDATE tournaments t SET status='cancelled', finished_at=clock_timestamp()
       WHERE t.code=$1 AND ${expiredSignup}`,
      [entry.code],
    )
    return activeTournament(db, ids)
  }
  return entry?.code
}

export async function checkSession(db: PoolClient, id: string, session: string) {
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

// An invitation reserves only the host. The invitee may choose another
// room or a tournament. Release all other waiting hosts when that happens.
export async function cancelInvitations(db: PoolClient, ids: string[], except?: string) {
  await db.query(
    `UPDATE rooms SET status='cancelled', reason='cancel'
     WHERE invited_id=ANY($1::uuid[]) AND status='waiting' AND code IS DISTINCT FROM $2`,
    [ids, except ?? null],
  )
}

async function requireIdle(db: PoolClient, id: string, target = false) {
  await db.query(
    `UPDATE rooms SET status='cancelled', reason='cancel'
     WHERE host_id=$1 AND status='waiting' AND invite_expires_at <= clock_timestamp()`,
    [id],
  )
  const result = await db.query(
    `SELECT 1 FROM rooms r WHERE (r.host_id=$1 OR r.guest_id=$1) AND r.status IN ('waiting','playing')`,
    [id],
  )
  if (result.rowCount)
    throw new HttpError(
      409,
      target ? 'Игрок уже занят в другой комнате' : 'Сначала завершите текущую партию',
    )
  if (await activeTournament(db, [id]))
    throw new HttpError(
      409,
      target ? 'Игрок участвует в турнире' : 'Сначала завершите участие в турнире',
    )
}

export async function ensureFree(
  db: PoolClient,
  id: string,
  session: string,
  { joining, inviting }: { joining?: string; inviting?: string } = {},
) {
  await checkSession(db, id, session)
  await requireIdle(db, id)
  if (inviting) await requireIdle(db, inviting, true)
  await cancelInvitations(db, [id], joining)
  await invalidateRematches(db, [id])
  await db.query('DELETE FROM unseen_timeout WHERE user_id=$1', [id])
}

// All room writes lock the participating accounts, in the same UUID order.
// This also serializes competing joins, moderation and concurrent tabs, without
// blocking other matches. Always re-read the position after obtaining the locks.
// NO KEY UPDATE is compatible with the foreign keys of new pairings created
// by the bracket while its entrants wait for the same tournament row lock.
export async function lockPlayers(db: PoolClient, ids: string[]) {
  const result = await db.query(
    `SELECT id FROM users WHERE id=ANY($1::uuid[]) AND status='active' ORDER BY id FOR NO KEY UPDATE`,
    [ids],
  )
  if (result.rowCount !== ids.length) throw new HttpError(409, 'Игрок больше недоступен')
}
