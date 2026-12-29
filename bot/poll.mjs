import { writeFileSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { inbox } from './index.mjs'
import { reply } from './commands.mjs'
import { listenForAvatars } from './avatar.mjs'

const health = '/var/lib/fourbot/last-ok'

export async function poll({ call, appURL, store, signal, onSuccess, sleep, log }) {
  const url = new URL(appURL)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw Error('Некорректный MINI_APP_URL')
  let offset = 0
  let backoff = 1000
  while (!signal.aborted) {
    try {
      const batch = await call('getUpdates', {
        offset,
        timeout: 25,
        limit: 20,
        allowed_updates: ['message'],
      })
      if (!Array.isArray(batch)) throw Error('Некорректный ответ')
      for (const update of batch) {
        if (signal.aborted) return
        const id = update.update_id
        if (!Number.isSafeInteger(id) || id < offset) continue
        const result = reply(update.message, url)
        if (result && !store.seen(id)) {
          const { method, ...payload } = result
          try {
            await call(method, payload)
          } catch (error) {
            if (![400, 403].includes(error.code)) throw error
            // Telegram has permanently rejected this message. Do not block the queue.
            log('Команда отклонена Telegram, код ' + error.code)
          }
          store.claim(id)
        }
        // The next getUpdates call confirms only updates already handled.
        offset = id + 1
      }
      onSuccess()
      backoff = 1000
    } catch (error) {
      if (signal.aborted) return
      const retry = Number.isSafeInteger(error.retryAfter) ? error.retryAfter * 1000 : 0
      const ms = Math.max(retry, backoff)
      log('Повтор обращения к Telegram через ' + Math.ceil(ms / 1000) + ' с')
      await sleep(ms)
      backoff = Math.min(backoff * 2, 30000)
    }
  }
}

async function main() {
  const token = process.env.TG_BOT_TOKEN || ''
  if (!/^\d+:[\w-]+$/.test(token)) throw Error()
  if (process.env.NODE_USE_ENV_PROXY !== '1' || !/^https?:\/\//.test(process.env.HTTPS_PROXY || ''))
    throw Error()
  const shutdown = new AbortController()
  const { signal } = shutdown
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => shutdown.abort())
  const store = inbox('/var/lib/fourbot/events.sqlite')
  rmSync(health, { force: true })
  async function call(method, payload) {
    const res = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([signal, AbortSignal.timeout(method === 'getUpdates' ? 45000 : 15000)]),
    })
    const data = await res.json()
    if (res.ok && data.ok) return data.result
    throw Object.assign(new Error(), { code: data.error_code, retryAfter: data.parameters?.retry_after })
  }
  const socket = process.env.TG_AVATAR_SOCKET
  let avatars
  try {
    if (socket) avatars = await listenForAvatars(socket, token)
    await poll({
      call,
      signal,
      store,
      appURL: process.env.MINI_APP_URL,
      onSuccess() {
        store.check()
        writeFileSync(health, String(Date.now()), { mode: 0o600 })
      },
      sleep: (ms) => delay(ms, null, { signal }).catch(() => {}),
      log: (message) => console.warn(message),
    })
  } finally {
    avatars?.close()
    avatars?.closeAllConnections()
    store.close()
    rmSync(health, { force: true })
  }
}

if (import.meta.main) {
  main().catch(() => {
    // Fetch errors can contain both the token and proxy credentials.
    console.error('Не удалось запустить бота. Проверьте настройки Telegram, прокси и том данных.')
    process.exitCode = 1
  })
}
