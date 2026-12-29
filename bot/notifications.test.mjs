import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { reply } from './commands.mjs'
import { inbox } from './index.mjs'
import { handleNotificationCallback, listenForNotifications } from './notifications.mjs'
import { poll } from './poll.mjs'

const appURL = 'https://example.org/?tg=1'
const id = 1000000000013
const chat = { id, type: 'private' }
const from = { id, is_bot: false }
const command = (text) => ({ chat, from, text })
const callback = (data) => ({
  id: 'query1',
  from,
  data,
  message: { chat, message_id: 42, from: { id: 1, is_bot: true } },
})
const event = (extra = {}) => ({
  id: randomUUID(),
  telegramId: String(id),
  kind: 'mention',
  text: 'Игрок упомянул вас в чате',
  button: 'Открыть чат',
  query: { chat: 'global' },
  ...extra,
})
const apiError = (code, retryAfter) => Object.assign(Error('private'), { code, retryAfter })

function files(t) {
  const dir = mkdtempSync('/tmp/four-notify-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { filename: dir + '/events.sqlite', socketPath: dir + '/notify.sock' }
}

function send(
  socketPath,
  payload,
  { method = 'POST', path = '/notify', type = 'application/json' } = {},
) {
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath, method, path, agent: false, headers: { 'Content-Type': type } },
      (res) => {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode, retry: res.headers['retry-after'] }))
      },
    )
    req.on('error', reject)
    req.end(typeof payload === 'string' ? payload : JSON.stringify(payload))
  })
}

async function start({ filename, socketPath }, call) {
  const store = inbox(filename, { notifications: true })
  const server = await listenForNotifications(socketPath, { call, appURL, store: store.notifications })
  return {
    prefs: store.notifications,
    send: (body, options) => send(socketPath, body, options),
    async close() {
      const closed = once(server, 'close')
      server.close()
      await closed
      store.close()
    },
  }
}

test('меню уведомлений доступно только владельцу личного чата в режиме polling', (t) => {
  const store = inbox(':memory:', { notifications: true })
  t.after(() => store.close())
  const prefs = store.notifications
  for (const text of ['/start', '/privacy', '/help']) {
    assert.match(reply(command(text), appURL, prefs).text, /\/notifications/)
    assert.doesNotMatch(reply(command(text), appURL).text, /\/notifications/)
  }
  const menu = reply(command('/notifications@vryad4_bot'), appURL, prefs)
  assert.deepEqual(reply(command('/start notifications'), appURL, prefs), menu)
  assert.equal(menu.chat_id, id)
  assert.match(menu.text, /включены/)
  const buttons = menu.reply_markup.inline_keyboard.flat()
  assert.deepEqual(
    buttons.map((b) => b.callback_data),
    [
      'notify:mention:0',
      'notify:friend:0',
      'notify:challenge:0',
      'notify:result:0',
      'notify:all:1',
      'notify:all:0',
    ],
  )
  const msg = command('/notifications')
  assert.equal(reply({ ...msg, chat: { type: 'group', id: -12 } }, appURL, prefs), undefined)
  for (const change of [
    { from: { id: 12 } },
    { from: undefined },
    { forward_origin: {} },
    { via_bot: {} },
    { from: { id, is_bot: true } },
  ]) {
    const body = reply({ ...msg, ...change }, appURL, prefs)
    assert.ok(!body?.reply_markup.inline_keyboard.flat().some((b) => b.callback_data))
  }
  assert.doesNotMatch(reply(msg, appURL).text, /\/notifications/)
})

