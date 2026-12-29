import { createHash, randomBytes, randomInt } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { LinkPreview, Player, User } from '../shared/api.ts'
import { HttpError, transaction } from './db.ts'
import { activeTournament, cancelInvitations, invalidateRematches } from './lobby.ts'

type Account = Player & {
  email: string | null
  telegram_id: string | null
  password_hash: string | null
  admin: boolean
  admin_bootstrap_hash: string | null
  status: string
}

export type LinkSession = {
  user: User
  sessionKey: string
  viaTelegram: boolean
}

const expired = () => new HttpError(409, 'Подтверждение устарело. Начните привязку заново')
const badCode = () => new HttpError(409, 'Код недействителен. Получите новый код в Telegram')
const denied = () => new HttpError(403, 'Откройте игру заново из своего аккаунта Telegram')
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function player({ id, name, rating, wins, draws, losses, avatar }: Player): Player {
  return { id, name, rating, wins, draws, losses, avatar }
}

async function checkSession(db: PoolClient, key: string, id: string, telegram: boolean) {
  const live = await db.query(
    `SELECT 1 FROM sessions WHERE digest=$1 AND user_id=$2 AND via_telegram=$3
     AND expires_at>clock_timestamp() FOR UPDATE`,
    [key, id, telegram],
  )
  if (!live.rowCount) throw expired()
}

async function checkIdle(db: PoolClient, ids: string[]) {
  const active = await db.query(
    `SELECT 1 FROM rooms WHERE status IN ('waiting','playing')
       AND (host_id=ANY($1::uuid[]) OR guest_id=ANY($1::uuid[])) LIMIT 1`,
    [ids],
  )
  if (await activeTournament(db, ids)) throw new HttpError(409, 'Сначала завершите участие в турнире')
  if (active.rowCount)
    throw new HttpError(409, 'Сначала завершите партию или закройте комнату в обоих профилях')
}

export async function createLinkCode(pool: Pool, session: LinkSession, identity: number) {
  const { user, sessionKey } = session
  return transaction(pool, async (db) => {
    const ok = await db.query(
      `SELECT 1 FROM users WHERE id=$1 AND telegram_id=$2 AND email IS NULL
       AND status='active' FOR UPDATE`,
      [user.id, identity],
    )
    if (!session.viaTelegram || !ok.rowCount) throw denied()
    await checkSession(db, sessionKey, user.id, true)
    await checkIdle(db, [user.id])
    // Asking for a replacement also invalidates a previous comparison on the site.
    await db.query('DELETE FROM account_links WHERE tg_user_id=$1', [user.id])
    const code = randomInt(1_000_000_000_000).toString().padStart(12, '0')
    const {
      rows: [result],
    } = await db.query(
      `INSERT INTO account_link_codes(digest, user_id, session_digest, expires_at)
       VALUES ($1,$2,$3,clock_timestamp()+interval '5 minutes')
       ON CONFLICT (user_id) DO UPDATE SET digest=excluded.digest,
         session_digest=excluded.session_digest, expires_at=excluded.expires_at
       RETURNING expires_at AS "expiresAt"`,
      [digest(code), user.id, sessionKey],
    )
    return { code, expiresAt: result.expiresAt }
  })
}

