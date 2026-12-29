import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { reply } from './commands.mjs'
import { webhook } from './index.mjs'

const appURL = 'https://example.org/?tg=1'
const user = { chat: { id: 16, type: 'private' }, from: { id: 16, is_bot: false } }
const group = { ...user, chat: { id: -72, type: 'supergroup' } }
const button = (body) => body.reply_markup.inline_keyboard[0][0]

test('личные сообщения, команды и приглашения', () => {
  for (const [command, expected] of [
    ['/start', /фишки/],
    ['/play', /соперника/],
    ['/rules', /диагонали/],
    ['/help', /\/play/],
    ['/privacy', /https:\/\/example.org\/privacy\.html/],
    ['/developer', /@rockxi/],
  ]) {
    const body = reply({ ...user, text: command }, appURL)
    assert.equal(body.method, 'sendMessage')
    assert.equal(body.chat_id, 16)
    assert.match(body.text, expected)
    assert.equal(button(body).web_app.url, appURL)
  }
  for (const text of ['/start aB12CD', '/play@VRYAD4_BOT AB12CD']) {
    assert.equal(button(reply({ ...user, text }, appURL)).web_app.url, appURL + '&room=AB12CD')
  }
  assert.equal(button(reply({ ...user, text: '/start AABBCC&x=1' }, appURL)).web_app.url, appURL)
})

test('приглашение в турнир открывает сетку внутри Mini App', () => {
  const text = '/start cup_aB12cD'
  const direct = button(reply({ ...user, text }, appURL))
  assert.equal(direct.web_app.url, appURL + '&tournament=AB12CD')
  assert.equal(direct.text, 'Открыть турнир')
  assert.equal(button(reply({ ...group, text }, appURL)).url, 'https://t.me/vryad4_bot?start=cup_AB12CD')
  assert.equal(button(reply({ ...user, text: text + '&a=1' }, appURL)).web_app.url, appURL)
})

test('отвечает только пользователям и адресованным боту командам', () => {
  const body = reply(
    { ...group, text: '/start@vryad4_bot abc123', is_topic_message: true, message_thread_id: 14 },
    appURL,
  )
  assert.equal(body.message_thread_id, 14)
  assert.equal(body.chat_id, -72)
  assert.equal(button(body).url, 'https://t.me/vryad4_bot?start=ABC123')
  assert.equal(button(body).web_app, undefined)
  for (const change of [
    { text: 'привет' },
    { text: '/play@not_my_bot' },
    { text: '/admin' },
    { from: { id: 15, is_bot: true } },
    { sender_chat: group.chat },
    { from: undefined },
    { via_bot: {} },
    { forward_origin: {} },
    { chat: { id: 26, type: 'channel' } },
  ])
    assert.equal(reply({ ...group, text: '/play', ...change }, appURL), undefined)
})

function state(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fourbot-'))
  t.after(() => rmSync(dir, { recursive: true }))
  return join(dir, 'seen.sqlite')
}
async function start(filename = ':memory:') {
  const secret = randomBytes(16).toString('hex')
  const server = webhook({ secret, appURL, filename })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  return {
    get: (path) => fetch(base + path),
    post: (body, token = secret, type = 'application/json') =>
      fetch(base + '/api/telegram/webhook', {
        method: 'POST',
        body,
        duplex: 'half',
        headers: { 'content-type': type, 'x-telegram-bot-api-secret-token': token },
      }),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
const event = (id) => JSON.stringify({ update_id: id, message: { ...user, text: '/start' } })

test('проверяет адрес, метод, секрет, формат и лимит тела', async () => {
  assert.throws(() => webhook({ secret: '', appURL, filename: ':memory:' }))
  assert.throws(() => webhook({ secret: 'secret', appURL: 'http://example.org/', filename: ':memory:' }))
  const api = await start()
  try {
    assert.deepEqual(await (await api.get('/health')).json(), { ok: true })
    assert.equal((await api.get('/api/telegram/webhook')).status, 405)
    assert.equal((await api.get('/')).status, 404)
    for (const secret of ['', 'unknown', 'X'.repeat(32)])
      assert.equal((await api.post(event(80), secret)).status, 403)
    assert.equal((await api.post('{}', undefined, 'text/plain')).status, 415)
    for (const invalid of ['{', '{}', 'null', '{"update_id":0.5}'])
      assert.equal((await api.post(invalid)).status, 400)
    const long = ' '.repeat(512 * 1024)
    assert.equal((await api.post(long + '{}')).status, 413)
    async function* fragmented() {
      yield long
      yield '{}'
    }
    assert.equal((await api.post(fragmented())).status, 413)
    assert.deepEqual(await (await api.post('{"update_id":17}')).json(), {})
    assert.equal((await (await api.post(event(80))).json()).method, 'sendMessage')
  } finally {
    await api.close()
  }
})

test('не дублирует ответы при параллельной доставке, смене порядка и перезапуске', async (t) => {
  const filename = state(t)
  for (let run = 0; run < 2; run++) {
    const api = await start(filename)
    try {
      const results = await Promise.all(
        [44, 44, 8, 42, 8, 44].map(async (id) => (await api.post(event(id))).json()),
      )
      assert.equal(results.filter((r) => r.method === 'sendMessage').length, run === 0 ? 3 : 0)
    } finally {
      await api.close()
    }
  }
})

test('очищает просроченные записи и ограничивает историю', async (t) => {
  const filename = state(t)
  await (await start(filename)).close()
  const db = new DatabaseSync(filename)
  try {
    db.exec('INSERT INTO seen VALUES(99999,1)')
    db.prepare(
      'WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<20000) INSERT INTO seen SELECT i, ? FROM ids',
    ).run(Date.now())
    const api = await start(filename)
    try {
      assert.deepEqual(await (await api.post(event(20000))).json(), {})
      assert.equal((await (await api.post(event(99999))).json()).method, 'sendMessage')
      assert.ok(db.prepare('SELECT count(*) n FROM seen').get().n < 20000)
    } finally {
      await api.close()
    }
  } finally {
    db.close()
  }
})