test('callback проверяет автора и чат, изменения категорий переживают перезапуск SQLite', async (t) => {
  const { filename } = files(t)
  const store = inbox(filename, { notifications: true })
  const calls = []
  const action = async (query) =>
    handleNotificationCallback(query, store.notifications, async (method, body) =>
      calls.push({ method, body }),
    )
  const all = callback('notify:all:0')
  const message = all.message
  for (const change of [
    { from: { id: 42 } },
    { from: { id, is_bot: true } },
    { message: { ...message, chat: { id, type: 'supergroup' } } },
    { message: { ...message, forward_origin: {} } },
    { message: undefined },
    { message: { ...message, from } },
    { data: 'notify:all:0:123' },
    { data: 'notify:random:0' },
  ])
    await action({ ...all, ...change })
  assert.ok(calls.every((c) => c.method === 'answerCallbackQuery'))
  assert.deepEqual(Object.values(store.notifications.settings(id)), [1, 1, 1, 1])
  await action(all)
  assert.deepEqual(Object.values(store.notifications.settings(id)), [0, 0, 0, 0])
  assert.equal(calls.at(-1).method, 'editMessageText')
  assert.equal(calls.at(-1).body.chat_id, id)
  assert.equal(calls.at(-1).body.message_id, 42)
  for (const kind of ['friend', 'mention', 'challenge', 'result']) {
    await action(callback('notify:' + kind + ':1'))
    assert.equal(store.notifications.settings(id)[kind], 1)
  }
  await action(callback('notify:result:0'))
  store.close()
  const second = inbox(filename, { notifications: true })
  t.after(() => second.close())
  assert.deepEqual(Object.values(second.notifications.settings(id)), [1, 1, 1, 0])
  assert.equal(second.notifications.settings(id + 1).result, 1)
  await handleNotificationCallback(callback('notify:all:1'), second.notifications, async () => {})
  assert.deepEqual(Object.values(second.notifications.settings(id)), [1, 1, 1, 1])
})

test('polling повторяет сбой редактирования без обратного переключения и подтверждает обновление один раз', async (t) => {
  const store = inbox(':memory:', { notifications: true })
  t.after(() => store.close())
  const stop = new AbortController()
  const updates = [
    { update_id: 1, message: command('/notifications') },
    { update_id: 2, callback_query: callback('notify:mention:0') },
    { update_id: 3, message: command('/notifications') },
  ]
  const sent = [],
    polls = []
  let edits = 0,
    answered = 0
  await poll({
    store,
    appURL,
    signal: stop.signal,
    log: () => {},
    onSuccess: () => {},
    sleep: async () => {},
    async call(method, body) {
      if (method === 'getUpdates') {
        polls.push(body)
        if (body.offset === 4 || polls.length > 5) stop.abort()
        return updates.filter((u) => u.update_id >= body.offset)
      }
      if (method === 'answerCallbackQuery' && ++answered === 2) throw apiError(400)
      if (method === 'editMessageText' && ++edits === 1) throw apiError(500)
      if (method === 'sendMessage') sent.push(body)
    },
  })
  assert.deepEqual(polls[0].allowed_updates, ['message', 'callback_query'])
  assert.deepEqual(
    polls.map((p) => p.offset),
    [0, 2, 4],
  )
  assert.equal(edits, 2)
  assert.equal(sent.length, 2)
  assert.match(sent[1].text, /3 из 4/)
  assert.equal(store.notifications.settings(id).mention, 0)
  assert.ok(store.seen(2))
})

test('закрытый сокет принимает только короткие типизированные сообщения и внутренние ссылки', async (t) => {
  const paths = files(t)
  const calls = []
  const api = await start(paths, async (method, body) => calls.push({ method, body }))
  t.after(() => api.close())
  assert.equal(statSync(paths.socketPath).mode & 0o777, 0o600)
  assert.equal((await api.send('', { method: 'GET' })).status, 405)
  assert.equal((await api.send('', { path: '/other' })).status, 404)
  assert.equal((await api.send(event(), { type: 'text/plain' })).status, 415)
  assert.equal((await api.send('x'.repeat(10000))).status, 413)
  const player = randomUUID()
  for (const bad of [
    '{',
    null,
    [],
    {},
    event({ id: 'bogus' }),
    event({ kind: 'admin' }),
    event({ text: ' ' }),
    event({ text: 'я'.repeat(601) }),
    event({ button: 'x'.repeat(49) }),
    event({ parse_mode: 'HTML' }),
    ...['0', '-1001', '01', '9999999999999999', 17].map((telegramId) => event({ telegramId })),
    ...[
      null,
      [],
      { room: 'x&x=1' },
      { friends: 'other' },
      { chat: 'global', extra: 'x' },
      { room: ['ABC123'] },
      { player: 'abc' },
      { player, game: 'ABC123.0' },
      { game: 'ABC123.1' },
      { url: 'https://evil.example/' },
    ].map((query) => event({ query })),
  ])
    assert.equal((await api.send(bad)).status, 400)
  assert.equal(calls.length, 0)
  for (const [kind, query] of [
    ['mention', { chat: 'global' }],
    ['friend', { friends: 'requests' }],
    ['challenge', { room: 'ABC123' }],
    ['challenge', {}],
    ['result', { player }],
    ['result', { player, game: 'ABC123.1' }],
    ['result', { tournament: 'AB12CD' }],
  ]) {
    const data = event({ kind, query, telegramId: String(id + calls.length), text: '<a>Имя игрока</a>' })
    assert.equal((await api.send(data)).status, 200)
    const { method, body } = calls.at(-1)
    assert.equal(method, 'sendMessage')
    assert.equal(body.chat_id, Number(data.telegramId))
    assert.equal(body.text, data.text)
    assert.equal(body.parse_mode, undefined)
    assert.deepEqual(body.link_preview_options, { is_disabled: true })
    const button = body.reply_markup.inline_keyboard[0][0]
    const url = new URL(button.web_app.url)
    assert.equal(url.origin, new URL(appURL).origin)
    assert.deepEqual(Object.fromEntries(url.searchParams), { tg: '1', ...query })
  }
})

