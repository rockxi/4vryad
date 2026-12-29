import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { Express, Request, RequestHandler, Response } from 'express'
import { ipKeyGenerator, rateLimit } from 'express-rate-limit'
import type { Pool, PoolClient } from 'pg'
import type { ProfileUpdate, User } from '../shared/api.ts'
import { HttpError, transaction } from './db.ts'
import { telegramIdentity } from './telegram.ts'
import { cancelLogin, redeemLogin, reviewLogin, startLogin } from './telegram-login.ts'
import { confirmLink, createLinkCode, previewLink, type LinkSession } from './links.ts'
import { cancelInvitations, invalidateRematches } from './lobby.ts'
import { removeFromTournament } from './tournaments.ts'

const playerColumns = 'id, name, rating, wins, draws, losses, avatar'
const userColumns = `${playerColumns}, email, admin, (telegram_id IS NOT NULL) AS telegram, avatar_source AS "avatarSource"`
const managedColumns = `${userColumns}, status, created_at as "createdAt"`
const sessionDays = 30

function requestEmail(req: Request) {
  return typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : ''
}

function profileName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (name.length < 2 || name.length > 24 || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new HttpError(400, 'Введите имя от 2 до 24 символов')
  }
  return name
}

function validEmail(value: string) {
  return value.length <= 254 && /^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u.test(value)
}

function validPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128
}

function deriveKey(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    const params = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
    scrypt(password, salt, 64, params, (err, result) => (err ? reject(err) : resolve(result)))
  })
}

async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const key = await deriveKey(password, salt)
  return `${salt.toString('hex')}:${key.toString('hex')}`
}

async function passwordMatches(password: string, hash?: string) {
  const [salt, digest] = hash?.split(':') ?? []
  // Run the same expensive operation when a login email isn't registered.
  const key = await deriveKey(password, salt ? Buffer.from(salt, 'hex') : randomBytes(16))
  return !!digest && timingSafeEqual(key, Buffer.from(digest, 'hex'))
}

async function verifyCredentials(pool: Pool, email: string, password: unknown) {
  const denied = new HttpError(401, 'Неверная почта или пароль')
  if (!validEmail(email) || !validPassword(password)) throw denied
  const {
    rows: [account],
  } = await pool.query<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email=$1',
    [email],
  )
  if (!(await passwordMatches(password, account?.password_hash))) throw denied
  return account
}

export async function bootstrapAdmin(pool: Pool, email: string, password: string) {
  email = email.trim().toLowerCase()
  if (!validEmail(email) || !validPassword(password))
    throw new Error('Check ADMIN_EMAIL and ADMIN_PASSWORD')
  await transaction(pool, async (db) => {
    const {
      rows: [current],
    } = await db.query('SELECT id, email, admin_bootstrap_hash FROM users WHERE admin FOR UPDATE')
    if (!current) {
      // Never grant admin privileges to a pre-existing unverified account.
      await db.query(
        'INSERT INTO users(name, email, password_hash, admin_bootstrap_hash, admin) VALUES ($1, $2, $3, $3, true)',
        ['Администратор', email, await hashPassword(password)],
      )
    } else {
      if (current.email !== email) throw new Error('ADMIN_EMAIL differs from the existing administrator')
      // Password changes made in the profile do not rotate the bootstrap credential.
      // An explicit change to ADMIN_PASSWORD still lets the operator regain access.
      if (!(await passwordMatches(password, current.admin_bootstrap_hash))) {
        await db.query('UPDATE users SET password_hash=$1, admin_bootstrap_hash=$1 WHERE id=$2', [
          await hashPassword(password),
          current.id,
        ])
        await db.query('DELETE FROM sessions WHERE user_id=$1', [current.id])
      }
    }
  })
}

