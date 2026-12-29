import test from 'node:test'
import assert from 'node:assert/strict'
import { poll } from './poll.mjs'

const appURL = 'https://example.org/?tg=1'
const event = (id) => ({
  update_id: id,
  message: { text: '/start A22B4C', chat: { type: 'private', id: id + 100 } },
})
const failure = (code, retryAfter) => Object.assign(Error('Ошибка запроса'), { code, retryAfter })

// Repeat unacknowledged events as Telegram would. Stop on the final acknowledgement.
async function run(ids, { seen = [], getErrors = [], sendErrors = [] } = {}) {
  const controller = new AbortController()
  const known = new Set(seen)
  const polls = [],
    sends = [],
    delays = [],
    claims = []
  const end = Math.max(...ids) + 1
  function guard() {
    if (polls.length + sends.length + delays.length >= 30) controller.abort()
  }
  await poll({
    appURL,
    signal: controller.signal,
    onSuccess() {},
    log() {},
    store: {
      seen: (id) => known.has(id),
      claim(id) {
        claims.push({ id, attempts: sends.length })
        known.add(id)
        return true
      },
    },
    async sleep(ms) {
      delays.push(ms)
      guard()
    },
    async call(method, body) {
      guard()
      if (method === 'getUpdates') {
        polls.push({ ...body })
        if (getErrors.length) throw getErrors.shift()
        if (body.offset === end) controller.abort()
        return ids.filter((id) => id >= body.offset).map(event)
      }
      sends.push({ method, body })
      if (sendErrors.length) throw sendErrors.shift()
      return { message_id: sends.length }
    },
  })
  assert.equal(polls.at(-1)?.offset, end)
  assert.ok(polls.length + sends.length + delays.length < 30)
  return { polls, sends, delays, claims }
}

test('подтверждает обработанные обновления и пропускает уже отправленные ответы', async () => {
  const { polls, sends, claims } = await run([18, 19, 22], { seen: [18, 22] })
  assert.deepEqual(
    polls.map((p) => p.offset),
    [0, 23],
  )
  assert.ok(polls[0].timeout > 0)
  assert.deepEqual(polls[0].allowed_updates, ['message'])
  assert.deepEqual(claims, [{ id: 19, attempts: 1 }])
  assert.equal(sends.length, 1)
  const [{ method, body }] = sends
  assert.equal(method, 'sendMessage')
  assert.ok(!('method' in body))
  assert.equal(body.chat_id, 119)
  assert.equal(body.reply_markup.inline_keyboard[0][0].web_app.url, appURL + '&room=A22B4C')
})

test('повторяет опрос и отправку после сетевой ошибки и соблюдает retry_after', async () => {
  const { polls, sends, delays, claims } = await run([30], {
    getErrors: [Error('Нет сети')],
    sendErrors: [failure(429, 7), Error('Нет сети')],
  })
  assert.deepEqual(
    polls.slice(0, 2).map((p) => p.offset),
    [0, 0],
  )
  assert.ok(delays.length >= 3 && delays.some((ms) => ms >= 7000))
  assert.deepEqual(
    sends.map((s) => s.body.chat_id),
    [130, 130, 130],
  )
  assert.deepEqual(claims, [{ id: 30, attempts: 3 }])
})

test('ошибка 403 не блокирует следующий чат и не требует повторной отправки', async () => {
  const { sends, claims } = await run([50, 51], { sendErrors: [failure(403)] })
  assert.deepEqual(
    sends.map((s) => s.body.chat_id),
    [150, 151],
  )
  assert.deepEqual(claims, [
    { id: 50, attempts: 1 },
    { id: 51, attempts: 2 },
  ])
})
