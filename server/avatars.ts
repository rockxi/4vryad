import { createHash, randomUUID } from 'node:crypto'
import express, { type Express, type RequestHandler } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Pool } from 'pg'
import sharp from 'sharp'
import type { User } from '../shared/api.ts'
import { HttpError, transaction } from './db.ts'
import { checkSession, userId } from './lobby.ts'

export interface AvatarStorage {
  put(key: string, data: Buffer): Promise<void>
  get(key: string): Promise<Buffer>
  remove(key: string): Promise<void>
}
export interface Avatars {
  storage: AvatarStorage
  telegram?: (telegramId: string) => Promise<Buffer | null>
}
type Source = NonNullable<User['avatarSource']>
type Current = {
  id: string
  telegram_id: string | null
  avatar: string | null
  avatar_source: Source
  avatar_revision: string
  avatar_hash: string | null
}

const prefix = '/api/avatars/'
const endpoint = '/api/profile/avatar'
const fields = 'id, telegram_id, avatar, avatar_source, avatar_revision, avatar_hash'
const types: Record<string, string> = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }
const unavailable = () => new HttpError(503, 'Хранилище фото временно недоступно. Повторите позже')
const noTelegram = () => new HttpError(503, 'Не удалось получить фото из Telegram. Повторите позже')
const changed = () => new HttpError(409, 'Профиль изменился. Откройте его заново')
const limit = 5 * 1024 * 1024

// Reject anything other than a single still raster frame before decoding.
// Re-encoding strips EXIF (including GPS), comments and trailing file content.
async function normalize(data: Buffer, type?: string) {
  if (!data?.length) throw new HttpError(400, 'Выберите фотографию')
  if (data.length > limit) throw new HttpError(413, 'Фото должно быть не больше 5 МБ')
  const bad = () => new HttpError(400, 'Не удалось прочитать фото. Выберите другое изображение')
  try {
    const signature = data.subarray(0, 12)
    const format =
      signature[0] === 255 && signature[1] === 216 && signature[2] === 255
        ? 'jpeg'
        : signature.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
          ? 'png'
          : signature.toString('latin1', 0, 4) === 'RIFF' && signature.toString('latin1', 8) === 'WEBP'
            ? 'webp'
            : null
    if (!format || (type && types[type] !== format)) throw bad()
    const input = sharp(data, { limitInputPixels: 24_000_000, failOn: 'warning' })
    const meta = await input.metadata()
    if (meta.format !== format || (meta.pages ?? 1) !== 1) throw bad()
    return await input.rotate().resize(384, 384, { fit: 'cover' }).webp({ quality: 86 }).toBuffer()
  } catch {
    throw bad()
  }
}

// Each key is unique and never reused. Staged uploads are protected for an
// hour, so a crash between object PUT and SQL commit cannot leak a file.
export async function purgeAvatars(pool: Pool, storage: AvatarStorage) {
  const { rows } = await pool.query<{ path: string }>(`
    SELECT path FROM avatar_cleanup WHERE due <= now()
    AND NOT EXISTS (SELECT 1 FROM users WHERE avatar=path)
    ORDER BY due LIMIT 50`)
  for (const { path } of rows) {
    await storage.remove(path.slice(prefix.length))
    await pool.query('DELETE FROM avatar_cleanup WHERE path=$1', [path])
  }
}

async function save(
  pool: Pool,
  storage: AvatarStorage,
  before: Current,
  source: Source,
  data: Buffer | null,
  session?: string,
) {
  const hash = data && createHash('sha256').update(data).digest('hex')
  // Never reuse a key for an explicit upload. A background refresh may have
  // retired the previous object while the user was saving the same photo.
  const upload = !!data && (source === 'custom' || before.avatar_hash !== hash)
  const path = !data ? null : upload ? prefix + randomUUID() + '.webp' : before.avatar
  if (upload && path) {
    await pool.query("INSERT INTO avatar_cleanup(path,due) VALUES ($1, now()+interval '1 hour')", [path])
    try {
      await storage.put(path.slice(prefix.length), data)
    } catch {
      throw unavailable()
    }
  }
  try {
    // Never hold player locks during image processing or network requests.
    // A pending Telegram download must lose to an explicit change/removal.
    return await transaction(pool, async (db) => {
      const {
        rows: [live],
      } = await db.query<Current>(
        `SELECT ${fields} FROM users WHERE id=$1 AND status='active' FOR NO KEY UPDATE`,
        [before.id],
      )
      if (!live || live.telegram_id !== before.telegram_id) throw changed()
      if (session) await checkSession(db, live.id, session)
      const overridesSync =
        session &&
        (source === 'custom' || source === 'none') &&
        (live.avatar_source === 'telegram' || live.avatar_source === 'auto')
      if (live.avatar_revision !== before.avatar_revision && !overridesSync) throw changed()
      if (upload) {
        const staged = await db.query('DELETE FROM avatar_cleanup WHERE path=$1 AND due>now()', [path])
        if (!staged.rowCount) throw changed()
      }
      await db.query(
        `UPDATE users SET avatar=$2, avatar_source=$3, avatar_hash=$4,
          avatar_revision=avatar_revision+1,
          avatar_retry_at=CASE WHEN $3='telegram' THEN now()+interval '6 hours'
                               WHEN $3='auto' THEN now()+interval '30 minutes' END
          WHERE id=$1`,
        [live.id, path, source, hash],
      )
      return { avatar: path, avatarSource: source }
    })
  } finally {
    // Old paths stop resolving at commit. Failed deletions are retried on the maintenance timer.
    if (before.avatar && before.avatar !== path) void purgeAvatars(pool, storage).catch(() => {})
  }
}

