import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Pool } from 'pg'
import { migrate } from '../server/db.ts'
import type { Api, Room, Tournament } from '../shared/api.ts'

const enabled =
  process.getuid?.() !== 0 &&
  ['initdb', 'pg_ctl'].every((bin) => spawnSync(bin, ['--version']).status === 0)
const skip = enabled ? false : 'Needs a non-root user with initdb and pg_ctl on PATH'

type Notice = {
  kind: 'mention' | 'friend' | 'challenge' | 'result'
  user_id: string
  telegram_id: string
  payload: { text: string; button: string; query: Record<string, string> }
}

test('Telegram outbox on private PostgreSQL with a simulated bot', { skip }, async (t) => {
  const prior = process.env.TG_NOTIFICATIONS_SOCKET
  process.env.TG_NOTIFICATIONS_SOCKET = 'test'
  t.after(() => {
    if (prior === undefined) delete process.env.TG_NOTIFICATIONS_SOCKET
    else process.env.TG_NOTIFICATIONS_SOCKET = prior
  })
  const { createApp } = await import('../server/app.ts')
  const { dispatchNotifications } = await import('../server/notifications.ts')
  const { expireRooms } = await import('../server/rooms.ts')
  const temp = mkdtempSync('/tmp/four-notify-')
  const dir = temp + '/pg'
  const pool = new Pool({ host: temp, port: 55439, user: 'four', database: 'postgres', ssl: false })
  let running = false
  t.after(async () => {
    await pool.end()
    if (running) execFileSync('pg_ctl', ['-D', dir, '-m', 'fast', '-w', 'stop'])
    rmSync(temp, { recursive: true, force: true })
  })
  execFileSync('initdb', ['-D', dir, '-U', 'four', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
  execFileSync('pg_ctl', [
    '-D',
    dir,
    '-w',
    '-l',
    temp + '/log',
    '-o',
    `-F -p 55439 -h '' -k ${temp}`,
    'start',
  ])
  running = true
  await migrate(pool)
  await migrate(pool)
  const origin = 'https://game.example.org'
  const server = createApp(pool, { production: true, origin }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  let sequence = 8000000000
  async function player(name: string, linked = true) {
    let cookie = ''
    async function call(path: string, body?: object, expected = 200) {
      const res = await fetch(base + path, {
        headers: { cookie, origin, 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      })
      const data = await res.json()
      assert.equal(res.status, expected, [path, res.status, data.error].join(' '))
      const session = res.headers.getSetCookie()[0]
      if (session) cookie = session.split(';')[0]
      return data
    }
    const { user }: Api['POST /api/register'] = await call('/register', {
      name,
      email: randomUUID() + '@example.org',
      password: randomUUID(),
    })
    const telegramId = linked ? String(++sequence) : null
    if (linked) await pool.query('UPDATE users SET telegram_id=$1 WHERE id=$2', [telegramId, user.id])
    return {
      call,
      id: user.id,
      telegramId,
      name,
      mention: { id: user.id, name },
      friend: '/friends/' + user.id,
      challenge: '/challenges/' + user.id,
    }
  }
  type Person = Awaited<ReturnType<typeof player>>
  const queue = async () =>
    (
      await pool.query<Notice>(
        'SELECT kind,user_id,telegram_id,payload FROM telegram_notifications ORDER BY telegram_id',
      )
    ).rows

  async function queued(kind: Notice['kind'], ...players: Person[]) {
    const rows = await queue()
    assert.equal(rows.length, players.length)
    for (const person of players) {
      const row = rows.find((r) => r.user_id === person.id)
      assert.ok(row)
      assert.equal(row.kind, kind)
      assert.equal(row.telegram_id, person.telegramId)
      const { text, button, query } = row.payload
      assert.ok(text.trim() && button.trim())
      assert.ok(query && typeof query === 'object' && !Array.isArray(query))
      assert.ok(Object.values(query).every((value) => typeof value === 'string'))
      assert.doesNotMatch(JSON.stringify(row.payload), /@example\.org|password_hash|telegram_id/)
    }
    return rows
  }
  type Send = Parameters<typeof dispatchNotifications>[1]
  async function deliver(...expected: Notice[]) {
    const sent: Parameters<Send>[0][] = []
    await dispatchNotifications(pool, async (data) => {
      sent.push(data)
    })
    assert.equal(sent.length, expected.length)
    for (const row of expected) {
      const message = sent.find((m) => m.telegramId === row.telegram_id)
      assert.ok(message?.id)
      assert.equal(message.kind, row.kind)
      assert.equal(message.text, row.payload.text)
      assert.equal(message.button, row.payload.button)
      assert.deepEqual(message.query, row.payload.query)
    }
    assert.deepEqual(await queue(), [])
  }
  const white = { hostColor: 'white' }

  await t.test('only resolved public mentions notify and repeated mentions deliver once', async () => {
    const author = await player('Автор')
    const target = await player('Лена')
    const other = await player('Лена')
    const email = await player('БезТелеграма', false)
    const text = '@Лена, @Лена, @Автор, @БезТелеграма, привет!'
    const auto = await author.call('/chat', { text })
    assert.deepEqual(auto.message.mentions, [author.mention, email.mention])
    await author.call('/chat', { text, mentions: [{ id: other.id, name: author.name }] }, 400)
    assert.deepEqual(await queue(), [])
    const selected = await author.call('/chat', { text, mentions: [target.mention] })
    assert.deepEqual(selected.message.mentions, [target.mention, author.mention, email.mention])
    await deliver(...(await queued('mention', target)))
    await deliver()
  })

  await t.test(
    'new requests notify once; cancelled, declined and accepted requests are stale',
    async () => {
      const alice = await player('Алиса', false)
      const bob = await player('Борис')
      await bob.call(alice.friend, { action: 'request' })
      assert.deepEqual(await queue(), [])
      await bob.call(alice.friend, { action: 'cancel' })
      await alice.call(bob.friend, { action: 'request' })
      await alice.call(bob.friend, { action: 'request' }, 409)
      await deliver(...(await queued('friend', bob)))
      await bob.call(alice.friend, { action: 'decline' })
      for (const action of ['cancel', 'decline', 'accept']) {
        await alice.call(bob.friend, { action: 'request' })
        await queued('friend', bob)
        if (action === 'cancel') await alice.call(bob.friend, { action })
        else await bob.call(alice.friend, { action })
        await deliver()
      }
    },
  )

  await t.test('only a live challenge reaches the invited player, including in open rooms', async () => {
    const host = await player('Матвей')
    const guest = await player('Ксения')
    const third = await player('Полина')
    for (const action of ['send', 'cancel', 'decline', 'expired', 'joined']) {
      const { room }: { room: Room } = await host.call(guest.challenge, {
        ...white,
        isPrivate: action !== 'joined',
      })
      const path = '/rooms/' + room.code
      const notices = await queued('challenge', guest)
      if (action === 'send') await deliver(...notices)
      if (action === 'send' || action === 'cancel') await host.call(path + '/leave', {})
      if (action === 'decline') await guest.call('/challenges/' + room.code + '/decline', {})
      if (action === 'expired') {
        await pool.query("UPDATE rooms SET invite_expires_at=now()-interval '1 second' WHERE code=$1", [
          room.code,
        ])
      }
      if (action === 'joined') await third.call(path + '/join', {})
      await deliver()
      if (action === 'expired') await expireRooms(pool)
      if (action === 'joined') {
        await third.call(path + '/leave', {})
        await deliver(...(await queued('result', host, third)))
      }
    }
  })

  await t.test('casual win, live rematch, and timed-out second round each notify once', async () => {
    const host = await player('Глеб')
    const guest = await player('Антон')
    const { room } = await host.call('/rooms', {
      ...white,
      isPrivate: true,
      rated: false,
      mode: 'timed',
      seconds: 15,
    })
    const path = '/rooms/' + room.code
    await guest.call(path + '/join', {})
    await host.call(path + '/chat', { text: '@Антон, твой ход!' })
    await host.call(path + '/chat', { text: '@Антон', mentions: [guest.mention] }, 400)
    assert.deepEqual(await queue(), [])
    for (const [moves, cell] of [0, 5, 1, 6, 2, 7, 3].entries()) {
      await (moves % 2 ? guest : host).call(path + '/move', { moves, cell, round: 1 })
    }
    await guest.call(path + '/leave', { round: 1 }, 409)
    await deliver(...(await queued('result', host, guest)))

    const rematch = path + '/rematch'
    const offer = async () => (await host.call(rematch, { action: 'offer', round: 1 })).room.rematch.id
    const first = await offer()
    await queued('challenge', guest)
    await host.call(rematch, { action: 'cancel', round: 1, offerId: first })
    await deliver()
    const second = await offer()
    await deliver(...(await queued('challenge', guest)))
    await guest.call(rematch, { action: 'decline', round: 1, offerId: second })
    const final = await offer()
    await queued('challenge', guest)
    const replay = await guest.call(rematch, { action: 'accept', round: 1, offerId: final })
    assert.equal(replay.room.round, 2)
    await deliver()
    await pool.query("UPDATE rooms SET clock=jsonb_set(clock,'{startedAt}','0') WHERE code=$1", [
      room.code,
    ])
    await expireRooms(pool)
    await expireRooms(pool)
    const result = (await host.call(path)).room
    assert.equal(result.reason, 'timeout')
    assert.equal(result.hostDelta, 0)
    await deliver(...(await queued('result', host, guest)))
  })

  await t.test('each rated tournament result is sent only to the actual pair', async () => {
    const players = [await player('Вадим'), await player('Мария'), await player('Константин')]
    const [a, b, c] = players
    const { tournament } = await a.call('/tournaments', {
      name: 'Финал',
      size: 3,
      mode: 'blitz',
      seconds: 60,
      format: 'classic',
      rated: true,
    })
    const path = '/tournaments/' + tournament.code
    await b.call(path + '/join', {})
    await c.call(path + '/join', {})
    for (let round = 0; round < 2; round++) {
      const cup: Tournament = (await a.call(path)).tournament
      const match = cup.matches.find((m) => m.status === 'playing')!
      const [one, two] = [match.a, match.b].map((id) => {
        const entry = cup.entries.find((e) => e.id === id)!
        return players.find((p) => p.id === entry.userId)!
      })
      const result = await one.call('/rooms/' + match.room + '/leave', { round: 1 })
      assert.notEqual(result.room.hostDelta, 0)
      await deliver(...(await queued('result', one, two)))
    }
    assert.equal((await a.call(path)).tournament.status, 'finished')
  })

  await t.test('delivery rechecks account status and the exact Telegram binding', async () => {
    const sender = await player('Михаил')
    const blocked = await player('Юрий')
    const inactive = await player('Игорь')
    const unlinked = await player('Ольга')
    const rebound = await player('Ирина')
    await sender.call('/chat', { text: '@Юрий @Игорь @Ольга @Ирина' })
    await queued('mention', blocked, inactive, unlinked, rebound)
    await pool.query("UPDATE users SET status='blocked' WHERE id=$1", [blocked.id])
    await pool.query("UPDATE users SET status='inactive' WHERE id=$1", [inactive.id])
    await pool.query('UPDATE users SET telegram_id=NULL WHERE id=$1', [unlinked.id])
    await pool.query('UPDATE users SET telegram_id=$1 WHERE id=$2', [++sequence, rebound.id])
    await deliver()
  })

  await t.test('one recipient gets the live challenge first, then one notice per batch', async () => {
    const sender = await player('Василий')
    const target = await player('Оксана')
    await sender.call('/chat', { text: '@Оксана, привет!' })
    await sender.call(target.friend, { action: 'request' })
    await sender.call(target.challenge, white)
    assert.equal((await queue()).length, 3)
    const sent: Parameters<Send>[0][] = []
    for (let count = 1; count <= 3; count++) {
      await dispatchNotifications(pool, async (data) => {
        sent.push(data)
      })
      assert.equal(sent.length, count)
      assert.equal(sent[count - 1].telegramId, target.telegramId)
      assert.equal(sent[0].kind, 'challenge')
      assert.equal((await queue()).length, 3 - count)
    }
    assert.deepEqual(
      sent
        .slice(1)
        .map((m) => m.kind)
        .sort(),
      ['friend', 'mention'],
    )
  })

  await t.test(
    'practice results go only to the linked owner, without changing history or Elo',
    async () => {
      const account = await player('Вероника')
      const other = await player('Филипп')
      const email = await player('Лев', false)
      const path = '/players/' + account.id
      const endpoint = path + '/practice'
      const game = { id: randomUUID(), result: 'win', level: 1 }
      const anonymous = await fetch(base + endpoint, {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(game),
      })
      assert.equal(anonymous.status, 401)
      await other.call(endpoint, game, 403)
      await email.call('/players/' + email.id + '/practice', game, 403)
      assert.deepEqual(await queue(), [])
      const before = await account.call(path)
      await Promise.all([account.call(endpoint, game), account.call(endpoint, game)])
      const [notice] = await queued('result', account)
      assert.match(notice.payload.text, /Победа.*ботом/s)
      assert.match(notice.payload.text, /Лёгкий/)
      assert.deepEqual(notice.payload.query, {})
      await deliver(notice)
      for (const [result, level, text] of [
        ['loss', 2, /Поражение.*Средний/s],
        ['draw', 3, /Ничья.*Сложный/s],
      ] as const) {
        await account.call(endpoint, { id: randomUUID(), result, level })
        const [row] = await queued('result', account)
        assert.match(row.payload.text, text)
        await deliver(row)
      }
      assert.deepEqual(await account.call(path), before)
    },
  )

  await t.test('practice validates the entire body and rate limits the signed-in account', async () => {
    const user = await player('Леонид')
    const endpoint = '/players/' + user.id + '/practice'
    const game = { id: randomUUID(), result: 'win', level: 1 }
    for (const overrides of [
      { id: 'bogus' },
      { result: 'drawn' },
      { level: '1' },
      { level: 4 },
      { level: 0 },
      { text: 'Injected text' },
      { telegramId: '111' },
      { board: [] },
    ])
      await user.call(endpoint, { ...game, ...overrides }, 400)
    await user.call(endpoint, game, 429)
    assert.deepEqual(await queue(), [])
  })

  await t.test('pending invitations beyond a batch are delivered on the next pass', async () => {
    const sender = await player('Артём')
    const { rows } = await pool.query<{ id: string; telegram_id: string }>(
      `INSERT INTO users(name, telegram_id)
       SELECT 'Соперник ' || n, 9000000000 + n FROM generate_series(1,13) AS n
       RETURNING id, telegram_id`,
    )
    for (const recipient of rows) await sender.call('/friends/' + recipient.id, { action: 'request' })
    const recipients: string[] = []
    const send: Send = async ({ telegramId }) => {
      recipients.push(telegramId)
    }
    await dispatchNotifications(pool, send)
    assert.equal(recipients.length, 12)
    assert.equal((await queue()).length, 1)
    await dispatchNotifications(pool, send)
    assert.deepEqual(recipients.sort(), rows.map((r) => r.telegram_id).sort())
    assert.deepEqual(await queue(), [])
  })

  await t.test(
    'a failed send remains pending for retry without losing a successful sibling',
    async () => {
      const sender = await player('Олеся')
      const failed = await player('Людмила')
      const delivered = await player('Степан')
      await sender.call('/chat', { text: '@Людмила @Степан' })
      const rows = await queued('mention', failed, delivered)
      const attempts: string[] = []
      await dispatchNotifications(pool, async ({ telegramId }) => {
        attempts.push(telegramId)
        if (telegramId === failed.telegramId) throw new Error('Temporary delivery failure')
      })
      assert.deepEqual(
        attempts.sort(),
        rows.map((r) => r.telegram_id),
      )
      assert.deepEqual(
        await queue(),
        rows.filter((r) => r.user_id === failed.id),
      )
    },
  )
})