async function updateProfile(pool: Pool, id: string, session: string, fields: ProfileUpdate) {
  const { name, currentPassword, newPassword } = fields
  if (Object.keys(fields).some((key) => !['name', 'currentPassword', 'newPassword'].includes(key))) {
    throw new HttpError(400, 'В профиле можно изменить только имя и пароль')
  }
  const nextName = name === undefined ? null : profileName(name)
  const changePassword = newPassword !== undefined || currentPassword !== undefined
  if (!nextName && !changePassword) throw new HttpError(400, 'Укажите имя или новый пароль')

  const denied = new HttpError(401, 'Войдите в аккаунт')
  let oldHash: string | null = null
  let nextHash: string | null = null
  if (changePassword) {
    if (!validPassword(newPassword))
      throw new HttpError(400, 'Новый пароль должен содержать от 8 до 128 символов')
    if (!validPassword(currentPassword)) throw new HttpError(400, 'Введите текущий пароль')
    // Keep the expensive scrypt operations outside the account lock, which
    // is also used to adjudicate timed turns. Compare the hash again below.
    const {
      rows: [account],
    } = await pool.query("SELECT password_hash FROM users WHERE id=$1 AND status='active'", [id])
    if (!account) throw denied
    if (!account.password_hash) throw new HttpError(400, 'Для входа через Telegram пароль не нужен')
    if (!(await passwordMatches(currentPassword, account.password_hash))) {
      throw new HttpError(400, 'Неверный текущий пароль')
    }
    oldHash = account.password_hash
    nextHash = await hashPassword(newPassword)
  }

  return transaction(pool, async (db) => {
    const {
      rows: [current],
    } = await db.query("SELECT password_hash FROM users WHERE id=$1 AND status='active' FOR UPDATE", [
      id,
    ])
    if (!current) throw denied
    // Check the session after acquiring the account lock. Another device
    // might already have changed the password and revoked this session.
    const live = await db.query(
      'SELECT 1 FROM sessions WHERE user_id=$1 AND digest=$2 AND expires_at>clock_timestamp() FOR UPDATE',
      [id, session],
    )
    if (!live.rowCount) throw denied
    if (oldHash && oldHash !== current.password_hash)
      throw new HttpError(409, 'Пароль уже изменён. Повторите попытку')
    const {
      rows: [user],
    } = await db.query(
      `UPDATE users SET name=COALESCE($2,name), password_hash=COALESCE($3,password_hash)
       WHERE id=$1 RETURNING ${userColumns}`,
      [id, nextName, nextHash],
    )
    if (nextHash) await db.query('DELETE FROM sessions WHERE user_id=$1 AND digest<>$2', [id, session])
    return user
  })
}

function sessionDigest(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

type Method = 'password' | 'mini' | 'telegram'

async function issueSession(db: PoolClient, id: string, method: Method = 'password') {
  const token = randomBytes(32).toString('hex')
  await db.query('DELETE FROM sessions WHERE expires_at <= now()')
  await db.query(
    `INSERT INTO sessions (user_id, digest, expires_at, via_telegram, in_mini_app)
     VALUES ($1, $2, now() + $3 * interval '1 day', $4, $5)`,
    [id, sessionDigest(token), sessionDays, method !== 'password', method === 'mini'],
  )
  return token
}

const requireAdmin: RequestHandler = (_, res, next) => {
  const user: User | null = res.locals.user
  if (!user) throw new HttpError(401, 'Войдите в аккаунт')
  if (!user.admin) throw new HttpError(403, 'Только для администратора')
  next()
}

function accountId(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'Проверьте идентификатор пользователя')
  }
  return value
}

function checkFields(req: Request, fields: string[]) {
  if (Object.keys(req.body).some((key) => !fields.includes(key)))
    throw new HttpError(400, 'Проверьте формат данных')
}

function linkSession(res: Response): LinkSession {
  const { user, sessionKey, viaTelegram } = res.locals
  if (!user) throw new HttpError(401, 'Войдите в аккаунт')
  if (viaTelegram && !res.locals.inMiniApp)
    throw new HttpError(403, 'Для привязки откройте игру через @vryad4_bot')
  return { user, sessionKey, viaTelegram }
}

async function moderate(db: PoolClient, id: string, action: unknown) {
  const {
    rows: [target],
  } = await db.query('SELECT admin FROM users WHERE id = $1 FOR NO KEY UPDATE', [id])
  if (!target) throw new HttpError(404, 'Пользователь не найден')
  if (target.admin) throw new HttpError(403, 'Нельзя изменить аккаунт администратора')
  if (action !== 'active') {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [id])
    await db.query('DELETE FROM friendships WHERE NOT accepted AND (sender_id=$1 OR recipient_id=$1)', [
      id,
    ])
    await cancelInvitations(db, [id])
    await invalidateRematches(db, [id])
    await removeFromTournament(db, id)
    await db.query(
      `UPDATE rooms SET status='cancelled', reason='moderation',
                         clock=jsonb_set(clock,'{startedAt}','null')
                    WHERE (host_id=$1 OR guest_id=$1) AND status IN ('waiting', 'playing')`,
      [id],
    )
  }
  if (action === 'delete') {
    await db.query('DELETE FROM users WHERE id=$1', [id])
    return { ok: true }
  }
  const {
    rows: [user],
  } = await db.query(`UPDATE users SET status=$1 WHERE id=$2 RETURNING ${managedColumns}`, [action, id])
  return { user }
}