test('дубликаты, отключённые события и постоянные ошибки не повторяются после перезапуска', async (t) => {
  const paths = files(t)
  const events = [
    event(),
    event({ telegramId: '10' }),
    event({ telegramId: '11' }),
    event({ telegramId: '12' }),
  ]
  const calls = []
  const call = async (_, body) => {
    calls.push(body.chat_id)
    if (body.chat_id === 10) throw apiError(403)
    if (body.chat_id === 11) throw apiError(400)
  }
  let api = await start(paths, call)
  api.prefs.set(12, 'mention', 0)
  for (const data of events) assert.equal((await api.send(data)).status, 200)
  api.prefs.set(12, 'mention', 1)
  await api.close()
  assert.deepEqual(calls, [id, 10, 11])
  api = await start(paths, call)
  t.after(() => api.close())
  for (const data of events) assert.equal((await api.send(data)).status, 200)
  assert.deepEqual(calls, [id, 10, 11])
  const db = new DatabaseSync(paths.filename)
  db.prepare('UPDATE notification_receipts SET received=1 WHERE id=?').run(events[0].id)
  db.close()
  api.prefs.cleanup()
  assert.equal((await api.send(events[0])).status, 200)
  assert.deepEqual(calls, [id, 10, 11, id])
})

test('параллельные дубли используют одну доставку, пауза одного чата не задерживает остальные', async (t) => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const calls = []
  const api = await start(files(t), async (_, body) => {
    calls.push(body.chat_id)
    if (body.chat_id === id) {
      started.resolve()
      await gate.promise
    }
  })
  t.after(() => api.close())
  const data = event()
  const sends = Promise.all([api.send(data), api.send(data)])
  await started.promise
  try {
    assert.deepEqual(await api.send(event()), { status: 503, retry: '1' })
    assert.equal((await api.send(event({ telegramId: '22' }))).status, 200)
  } finally {
    gate.resolve()
  }
  assert.deepEqual(
    (await sends).map((r) => r.status),
    [200, 200],
  )
  assert.deepEqual(calls, [id, 22])
})

test('временные сбои возвращают Retry-After, перед повтором настройки проверяются заново', async (t) => {
  const paths = files(t)
  const data = event()
  const failed = event({ telegramId: '123' })
  const calls = []
  let api = await start(paths, async (_, body) => {
    if (body.chat_id === id) throw apiError(429, 7)
    throw Error('private')
  })
  assert.deepEqual(await api.send(data), { status: 503, retry: '7' })
  assert.deepEqual(await api.send(failed), { status: 503, retry: undefined })
  await api.close()
  api = await start(paths, async (_, body) => calls.push(body.chat_id))
  t.after(() => api.close())
  api.prefs.set(id, 'all', 0)
  assert.equal((await api.send(data)).status, 200)
  assert.equal((await api.send(failed)).status, 200)
  assert.deepEqual(calls, [123])
})
