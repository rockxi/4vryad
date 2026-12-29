import { createHash, randomBytes, randomInt } from 'node:crypto'
import type { Request, Response } from 'express'
import type { Pool, PoolClient } from 'pg'
import { HttpError, transaction } from './db.ts'
import { telegramIdentity } from './telegram.ts'

const expired = () =>
  new HttpError(409, 'Запрос устарел или уже использован. Начните вход на сайте заново')
const denied = () => new HttpError(403, 'Откройте ссылку для входа в Telegram заново')
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

function browserOrigin(req: Request) {
  // app.ts has already checked Origin against the configured site allowlist.
  const origin = req.get('origin')
  if (!origin) throw new HttpError(403, 'Начните вход на сайте игры')
  return origin
}

export async function startLogin(pool: Pool, req: Request, token?: string) {
  if (!token) throw new HttpError(503, 'Вход через Telegram не настроен')
  const requestId = randomBytes(16).toString('hex')
  const secret = randomBytes(32).toString('hex')
  // This number is only for visual comparison. It never serves as a credential.
  const number = randomInt(10_000).toString().padStart(4, '0')
  const {
    rows: [result],
  } = await pool.query(
    `INSERT INTO telegram_logins(request_id,secret_digest,origin,number,expires_at)
     VALUES ($1,$2,$3,$4,clock_timestamp()+interval '5 minutes')
     RETURNING expires_at AS "expiresAt"`,
    [requestId, hash(secret), browserOrigin(req), number],
  )
  return { requestId, secret, number, expiresAt: result.expiresAt }
}

export async function reviewLogin(
  pool: Pool,
  req: Request,
  res: Response,
  token?: string,
  allow?: boolean,
) {
  if (!res.locals.user) throw new HttpError(401, 'Войдите в игру через Telegram')
  if (!res.locals.inMiniApp) throw denied()
  const identity = telegramIdentity(req.body.initData, token, 600)
  const id = identity.start?.match(/^login_([0-9a-f]{32})$/)?.[1]
  if (!id) throw denied()
  return transaction(pool, async (db) => {
    const live = await db.query(
      `SELECT 1 FROM users u JOIN sessions s ON u.id=s.user_id
       WHERE u.id=$1 AND s.digest=$2 AND u.telegram_id=$3 AND u.status='active'
         AND s.in_mini_app AND s.via_telegram AND s.expires_at>clock_timestamp() FOR SHARE`,
      [res.locals.user.id, res.locals.sessionKey, identity.id],
    )
    if (!live.rowCount) throw denied()
    const pending = `request_id=$1 AND NOT declined AND approved_session IS NULL AND expires_at>clock_timestamp()`
    if (allow === undefined) {
      const {
        rows: [row],
      } = await db.query(
        `SELECT origin,number,expires_at AS "expiresAt" FROM telegram_logins WHERE ${pending}`,
        [id],
      )
      if (!row) throw expired()
      return { domain: new URL(row.origin).host, number: row.number, expiresAt: row.expiresAt }
    }
    const result = await db.query(
      `UPDATE telegram_logins SET declined=$2,approved_session=$3 WHERE ${pending}`,
      [id, !allow, allow ? res.locals.sessionKey : null],
    )
    if (!result.rowCount) throw expired()
    return { ok: true }
  })
}

function browserProof(req: Request) {
  const { requestId, secret } = req.body
  if (
    typeof requestId !== 'string' ||
    !/^[0-9a-f]{32}$/.test(requestId) ||
    typeof secret !== 'string' ||
    !/^[0-9a-f]{64}$/.test(secret)
  )
    throw new HttpError(400, 'Проверьте данные запроса на вход')
  return [requestId, hash(secret), browserOrigin(req)]
}

const match = 'request_id=$1 AND secret_digest=$2 AND origin=$3 AND expires_at>clock_timestamp()'

export async function cancelLogin(pool: Pool, req: Request) {
  await pool.query(`DELETE FROM telegram_logins WHERE ${match}`, browserProof(req))
  return { ok: true }
}

// Redeem the browser-only secret once, in the transaction issuing the web cookie.
// Lock the player and approving session before the login row, as in /approve.
export async function redeemLogin(db: PoolClient, req: Request) {
  const proof = browserProof(req)
  const {
    rows: [pending],
  } = await db.query(`SELECT declined,approved_session FROM telegram_logins WHERE ${match}`, proof)
  if (!pending) throw expired()
  if (pending.declined) throw new HttpError(409, 'Вход отклонён в Telegram')
  if (!pending.approved_session) return null
  const {
    rows: [live],
  } = await db.query(
    `SELECT u.id FROM users u JOIN sessions s ON s.user_id=u.id
     WHERE s.digest=$1 AND s.in_mini_app AND s.via_telegram AND s.expires_at>clock_timestamp()
     AND u.status='active' AND u.telegram_id IS NOT NULL FOR UPDATE`,
    [pending.approved_session],
  )
  if (!live) throw expired()
  const consumed = await db.query(`DELETE FROM telegram_logins WHERE ${match} AND approved_session=$4`, [
    ...proof,
    pending.approved_session,
  ])
  if (!consumed.rowCount) throw expired()
  return live.id as string
}