const due = `status='active' AND telegram_id IS NOT NULL AND avatar_source IN ('auto','telegram')
  AND (avatar_retry_at IS NULL OR avatar_retry_at <= now())`

async function importPhoto(pool: Pool, options: Avatars, before: Current, session?: string) {
  if (!before.telegram_id) throw new HttpError(400, 'Сначала свяжите профиль с Telegram')
  if (!options.telegram) throw noTelegram()
  let photo
  try {
    const bytes = await options.telegram(before.telegram_id)
    photo = bytes === null ? null : await normalize(bytes)
  } catch {
    throw noTelegram()
  }
  if (!photo) {
    // Telegram explicitly reports no photo. A missing photo must never clear a custom one.
    if (['auto', 'telegram'].includes(before.avatar_source)) {
      await save(pool, options.storage, before, 'auto', null, session)
    }
    if (session) throw new HttpError(404, 'В Telegram нет доступного фото профиля')
    return
  }
  return save(pool, options.storage, before, 'telegram', photo, session)
}

async function sync(pool: Pool, options: Avatars, id: string) {
  // Claim once across tabs and restarts. A temporary failure leaves the last good photo in place.
  const {
    rows: [before],
  } = await pool.query<Current>(
    `
    UPDATE users SET avatar_retry_at=now()+interval '3 minutes'
    WHERE id=$1 AND ${due} RETURNING ${fields}`,
    [id],
  )
  if (before) await importPhoto(pool, options, before)
}

export async function maintainAvatars(pool: Pool, options: Avatars) {
  if (options.telegram) {
    const { rows } = await pool.query<{ id: string }>(`SELECT id FROM users WHERE ${due}
      AND (avatar_source='telegram' OR EXISTS (SELECT FROM sessions s WHERE s.user_id=users.id AND s.expires_at>now()))
      ORDER BY avatar_retry_at NULLS FIRST LIMIT 25`)
    for (const { id } of rows) await sync(pool, options, id).catch(() => {})
  }
  await purgeAvatars(pool, options.storage)
}

export function avatarSync(pool: Pool, options?: Avatars) {
  return (user?: User) => {
    if (
      !options?.telegram ||
      !user?.telegram ||
      user.avatarSource === 'custom' ||
      user.avatarSource === 'none'
    )
      return
    void sync(pool, options, user.id).catch(() => {})
  }
}

export function registerAvatars(app: Express, pool: Pool, options?: Avatars) {
  const owner: RequestHandler = (_, res, next) => {
    userId(res)
    next()
  }
  const changes = rateLimit({
    windowMs: 60_000,
    limit: 12,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (_, res) => userId(res),
    message: { error: 'Слишком много изменений фото. Повторите через минуту' },
  })
  const storage = () => {
    if (!options) throw unavailable()
    return options.storage
  }
  async function current(id: string) {
    const {
      rows: [live],
    } = await pool.query<Current>(`SELECT ${fields} FROM users WHERE id=$1 AND status='active'`, [id])
    if (!live) throw changed()
    return live
  }
  app.get(endpoint, owner, (_, res) => {
    const { avatar, avatarSource } = res.locals.user
    res.json({ avatar, avatarSource })
  })
  app.put(
    endpoint,
    owner,
    changes,
    express.raw({ type: Object.keys(types), limit, inflate: false }),
    async (req, res) => {
      const type = req.get('Content-Type')?.split(';')[0].trim().toLowerCase()
      if (!type || !Object.hasOwn(types, type)) throw new HttpError(415, 'Выберите JPEG, PNG или WebP')
      const before = await current(userId(res))
      const bytes = await normalize(req.body, type)
      res.json(await save(pool, storage(), before, 'custom', bytes, res.locals.sessionKey))
    },
  )
  app.delete(endpoint, owner, changes, async (_, res) => {
    res.json(
      await save(pool, storage(), await current(userId(res)), 'none', null, res.locals.sessionKey),
    )
  })
  app.post(endpoint + '/telegram', owner, changes, async (req, res) => {
    if (Object.keys(req.body).length) throw new HttpError(400, 'Укажите только свою учётную запись')
    if (!options) throw unavailable()
    res.json(await importPhoto(pool, options, await current(userId(res)), res.locals.sessionKey))
  })
  app.get('/api/avatars/:file', async (req, res) => {
    const key = req.params.file
    const missing = () => new HttpError(404, 'Фото недоступно')
    if (!/^[0-9a-f-]{36}\.webp$/.test(key)) throw missing()
    const exists = await pool.query("SELECT 1 FROM users WHERE avatar=$1 AND status='active'", [
      prefix + key,
    ])
    if (!exists.rowCount) throw missing()
    res.setHeader('Cache-Control', 'private, no-cache')
    res.setHeader('ETag', '"' + key + '"')
    if (req.fresh) {
      res.status(304).end()
      return
    }
    try {
      const bytes = await storage().get(key)
      res.type('image/webp').send(bytes)
    } catch {
      throw unavailable()
    }
  })
}
