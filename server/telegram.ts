import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpError } from './db.ts'

function displayName(firstName: unknown, username: unknown) {
  for (const value of [firstName, username]) {
    if (typeof value !== 'string') continue
    const clean = value.replace(/[\p{C}\s]+/gu, ' ').trim()
    let name = ''
    for (const char of clean) {
      if (name.length + char.length > 24) break
      name += char
    }
    if (name.trimEnd().length >= 2) return name.trimEnd()
  }
  return 'Игрок'
}

// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export function telegramIdentity(initData: unknown, token?: string, maxAge = 3600) {
  if (!token) throw new HttpError(503, 'Вход через Telegram не настроен')
  if (typeof initData !== 'string' || !initData) {
    throw new HttpError(400, 'Откройте игру из Telegram')
  }
  const denied = new HttpError(401, 'Не удалось подтвердить вход. Откройте игру заново в Telegram')
  const params = new URLSearchParams(initData)
  const seen = new Set<string>()
  for (const [key, value] of params) {
    if (!/^[a-zA-Z0-9_]+$/.test(key) || seen.has(key) || /[\r\n]/.test(value)) throw denied
    seen.add(key)
  }
  const hash = params.get('hash')
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) throw denied
  // Bot-token verification covers every other decoded field, including
  // "signature" when present. Never parse and reserialize the user JSON here.
  params.delete('hash')
  params.sort()
  const message = Array.from(params, ([key, value]) => key + '=' + value).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const expected = createHmac('sha256', secret).update(message).digest()
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) throw denied

  const issued = params.get('auth_date')
  if (!issued || !/^\d+$/.test(issued)) throw denied
  const age = Math.floor(Date.now() / 1000) - Number(issued)
  if (age < -60 || age > maxAge) throw denied

  let user
  try {
    user = JSON.parse(params.get('user') ?? '')
  } catch {
    throw denied
  }
  if (!Number.isSafeInteger(user?.id) || user.id <= 0 || user.is_bot) throw denied
  return {
    id: user.id as number,
    name: displayName(user.first_name, user.username),
    start: params.get('start_param'),
  }
}