// Serialize with room creation, Elo, profile edits, moderation and competing links.
async function lockPair(
  db: PoolClient,
  session: LinkSession,
  emailId: string,
  tgId: string,
  tgKey: string,
) {
  const ids = [emailId, tgId]
  if (session.user.id !== (session.viaTelegram ? tgId : emailId)) throw expired()
  const { rows } = await db.query<Account>(
    `SELECT id, name, rating, wins, draws, losses, avatar, email, telegram_id, password_hash,
            status, admin, admin_bootstrap_hash
     FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
    [ids],
  )
  const email = rows.find((u) => u.id === emailId)
  const telegram = rows.find((u) => u.id === tgId)
  if (!email || !telegram) throw expired()
  if (rows.some((u) => u.status !== 'active'))
    throw new HttpError(403, 'Один из профилей заблокирован или деактивирован')
  if (!email.email || email.telegram_id || !telegram.telegram_id || telegram.email)
    throw new HttpError(409, 'Этот профиль уже связан с другим аккаунтом')
  await checkSession(db, tgKey, tgId, true)
  if (!session.viaTelegram) await checkSession(db, session.sessionKey, emailId, false)
  await checkIdle(db, ids)
  // Bind the choice to exactly what was compared, including credentials.
  return { email, telegram, snapshot: digest(JSON.stringify([email, telegram])) }
}

export async function previewLink(
  pool: Pool,
  session: LinkSession,
  verified: { id: string; password_hash: string },
  proof: { identity: number } | { code: string },
): Promise<LinkPreview> {
  return transaction(pool, async (db) => {
    let tgId = session.user.id
    let tgKey = session.sessionKey
    if ('code' in proof) {
      const {
        rows: [source],
      } = await db.query(
        'SELECT user_id, session_digest FROM account_link_codes WHERE digest=$1 AND expires_at>now()',
        [digest(proof.code)],
      )
      if (!source) throw badCode()
      tgId = source.user_id
      tgKey = source.session_digest
    }
    const { email, telegram, snapshot } = await lockPair(db, session, verified.id, tgId, tgKey)
    if (verified.password_hash !== email.password_hash) throw expired()
    if ('identity' in proof) {
      if (!session.viaTelegram || telegram.telegram_id !== String(proof.identity)) throw denied()
      await db.query('DELETE FROM account_link_codes WHERE user_id=$1', [tgId])
    } else {
      const consumed = await db.query(
        `DELETE FROM account_link_codes WHERE digest=$1 AND user_id=$2 AND session_digest=$3
         AND expires_at>clock_timestamp()`,
        [digest(proof.code), tgId, tgKey],
      )
      if (!consumed.rowCount) throw badCode()
    }
    await db.query('DELETE FROM account_links WHERE tg_user_id=$1 OR email_id=$2', [tgId, email.id])
    const token = randomBytes(32).toString('hex')
    const {
      rows: [result],
    } = await db.query(
      `INSERT INTO account_links(digest, session_digest, telegram_session, email_id, tg_user_id, snapshot, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '5 minutes')
       RETURNING expires_at AS "expiresAt"`,
      [digest(token), session.sessionKey, tgKey, email.id, tgId, snapshot],
    )
    return {
      token,
      expiresAt: result.expiresAt.toISOString(),
      email: player(email),
      telegram: player(telegram),
    }
  })
}

async function moveHistory(db: PoolClient, from: string, to: string) {
  // Keep established friends from either profile. For overlapping pending
  // requests keep the selected profile's direction, never imply consent.
  await cancelInvitations(db, [from, to])
  await db.query(
    `INSERT INTO friendships(sender_id,recipient_id,accepted,updated_at)
       SELECT CASE WHEN sender_id=$1 THEN $2::uuid ELSE sender_id END,
              CASE WHEN recipient_id=$1 THEN $2::uuid ELSE recipient_id END, accepted, updated_at
       FROM friendships WHERE (sender_id=$1 OR recipient_id=$1) AND sender_id<>$2 AND recipient_id<>$2
     ON CONFLICT (least(sender_id,recipient_id), greatest(sender_id,recipient_id))
     DO UPDATE SET accepted=true, updated_at=excluded.updated_at
       WHERE excluded.accepted AND NOT friendships.accepted`,
    [from, to],
  )
  // If these two accounts once played each other, leave the retained seat
  // intact. The removed seat becomes NULL, as with a normal account deletion.
  await db.query(
    `UPDATE rooms SET
       host_id=CASE WHEN host_id=$1 THEN nullif($2::uuid,guest_id) ELSE host_id END,
       guest_id=CASE WHEN guest_id=$1 THEN nullif($2::uuid,host_id) ELSE guest_id END
     WHERE host_id=$1 OR guest_id=$1`,
    [from, to],
  )
  await db.query('UPDATE tournaments SET owner_id=$2 WHERE owner_id=$1', [from, to])
  await db.query(
    `UPDATE tournament_entries e SET user_id=$2 WHERE user_id=$1
    AND NOT EXISTS (SELECT FROM tournament_entries kept
      WHERE kept.tournament_code=e.tournament_code AND kept.user_id=$2)`,
    [from, to],
  )
  await db.query('UPDATE chat_messages SET author_id=$2 WHERE author_id=$1', [from, to])
  await db.query(
    `INSERT INTO chat_mentions(message_id,user_id,name,position)
     SELECT message_id,$2,name,position FROM chat_mentions WHERE user_id=$1
     ON CONFLICT (message_id,user_id) DO NOTHING`,
    [from, to],
  )
}

// Called inside the same transaction that issues the replacement session.
export async function confirmLink(
  db: PoolClient,
  session: LinkSession,
  token: string,
  keep: 'telegram' | 'email',
) {
  const keys = [digest(token), session.sessionKey]
  const {
    rows: [pending],
  } = await db.query(
    `SELECT email_id,tg_user_id,telegram_session FROM account_links
     WHERE digest=$1 AND session_digest=$2 AND expires_at>now()`,
    keys,
  )
  if (!pending) throw expired()
  const pair = await lockPair(
    db,
    session,
    pending.email_id,
    pending.tg_user_id,
    pending.telegram_session,
  )
  const consumed = await db.query(
    `DELETE FROM account_links WHERE digest=$1 AND session_digest=$2
     AND snapshot=$3 AND expires_at>clock_timestamp()`,
    [...keys, pair.snapshot],
  )
  if (!consumed.rowCount) throw expired()
  const { email, telegram } = pair
  const selected = pair[keep]
  const removed = keep === 'email' ? telegram : email
  await db.query('DELETE FROM sessions WHERE user_id IN ($1,$2)', [email.id, telegram.id])
  await invalidateRematches(db, [email.id, telegram.id])
  await moveHistory(db, removed.id, selected.id)
  await db.query('DELETE FROM users WHERE id=$1', [removed.id])
  await db.query(
    `UPDATE users SET email=$2,password_hash=$3,telegram_id=$4,admin=$5,admin_bootstrap_hash=$6
     WHERE id=$1`,
    [
      selected.id,
      email.email,
      email.password_hash,
      telegram.telegram_id,
      email.admin,
      email.admin_bootstrap_hash,
    ],
  )
  return selected.id
}

export async function purgeLinks(pool: Pool) {
  await pool.query('DELETE FROM account_link_codes WHERE expires_at<=now()')
  await pool.query('DELETE FROM account_links WHERE expires_at<=now()')
}