function requireActive(status: string) {
  if (status === 'blocked') throw new HttpError(403, 'Аккаунт заблокирован')
  if (status !== 'active') throw new HttpError(403, 'Аккаунт деактивирован')
}

export function registerAccounts(
  app: Express,
  pool: Pool,
  secure: boolean,
  telegramToken?: string,
  syncPhoto?: (user: User) => void,
) {
  const cookie = secure ? '__Host-four_session' : 'four_session'
  const cookieOptions = { path: '/', sameSite: 'lax' as const, httpOnly: true, secure }
  const telegramOptions = secure
    ? { ...cookieOptions, sameSite: 'none' as const, partitioned: true }
    : cookieOptions
  const clearSession = (res: Response) => {
    res.clearCookie(cookie, cookieOptions)
    if (secure) res.clearCookie(cookie, telegramOptions)
  }
  const sendSession = (res: Response, user: User, token: string, method: Method = 'password') => {
    syncPhoto?.(user)
    // Avoid two cookies with the same name when switching sign-in methods.
    // Clear first for browsers which don't implement partitioning.
    const mini = method === 'mini'
    if (secure && digest(res.req) && res.locals.inMiniApp !== mini) {
      res.clearCookie(cookie, mini ? cookieOptions : telegramOptions)
    }
    const options = mini ? telegramOptions : cookieOptions
    res.cookie(cookie, token, { ...options, maxAge: sessionDays * 86400_000 })
    res.json({ user: method === 'password' ? user : { ...user, admin: false } })
  }
  const digest = (req: Request) => {
    const token = req.headers.cookie
      ?.split(';')
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookie + '='))
      ?.slice(cookie.length + 1)
    return token && /^[a-f0-9]{64}$/.test(token) ? sessionDigest(token) : null
  }
  app.use('/api', async (req, res, next) => {
    res.locals.user = null
    const hash = digest(req)
    if (hash) {
      const {
        rows: [session],
      } = await pool.query(
        `SELECT ${userColumns}, via_telegram, in_mini_app FROM users JOIN sessions ON users.id=sessions.user_id
         WHERE digest=$1 AND expires_at>now() AND status='active'`,
        [hash],
      )
      if (session) {
        const { via_telegram, in_mini_app, ...user } = session
        if (via_telegram) user.admin = false
        res.locals.user = user
        res.locals.viaTelegram = via_telegram
        res.locals.inMiniApp = in_mini_app
        res.locals.sessionKey = hash
      }
    }
    next()
  })

  // The upstream proxy may multiplex all players through one IP address.
  // Only valid database-backed sessions get a dedicated polling budget.
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      limit: (_, res) => (res.locals.sessionKey ? 300 : 1800),
      keyGenerator: (req, res) => res.locals.sessionKey ?? ipKeyGenerator(req.ip ?? '127.0.0.1'),
      message: { error: 'Слишком много запросов. Попробуйте через минуту' },
    }),
  )
  const authLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Слишком много попыток. Попробуйте через минуту' },
  })
  const failedLoginLimit = rateLimit({
    windowMs: 5 * 60_000,
    limit: 8,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req, res) => sessionDigest(res.locals.linkEmail ?? requestEmail(req)),
    message: { error: 'Слишком много неудачных попыток входа. Повторите через 5 минут' },
  })

  app.post('/api/register', authLimit, async (req, res) => {
    const { password } = req.body
    const email = requestEmail(req)
    const name = profileName(req.body.name)
    if (!validEmail(email)) throw new HttpError(400, 'Проверьте адрес электронной почты')
    if (!validPassword(password))
      throw new HttpError(400, 'Пароль должен содержать от 8 до 128 символов')
    const hash = await hashPassword(password)
    const session = await transaction(pool, async (db) => {
      const {
        rows: [user],
      } = await db.query(
        `INSERT INTO users(name, email, password_hash) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING RETURNING ${userColumns}`,
        [name, email, hash],
      )
      if (!user) throw new HttpError(409, 'Этот адрес уже зарегистрирован')
      return { user, token: await issueSession(db, user.id) }
    })
    sendSession(res, session.user, session.token)
  })

  app.post('/api/login', authLimit, failedLoginLimit, async (req, res) => {
    const { password } = req.body
    const email = requestEmail(req)
    const account = await verifyCredentials(pool, email, password)

    const session = await transaction(pool, async (db) => {
      const {
        rows: [record],
      } = await db.query(
        `SELECT ${userColumns}, status FROM users WHERE id=$1 AND password_hash=$2 FOR UPDATE`,
        [account.id, account.password_hash],
      )
      if (!record) throw new HttpError(401, 'Неверная почта или пароль')
      const { status, ...user } = record
      requireActive(status)
      return { user, token: await issueSession(db, user.id) }
    })
    sendSession(res, session.user, session.token)
  })

  const telegramLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Слишком много попыток входа через Telegram. Повторите через минуту' },
  })
  app.post('/api/auth/telegram', telegramLimit, async (req, res) => {
    const identity = telegramIdentity(req.body.initData, telegramToken)
    const previous = res.locals.sessionKey
    const session = await transaction(pool, async (db) => {
      // Derive the default name only at signup. Never link by username or email.
      await db.query(
        'INSERT INTO users(name, telegram_id) VALUES ($1, $2) ON CONFLICT (telegram_id) DO NOTHING',
        [identity.name, identity.id],
      )
      const {
        rows: [record],
      } = await db.query(`SELECT ${userColumns}, status FROM users WHERE telegram_id=$1 FOR UPDATE`, [
        identity.id,
      ])
      if (!record) throw new HttpError(401, 'Войдите в аккаунт заново')
      const { status, ...user } = record
      user.admin = false
      if (previous) {
        const {
          rows: [live],
        } = await db.query(
          'SELECT user_id, in_mini_app FROM sessions WHERE digest=$1 AND expires_at>clock_timestamp() FOR UPDATE',
          [previous],
        )
        if (!live) throw new HttpError(409, 'Сессия изменилась. Откройте игру заново')
        if (live.user_id === user.id && status === 'active' && live.in_mini_app)
          return { user, status, token: null }
        await db.query('DELETE FROM sessions WHERE digest=$1', [previous])
      }
      return {
        user,
        status,
        token: status === 'active' ? await issueSession(db, user.id, 'mini') : null,
      }
    })
    // Commit revocation even if a verified identity is currently blocked.
    if (session.status !== 'active') clearSession(res)
    requireActive(session.status)
    if (session.token) sendSession(res, session.user, session.token, 'mini')
    else {
      syncPhoto?.(session.user)
      res.json({ user: session.user })
    }
  })

  app.post('/api/auth/telegram/start', telegramLimit, async (req, res) => {
    checkFields(req, [])
    if (res.locals.user) throw new HttpError(409, 'Вы уже вошли в игру. Обновите страницу')
    res.json(await startLogin(pool, req, telegramToken))
  })
  app.post('/api/auth/telegram/info', telegramLimit, async (req, res) => {
    checkFields(req, ['initData'])
    res.json(await reviewLogin(pool, req, res, telegramToken))
  })
  app.post('/api/auth/telegram/approve', telegramLimit, async (req, res) => {
    checkFields(req, ['initData', 'allow'])
    if (typeof req.body.allow !== 'boolean') throw new HttpError(400, 'Подтвердите или отклоните вход')
    res.json(await reviewLogin(pool, req, res, telegramToken, req.body.allow))
  })
  app.post('/api/auth/telegram/cancel', async (req, res) => {
    checkFields(req, ['requestId', 'secret'])
    res.json(await cancelLogin(pool, req))
  })
  app.post('/api/auth/telegram/check', async (req, res) => {
    checkFields(req, ['requestId', 'secret'])
    if (res.locals.user) throw new HttpError(409, 'Вы уже вошли в игру. Обновите страницу')
    const session = await transaction(pool, async (db) => {
      const id = await redeemLogin(db, req)
      if (!id) return null
      const {
        rows: [user],
      } = await db.query(`SELECT ${userColumns} FROM users WHERE id=$1`, [id])
      return { user, token: await issueSession(db, id, 'telegram') }
    })
    if (session) sendSession(res, session.user, session.token, 'telegram')
    else res.json({ user: null })
  })

  const linkLimit = rateLimit({
    windowMs: 5 * 60_000,
    limit: 24,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (_, res) => !res.locals.user,
    keyGenerator: (_, res) => res.locals.user.id,
    message: { error: 'Слишком много попыток привязки. Повторите через 5 минут' },
  })
  app.use('/api/link', linkLimit)
  app.post('/api/link/code', async (req, res) => {
    const session = linkSession(res)
    if (!session.viaTelegram) throw new HttpError(403, 'Код можно получить только в Telegram')
    checkFields(req, ['initData'])
    const proof = telegramIdentity(req.body.initData, telegramToken, 600)
    res.json(await createLinkCode(pool, session, proof.id))
  })

  const linkEmail: RequestHandler = (req, res, next) => {
    const session = linkSession(res)
    checkFields(
      req,
      session.viaTelegram ? ['email', 'password', 'initData'] : ['password', 'code', 'expectedId'],
    )
    // Cookies are shared between tabs. Never consume a code for a profile
    // other than the one that was displayed when the form was opened.
    if (!session.viaTelegram && req.body.expectedId !== session.user.id)
      throw new HttpError(409, 'Аккаунт изменился. Обновите страницу и проверьте профиль')
    res.locals.linkEmail = session.viaTelegram ? requestEmail(req) : session.user.email
    next()
  }
  app.post('/api/link/preview', authLimit, linkEmail, failedLoginLimit, async (req, res) => {
    const session = linkSession(res)
    const { password, initData, code } = req.body
    const proof = session.viaTelegram
      ? { identity: telegramIdentity(initData, telegramToken, 600).id }
      : { code: typeof code === 'string' ? code.replace(/[\s-]/g, '') : '' }
    if (proof.code !== undefined && !/^\d{12}$/.test(proof.code))
      throw new HttpError(400, 'Введите 12 цифр из Telegram')
    const credentials = await verifyCredentials(pool, res.locals.linkEmail, password)
    res.json(await previewLink(pool, session, credentials, proof))
  })
  app.post('/api/link/confirm', async (req, res) => {
    const current = linkSession(res)
    checkFields(req, ['token', 'keep'])
    const { token, keep } = req.body
    if (keep !== 'email' && keep !== 'telegram')
      throw new HttpError(400, 'Выберите, какой профиль оставить')
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token))
      throw new HttpError(400, 'Начните привязку заново')
    const method = current.viaTelegram ? 'mini' : 'password'
    const session = await transaction(pool, async (db) => {
      const id = await confirmLink(db, current, token, keep)
      const {
        rows: [user],
      } = await db.query(`SELECT ${userColumns} FROM users WHERE id=$1`, [id])
      return { user, token: await issueSession(db, id, method) }
    })
    sendSession(res, session.user, session.token, method)
  })

  const profileLimit = rateLimit({
    windowMs: 5 * 60_000,
    limit: 8,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req, res) =>
      !res.locals.user || (req.body.currentPassword === undefined && req.body.newPassword === undefined),
    keyGenerator: (_, res) => res.locals.user.id,
    message: { error: 'Слишком много попыток смены пароля. Повторите через 5 минут' },
  })
  app.patch('/api/profile', profileLimit, async (req, res) => {
    const user: User | null = res.locals.user
    if (!user) throw new HttpError(401, 'Войдите в аккаунт')
    const updated = await updateProfile(pool, user.id, res.locals.sessionKey, req.body)
    if (res.locals.viaTelegram) updated.admin = false
    res.json({ user: updated })
  })

  app.post('/api/logout', async (req, res) => {
    await pool.query('DELETE FROM sessions WHERE digest=$1', [digest(req)])
    clearSession(res)
    res.json({ ok: true })
  })

  app.get('/api/leaderboard', async (_, res) => {
    const { rows: players } = await pool.query(`SELECT ${playerColumns} FROM users
      WHERE status='active' AND (NOT admin OR wins+losses+draws > 0)
      ORDER BY rating DESC, rated_wins DESC, created_at LIMIT 100`)
    res.json({ players })
  })

  app.use('/api/admin', requireAdmin)

  app.get('/api/admin/users', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 254) : ''
    const limit = Number(req.query.limit ?? 50)
    const offset = Number(req.query.offset ?? 0)
    if (
      !Number.isSafeInteger(limit) ||
      !Number.isSafeInteger(offset) ||
      limit < 1 ||
      limit > 100 ||
      offset < 0 ||
      q.includes('\0')
    ) {
      throw new HttpError(400, 'Проверьте параметры поиска')
    }
    const where = `FROM users WHERE strpos(lower(name),lower($1))>0 OR strpos(email,lower($1))>0`
    const { rows: users } = await pool.query(
      `SELECT ${managedColumns} ${where}
      ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
      [q, limit, offset],
    )
    const {
      rows: [{ total }],
    } = await pool.query(`SELECT count(*)::int as total ${where}`, [q])
    res.json({ users, total })
  })

  app.patch('/api/admin/users/:id', async (req, res) => {
    const { status } = req.body
    if (!['active', 'inactive', 'blocked'].includes(status))
      throw new HttpError(400, 'Неизвестный статус')
    const id = accountId(req.params.id)
    res.json(await transaction(pool, (db) => moderate(db, id, status)))
  })

  app.delete('/api/admin/users/:id', async (req, res) => {
    const id = accountId(req.params.id)
    res.json(await transaction(pool, (db) => moderate(db, id, 'delete')))
  })
}
