import type { Express } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Pool } from 'pg'
import { HttpError, transaction } from './db.ts'
import { checkSession, lockPlayers, userId } from './lobby.ts'
import { enqueue } from './notifications.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const levels = ['Лёгкий', 'Средний', 'Сложный']

export function registerPractice(app: Express, pool: Pool) {
  const limit = rateLimit({
    windowMs: 60_000,
    limit: 8,
    skip: (_, res) => !res.locals.user,
    keyGenerator: (_, res) => userId(res),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Слишком много уведомлений. Подождите минуту' },
  })
  app.post('/api/players/:id/practice', limit, async (req, res) => {
    const owner = userId(res)
    if (req.params.id !== owner || !res.locals.user.telegram)
      throw new HttpError(403, 'Нужен свой аккаунт с подключённым Telegram')
    const { id, result, level } = req.body
    if (
      Object.keys(req.body).length !== 3 ||
      typeof id !== 'string' ||
      !uuid.test(id) ||
      !['win', 'loss', 'draw'].includes(result) ||
      ![1, 2, 3].includes(level)
    )
      throw new HttpError(400, 'Проверьте данные партии с ботом')

    // Local results are self-reported. They can only trigger a fixed message
    // for the current account, never an entry in game history or a rating change.
    const outcome = result === 'win' ? 'Победа' : result === 'loss' ? 'Поражение' : 'Ничья'
    await transaction(pool, async (db) => {
      await lockPlayers(db, [owner])
      await checkSession(db, owner, res.locals.sessionKey)
      await enqueue(db, owner, owner, {
        kind: 'result',
        practice: id,
        text: outcome + ' · Партия с ботом\nУровень «' + levels[level - 1] + '» · Без рейтинга',
        button: 'Открыть игру',
        query: {},
      })
    })
    res.json({ ok: true })
  })
}
