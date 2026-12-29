import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Pool } from 'pg'
import { bootstrapAdmin } from '../server/accounts.ts'
import { createApp } from '../server/app.ts'
import { purgeChat } from '../server/chat.ts'
import { expireRooms } from '../server/rooms.ts'
import { migrate } from '../server/db.ts'
import type { Player, Room, Tournament, TournamentSummary } from '../shared/api.ts'
import { findMentions, stickers, type ChatMessage, type ChatPlayer } from '../shared/chat.ts'

const enabled =
  process.getuid?.() !== 0 &&
  ['initdb', 'pg_ctl'].every((bin) => spawnSync(bin, ['--version']).status === 0)
const skip = enabled ? false : 'Run as a non-root user with PostgreSQL 14+ initdb and pg_ctl on PATH'

// Simulates the sending side with an ephemeral bot token. The wire order differs
// from the order of the signed fields, and includes the optional signature.
const telegramToken = '123456789:' + randomBytes(24).toString('base64url')
function telegramLaunch(
  user: unknown,
  authDate = String(Math.floor(Date.now() / 1000)),
  startParam?: string,
) {
  const fields = {
    user: JSON.stringify(user),
    signature: 'fixture_signature-ya',
    query_id: 'example+/=',
    auth_date: authDate,
  }
  const message = [
    'auth_date=' + authDate,
    'query_id=' + fields.query_id,
    'signature=' + fields.signature,
    ...(startParam === undefined ? [] : ['start_param=' + startParam]),
    'user=' + fields.user,
  ].join('\n')
  const key = createHmac('sha256', 'WebAppData').update(telegramToken).digest()
  const hash = createHmac('sha256', key).update(message).digest('hex')
  const params = new URLSearchParams({ ...fields, hash })
  if (startParam !== undefined) params.set('start_param', startParam)
  return { initData: params.toString() }
}

test('API with a fresh, private PostgreSQL cluster', { skip }, async (t) => {
  // Use only a Unix socket in a private mkdtemp directory, never a user database.
  const temp = mkdtempSync('/tmp/four-')
  const pgDir = temp + '/pg'
  let running = false
  const pool = new Pool({ host: temp, user: 'four', database: 'postgres', port: 55439, ssl: false })
  t.after(async () => {
    await pool.end()
    if (running) execFileSync('pg_ctl', ['-D', pgDir, '-w', '-m', 'fast', 'stop'])
    rmSync(temp, { recursive: true, force: true })
  })
  execFileSync('initdb', ['-D', pgDir, '-U', 'four', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
  execFileSync('pg_ctl', [
    '-D',
    pgDir,
    '-w',
    '-l',
    temp + '/log',
    '-o',
    `-F -p 55439 -h '' -k ${temp}`,
    'start',
  ])
  running = true
  const admin = { email: 'admin@example.org', password: randomBytes(20).toString('hex') }
  const origin = 'https://game.example.org'
  const alternateOrigin = 'https://game.example.com'
  await migrate(pool)
  await bootstrapAdmin(pool, admin.email, admin.password)
  const server = createApp(pool, { production: true, origin, alternateOrigin }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`

  function samePosition(next: Room, previous: Room) {
    assert.ok(next.serverNow >= previous.serverNow)
    assert.deepEqual(next, { ...previous, serverNow: next.serverNow })
  }

  function spectatorView({ canRematch, rematch, ...position }: Room) {
    return position
  }

  async function elapse(code: string, ms: number) {
    // Simulate elapsed wall time only in this test's disposable cluster.
    await pool.query(
      `UPDATE rooms SET clock=jsonb_set(clock,'{startedAt}',
      to_jsonb((clock->>'startedAt')::bigint-$1::bigint)) WHERE code=$2`,
      [ms, code],
    )
  }

  function browser(base = url, observeCookies?: (headers: string[]) => void, source = origin) {
    let cookie = ''
    return async (
      path: string,
      body?: object,
      expected: number | number[] = 200,
      method = body ? 'POST' : 'GET',
    ) => {
      const response = await fetch(base + path, {
        method,
        headers: { origin: source, cookie, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const raw = await response.text()
      assert.ok(
        [expected].flat().includes(response.status),
        `${method} ${path} got ${response.status} ${raw}`,
      )
      const data = JSON.parse(raw)
      assert.doesNotMatch(raw, /password|admin_bootstrap_hash|digest|telegram_?id|initData/i)
      assert.ok(!raw.includes(telegramToken))
      if (!response.ok) assert.equal(typeof data.error, 'string')
      const cookies = response.headers.getSetCookie()
      observeCookies?.(cookies)
      for (const header of cookies) {
        assert.match(header, /^__Host-four_session=/)
        assert.match(header, /Path=\//)
        assert.match(header, /HttpOnly; Secure; (Partitioned; SameSite=None|SameSite=Lax)/)
        cookie = header.split(';')[0]
      }
      return data
    }
  }
  const alice = browser(),
    bob = browser(),
    root = browser(),
    anon = browser()
  const signup = (name: string) => ({
    name,
    email: name + '@example.org',
    password: randomBytes(12).toString('hex'),
  })
  const a = signup('Alice'),
    b = signup('Bob')
  const open = { hostColor: 'white', isPrivate: false }
  const hidden = { hostColor: 'black', isPrivate: true }

  await t.test('health, origin policy and auth checks', async () => {
    assert.deepEqual(await anon('/health'), { ok: true })
    assert.deepEqual(await anon('/me'), { user: null, room: null })
    await anon('/admin/users', undefined, 401)
    await anon('/rooms', open, 401)
    await anon('/register', { ...a, password: 'short' }, 400)
    await anon('/register', { ...a, email: 'bad' }, 400)
    await anon('/register', { ...a, name: '  ' }, 400)
    const denied = await fetch(url + '/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: 'https://other.example.org',
      },
      body: JSON.stringify(a),
    })
    assert.equal(denied.status, 403)
    for (const [source, status] of [
      [alternateOrigin, 200],
      [alternateOrigin + '.invalid', 403],
      ['http://game.example.com', 403],
    ] as const) {
      const response = await fetch(url + '/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: source },
        body: '{}',
      })
      assert.equal(response.status, status)
    }
    assert.throws(
      () => createApp(pool, { production: true, origin, alternateOrigin: 'http://game.example.com' }),
      /HTTPS/,
    )
    const malformed = await fetch(url + '/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin,
      },
      body: '{',
    })
    assert.equal(malformed.status, 400)
  })

  const { user: adminUser } = await root('/login', admin)
  const { user: aliceUser } = await alice('/register', { ...a, admin: true, rating: 9999 })
  const { user: bobUser } = await bob('/register', b)
  const bPath = '/admin/users/' + bobUser.id
  await t.test('credentials, session and roles', async () => {
    assert.equal(aliceUser.admin, false)
    assert.equal(aliceUser.telegram, false)
    assert.equal(adminUser.telegram, false)
    assert.equal(aliceUser.rating, 1200)
    assert.equal(aliceUser.email, a.email.toLowerCase())
    assert.deepEqual((await alice('/me')).user, aliceUser)
    await anon('/register', { ...a, email: a.email.toUpperCase() }, 409)
    await alice('/admin/users', undefined, 403)
    await bob(bPath, { status: 'active' }, 403, 'PATCH')
    await root('/admin/users/' + adminUser.id, undefined, 403, 'DELETE')
    await bob('/logout', {})
    assert.equal((await bob('/me')).user, null)
    await bob('/login', { ...b, password: 'something-else' }, 401)
    assert.deepEqual((await bob('/login', b)).user, bobUser)
    const hashes = await pool.query('SELECT password_hash FROM users WHERE id=$1', [aliceUser.id])
    assert.doesNotMatch(hashes.rows[0].password_hash, new RegExp(a.password))
  })

  await t.test(
    'public waiting room is discoverable, cancellable, and unique for its creator',
    async () => {
      const created = await Promise.all([
        alice('/rooms', open, [200, 409]),
        alice('/rooms', open, [200, 409]),
      ])
      assert.equal(created.filter((x) => x.error).length, 1)
      const room: Room = created.find((x) => x.room).room
      assert.match(room.code, /^[A-Z0-9]{6}$/)
      const { rooms } = await anon('/rooms')
      assert.equal(rooms.length, 1)
      assert.equal(rooms[0].code, room.code)
      assert.equal(rooms[0].host.email, undefined)
      await pool.query("UPDATE rooms SET created_at=now()-interval '61 minutes' WHERE code=$1", [
        room.code,
      ])
      assert.deepEqual((await anon('/rooms')).rooms, [])
      assert.equal((await alice('/me')).room.code, room.code)
      await alice('/rooms/' + room.code + '/join', {}, 409)
      const cancelled = await alice('/rooms/' + room.code + '/leave', {})
      assert.equal(cancelled.room.reason, 'cancel')
      assert.equal(cancelled.room.hostDelta, 0)
      await alice('/rooms/' + room.code + '/rematch', { action: 'offer', round: 1 }, 409)
      assert.equal((await alice('/me')).room, null)
    },
  )

  await t.test('private room, recovery, turn order, stale moves, Elo and leaderboard', async () => {
    const { room } = await alice('/rooms', hidden)
    const route = '/rooms/' + room.code
    assert.deepEqual((await anon('/rooms')).rooms, [])
    await bob(route, undefined, 403)
    await alice(route + '/move', { cell: 1, moves: 0 }, 409)
    const joined = (await bob(route.toLowerCase() + '/join', {})).room
    assert.equal(joined.status, 'playing')
    await alice(route + '/leave', { status: 'waiting' }, 409)
    assert.equal(joined.turn, 'white')
    samePosition((await alice('/me')).room, joined)
    await root(route + '/join', {}, 409)
    await root(route + '/move', { cell: 0, moves: 0 }, 403)
    await alice(route + '/move', { cell: 10, moves: 0 }, 409)
    await bob(route + '/move', { cell: 25, moves: 0 }, 400)
    await bob(route + '/move', { cell: 0, moves: 0 })
    await alice(route + '/move', { cell: 24, moves: 1 })
    await bob(route + '/move', { cell: 0, moves: 0 }, 409)
    await bob(route + '/move', { cell: 1, moves: 2 })
    await alice(route + '/move', { cell: 24, moves: 3 })
    await bob(route + '/move', { cell: 2, moves: 4 })
    await alice(route + '/move', { cell: 24, moves: 5 })
    const final = await Promise.all(
      [0, 1].map(() => bob(route + '/move', { cell: 3, moves: 6 }, [200, 409])),
    )
    assert.equal(final.filter((x) => x.error).length, 1)
    const ended: Room = final.find((x) => x.room).room
    assert.equal(ended.winner, 'white')
    assert.equal(ended.line.length, 4)
    assert.equal(ended.reason, 'line')
    assert.equal(ended.hostDelta, -16)
    assert.equal(ended.guest?.rating, 1216)
    assert.equal(ended.host.losses, 1)
    samePosition((await alice(route)).room, ended)
    await alice(route + '/leave', {}, 409)
    assert.equal((await alice('/me')).room, null)
    const { players } = await anon('/leaderboard')
    assert.deepEqual(
      players.map((p: Player) => p.rating),
      [1216, 1184],
    )
    assert.equal(players[0].email, undefined)
  })

  const drawSequence = [
    7, 5, 4, 16, 9, 21, 24, 16, 5, 7, 9, 15, 14, 17, 13, 14, 7, 1, 20, 9, 2, 13, 12, 14, 6, 16, 20, 11,
    15, 6, 12, 22, 10, 4, 12, 10, 4, 1, 13, 4, 6, 2, 4, 2, 5, 0, 3, 1, 20, 8, 6, 20, 7, 2, 13, 21, 14,
    20, 2, 24, 15, 17, 16, 10,
  ]
  await t.test(
    'all 64 chips placed without a win gives a draw with Elo for unequal ratings',
    async () => {
      const { room } = await alice('/rooms', open)
      const route = '/rooms/' + room.code
      await bob(route + '/join', {})
      for (const [moves, cell] of drawSequence.entries()) {
        await (moves % 2 ? bob : alice)(route + '/move', { cell, moves })
      }
      const ended: Room = (await alice(route)).room
      assert.equal(ended.winner, 'draw')
      assert.equal(ended.reason, 'draw')
      assert.equal(ended.host.draws, 1)
      assert.equal(ended.guest?.draws, 1)
      assert.equal(ended.hostDelta, 1)
      assert.equal(ended.host.rating + ended.guest!.rating, 2400)
    },
  )

  await t.test('simultaneous join accepts one guest, resign pays once', async () => {
    const { room } = await alice('/rooms', open)
    const route = '/rooms/' + room.code
    const attempts = await Promise.all(
      [bob, root].map((client) => client(route + '/join', {}, [200, 409])),
    )
    assert.equal(attempts.filter((x) => x.error).length, 1)
    const ended: Room = (await alice(route + '/leave', {})).room
    assert.equal(ended.winner, 'black')
    assert.equal(ended.reason, 'resign')
    assert.ok(ended.hostDelta < 0)
    await alice(route + '/leave', {}, 409)
  })

  await t.test('legacy schema upgrade preserves classic saves and account ratings', async () => {
    const { room } = await alice('/rooms', open)
    const path = '/rooms/' + room.code
    await bob(path + '/join', {})
    const played = (await alice(path + '/move', { cell: 12, moves: 0 })).room
    const oldText = (await alice(path + '/chat', { text: 'До обновления' })).message
    await pool.query(`ALTER TABLE rooms
      DROP CONSTRAINT rooms_valid_reason,
      ADD CONSTRAINT rooms_reason_check CHECK(reason IN ('line','draw','resign','cancel','moderation')),
      DROP COLUMN mode, DROP COLUMN seconds, DROP COLUMN clock,
      DROP COLUMN rated, DROP COLUMN invited_id, DROP COLUMN invite_expires_at,
      DROP COLUMN round, DROP COLUMN rematch_open, DROP COLUMN rematch_id,
      DROP COLUMN rematch_by, DROP COLUMN rematch_expires_at,
      DROP COLUMN move_log, DROP COLUMN tournament_code;
      ALTER TABLE users DROP COLUMN rated_wins;
      ALTER TABLE chat_messages DROP COLUMN sticker;
      DROP TABLE tournament_entries, tournaments;
      ALTER TABLE unseen_timeout DROP COLUMN round;
      DROP TABLE room_rounds`)
    await migrate(pool)
    await migrate(pool)
    assert.deepEqual((await bob(path + '/chat')).messages, [oldText])
    samePosition((await alice('/me')).room, played)
    assert.equal(played.rated, true)
    assert.equal(
      (await pool.query('SELECT 1 FROM users WHERE rated_wins IS DISTINCT FROM wins')).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT move_log FROM rooms WHERE code=$1', [room.code])).rows[0].move_log,
      null,
    )
    assert.equal(played.mode, 'classic')
    assert.equal(played.round, 1)
    assert.deepEqual(played.clock, { white: 0, black: 0, startedAt: null })
    await bob(path + '/leave', {})
  })

  await t.test(
    'time control presets are validated and private invitations can be previewed',
    async () => {
      for (const fields of [
        { mode: 'unknown' },
        { mode: null },
        { mode: 'timed', seconds: 1 },
        { mode: 'classic', seconds: 180 },
        { mode: 'blitz', seconds: '60' },
        { mode: 'timed', seconds: 30.5 },
        { mode: 'blitz', seconds: null },
      ]) {
        await alice('/rooms', { ...open, ...fields }, 400)
      }
      const { room } = await alice('/rooms', { ...hidden, mode: 'blitz' })
      const path = '/rooms/' + room.code
      assert.equal(room.seconds, 180)
      assert.deepEqual(room.clock, { white: 180000, black: 180000, startedAt: null })
      assert.deepEqual((await anon('/rooms')).rooms, [])
      const preview = (await anon(path + '/preview')).room
      assert.equal(preview.mode, 'blitz')
      assert.equal(preview.host.name, a.name)
      assert.equal(preview.host.email, undefined)
      assert.equal(preview.seconds, 180)
      assert.equal(preview.board, undefined)
      await alice(path + '/leave', {})
      await anon(path + '/preview', undefined, 404)
    },
  )

  await t.test(
    'blitz debits each colour separately and a late client cannot submit a move',
    async () => {
      const { room } = await alice('/rooms', { ...hidden, mode: 'blitz', seconds: 60 })
      const path = '/rooms/' + room.code
      const joined = (await bob(path + '/join', {})).room
      assert.ok(joined.clock.startedAt >= room.serverNow)
      await anon(path + '/preview', undefined, 404)
      await elapse(room.code, 5000)
      await bob(path + '/move', { cell: -1, moves: 0 }, 400)
      const white = (await bob(path + '/move', { cell: 0, moves: 0, clock: { white: 9e8 } })).room
      assert.ok(white.clock.white <= 55000 && white.clock.white > 50000)
      assert.equal(white.clock.black, 60000)
      await elapse(room.code, 7000)
      const black = (await alice(path + '/move', { cell: 4, moves: 1 })).room
      assert.ok(black.clock.black <= 53000 && black.clock.black > 48000)
      assert.equal(black.clock.white, white.clock.white)
      samePosition((await alice('/me')).room, black)
      await elapse(room.code, 56000)
      const late = (await bob(path + '/move', { cell: 1, moves: 2 })).room
      assert.equal(late.status, 'finished')
      assert.equal(late.reason, 'timeout')
      assert.equal(late.winner, 'black')
      assert.equal(late.moves, 2)
      assert.deepEqual(late.board, black.board)
      assert.deepEqual(late.clock, { white: 0, black: black.clock.black, startedAt: null })
      assert.equal(late.guest.losses, joined.guest.losses + 1)
      samePosition((await alice(path + '/leave', {})).room, late)
      assert.equal((await bob('/me')).room, null)
      assert.equal((await alice('/me')).room, null)
    },
  )

  await t.test(
    'time per turn resets, unattended clocks expire once and reconnect reports both ratings',
    async () => {
      const { room } = await alice('/rooms', { ...open, mode: 'timed' })
      const path = '/rooms/' + room.code
      const lobby = (await anon('/rooms')).rooms[0]
      assert.equal(lobby.mode, 'timed')
      assert.equal(lobby.seconds, 30)
      const joined = (await bob(path + '/join', {})).room
      await elapse(room.code, 20000)
      const moved = (await alice(path + '/move', { cell: 0, moves: 0 })).room
      assert.equal(moved.clock.white, 30000)
      assert.equal(moved.clock.black, 30000)
      assert.ok(moved.clock.startedAt >= joined.clock.startedAt)
      await migrate(pool)
      await expireRooms(pool)
      samePosition((await bob('/me')).room, moved)
      await elapse(room.code, 31000)
      await Promise.all([expireRooms(pool), expireRooms(pool), expireRooms(pool)])
      const {
        rows: [result],
      } = await pool.query('SELECT status,winner,reason FROM rooms WHERE code=$1', [room.code])
      assert.deepEqual(result, { status: 'finished', winner: 'white', reason: 'timeout' })
      const host = await alice('/me'),
        guest = await bob('/me')
      assert.equal(host.room.clock.startedAt, null)
      assert.equal(host.room.clock.black, 0)
      assert.equal(guest.room.code, room.code)
      assert.equal(guest.user.losses, joined.guest.losses + 1)
      assert.equal(host.user.wins, joined.host.wins + 1)
      assert.equal(host.user.rating, joined.host.rating + host.room.hostDelta)
      assert.equal(guest.user.rating, joined.guest.rating - host.room.hostDelta)
      assert.equal((await alice('/me')).room, null)
      assert.equal((await bob('/me')).room, null)
    },
  )

  await t.test('expiry competes safely with polling, resignations and stale moves', async () => {
    const { room } = await alice('/rooms', { ...open, mode: 'timed', seconds: 15 })
    const path = '/rooms/' + room.code
    const joined = (await bob(path + '/join', {})).room
    await elapse(room.code, 16000)
    const [left, moved, polled, reconnected] = await Promise.all([
      bob(path + '/leave', { status: 'playing' }),
      alice(path + '/move', { cell: 2, moves: 0 }),
      bob(path),
      alice('/me'),
      expireRooms(pool),
    ])
    for (const entry of [left, moved, polled, reconnected]) {
      if (!entry.room) {
        assert.equal(entry, reconnected)
        continue
      }
      assert.equal(entry.room.reason, 'timeout')
      assert.equal(entry.room.winner, 'black')
      assert.equal(entry.room.moves, 0)
      assert.equal(entry.room.host.losses, joined.host.losses + 1)
      assert.equal(entry.room.guest.wins, joined.guest.wins + 1)
    }
  })

  await t.test('moderation revokes sessions and cancels games without changing Elo', async () => {
    const { users, total } = await root('/admin/users?q=bob&limit=1')
    assert.equal(total, 1)
    assert.equal(users[0].id, bobUser.id)
    const { room } = await alice('/rooms', { ...open, mode: 'timed', seconds: 60 })
    const route = '/rooms/' + room.code
    await bob(route + '/join', {})
    await root(bPath, { status: 'delete' }, 400, 'PATCH')
    await root(bPath, { status: 'blocked' }, 200, 'PATCH')
    assert.equal((await bob('/me')).user, null)
    await bob('/login', b, 403)
    const stopped: Room = (await alice(route)).room
    assert.equal(stopped.reason, 'moderation')
    assert.equal(stopped.clock.startedAt, null)
    assert.equal(stopped.host.rating, room.host.rating)
    await root(bPath, { status: 'inactive' }, 200, 'PATCH')
    await bob('/login', b, 403)
    await root(bPath, { status: 'active' }, 200, 'PATCH')
    assert.equal((await bob('/login', b)).user.id, bobUser.id)
    await root(bPath, undefined, 200, 'DELETE')
    assert.equal((await bob('/me')).user, null)
    assert.equal((await root('/admin/users?q=bob')).total, 0)
    assert.notEqual((await bob('/register', b)).user.id, bobUser.id)
  })

  await t.test('failed logins are throttled by normalized email independently', async () => {
    const failedAccount = { email: 'unused@example.org', password: '' }
    for (let i = 0; i < 8; i++) await anon('/login', failedAccount, 401)
    await anon('/login', { ...failedAccount, email: failedAccount.email.toUpperCase() }, 429)
    await anon('/login', { ...failedAccount, email: 'other@example.org' }, 401)
  })

  await t.test('profile can change only the active player’s name and password', async () => {
    const device = browser()
    await device('/login', a)
    const original = (await alice('/me')).user
    await anon('/profile', { name: 'Другой' }, 401, 'PATCH')
    for (const fields of [
      {},
      { name: ' ' },
      { name: 'A' },
      { name: 'игрок\n2' },
      { name: 'а'.repeat(25) },
      { name: null },
      { admin: true },
      { email: 'spoof@example.org' },
      { name: 'Другой', id: adminUser.id },
    ]) {
      await alice('/profile', fields, 400, 'PATCH')
    }
    const rename = (await alice('/profile', { name: '   Алиса   ' }, 200, 'PATCH')).user
    assert.deepEqual(rename, { ...original, name: 'Алиса' })
    assert.deepEqual((await device('/me')).user, rename)
    const newPassword = randomBytes(18).toString('hex')
    for (const fields of [
      { currentPassword: a.password },
      { newPassword },
      { currentPassword: a.password, newPassword: 'short' },
      { currentPassword: a.password, newPassword: 'x'.repeat(129) },
      { name: 'Другое имя', currentPassword: randomBytes(12).toString('hex'), newPassword },
    ])
      await alice('/profile', fields, 400, 'PATCH')
    assert.deepEqual((await device('/me')).user, rename)
    const next = (await alice('/profile', { currentPassword: a.password, newPassword }, 200, 'PATCH'))
      .user
    assert.deepEqual(next, rename)
    assert.deepEqual((await alice('/me')).user, next)
    assert.equal((await device('/me')).user, null)
    await device('/profile', { name: 'Тест' }, 401, 'PATCH')
    await device('/login', a, 401)
    assert.deepEqual((await device('/login', { email: a.email, password: newPassword })).user, next)
    const {
      rows: [user],
    } = await pool.query('SELECT password_hash,admin_bootstrap_hash FROM users WHERE id=$1', [
      original.id,
    ])
    assert.ok(!user.password_hash.includes(newPassword))
    assert.equal(user.admin_bootstrap_hash, null)
    assert.equal((await root('/me')).user.name, adminUser.name)
  })

  await t.test('password update attempts share an account limit across sessions', async () => {
    const first = browser(),
      second = browser(),
      credentials = signup('Limit')
    await first('/register', credentials)
    await second('/login', credentials)
    const invalid = { currentPassword: '', newPassword: randomBytes(12).toString('hex') }
    for (let n = 0; n < 8; n++) await (n % 2 ? first : second)('/profile', invalid, 400, 'PATCH')
    await second('/profile', invalid, 429, 'PATCH')
    assert.equal((await first('/profile', { name: 'Новое имя' }, 200, 'PATCH')).user.name, 'Новое имя')
  })

  await t.test('two devices cannot change the same password concurrently', async () => {
    const first = browser(),
      second = browser(),
      credentials = signup('Concurrent')
    await first('/register', credentials)
    await second('/login', credentials)
    const devices = [first, second]
    const passwords = [randomBytes(12).toString('hex'), randomBytes(12).toString('hex')]
    const edits = await Promise.all(
      devices.map((device, index) =>
        device(
          '/profile',
          {
            currentPassword: credentials.password,
            newPassword: passwords[index],
            name: 'Игрок ' + index,
          },
          [200, 400, 401],
          'PATCH',
        ),
      ),
    )
    const success = edits.findIndex((result) => result.user)
    assert.equal(edits.filter((result) => result.user).length, 1)
    assert.equal((await devices[success]('/me')).user.name, 'Игрок ' + success)
    assert.equal((await devices[1 - success]('/me')).user, null)
    await devices[1 - success]('/login', { ...credentials, password: passwords[1 - success] }, 401)
    await devices[1 - success]('/login', { ...credentials, password: passwords[success] })
  })

  await t.test('legacy admin migration retains an unchanged environment and session', async () => {
    await pool.query('ALTER TABLE users DROP COLUMN admin_bootstrap_hash')
    await migrate(pool)
    await bootstrapAdmin(pool, admin.email, admin.password)
    assert.equal((await root('/me')).user.id, adminUser.id)
  })

  await t.test(
    'administrator profile survives restart, explicit environment rotation revokes all sessions',
    async () => {
      const device = browser()
      await device('/login', admin)
      const newPassword = randomBytes(20).toString('hex')
      const { user } = await root(
        '/profile',
        { name: 'Владелец', currentPassword: admin.password, newPassword },
        200,
        'PATCH',
      )
      assert.equal(user.admin, true)
      assert.equal(user.id, adminUser.id)
      assert.equal(user.name, 'Владелец')
      assert.equal((await device('/me')).user, null)
      const {
        rows: [record],
      } = await pool.query('SELECT password_hash,admin_bootstrap_hash FROM users WHERE admin')
      assert.notEqual(record.password_hash, record.admin_bootstrap_hash)
      for (const hash of Object.values(record) as string[]) {
        assert.match(hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/)
        assert.ok(!hash.includes(newPassword) && !hash.includes(admin.password))
      }
      await migrate(pool)
      await bootstrapAdmin(pool, admin.email, admin.password)
      assert.deepEqual((await root('/me')).user, user)
      await device('/login', admin, 401)
      assert.deepEqual(
        (await device('/login', { email: admin.email, password: newPassword })).user,
        user,
      )
      await device('/admin/users')
      const rotated = { ...admin, password: randomBytes(20).toString('hex') }
      await bootstrapAdmin(pool, rotated.email, rotated.password)
      assert.equal((await root('/me')).user, null)
      assert.equal((await device('/me')).user, null)
      await root('/login', admin, 401)
      await root('/login', { email: admin.email, password: newPassword }, 401)
      assert.deepEqual((await root('/login', rotated)).user, user)
      await bootstrapAdmin(pool, rotated.email, rotated.password)
      assert.deepEqual((await root('/me')).user, user)
    },
  )

  const telegramPath = '/auth/telegram'
  const person = { id: 5_001_002_003, first_name: '  Анна\u200e\n Мария   ', username: 'ann' }
  const launch = telegramLaunch(person)
  await t.test('upgrading old email accounts keeps credentials and Telegram is opt-in', async () => {
    await anon(telegramPath, launch, 503)
    await anon(telegramPath + '/start', {}, 503)
    await pool.query(
      'ALTER TABLE users DROP COLUMN telegram_id, ALTER COLUMN email SET NOT NULL, ALTER COLUMN password_hash SET NOT NULL',
    )
    await migrate(pool)
    await migrate(pool)
    assert.equal((await alice('/me')).user.id, aliceUser.id)
    assert.equal((await root('/me')).user.telegram, false)
    await assert.rejects(pool.query("INSERT INTO users(name) VALUES ('Missing credentials')"), {
      code: '23514',
    })
  })

  async function startTelegramServer() {
    const server = createApp(pool, { production: true, origin, alternateOrigin, telegramToken }).listen(
      0,
      '127.0.0.1',
    )
    await once(server, 'listening')
    t.after(() => {
      server.close()
    })
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  }
  const telegramUrl = await startTelegramServer()
  const sessions = async (id: string) =>
    (await pool.query('SELECT digest FROM sessions WHERE user_id=$1', [id])).rows

  await t.test(
    'Telegram rejects forged, malformed, expired and future launch data before signup',
    async () => {
      const request = browser(telegramUrl)
      for (const body of [{}, { initData: 123 }, { initData: '' }, { user: person }]) {
        await request(telegramPath, body, 400)
      }
      const now = Math.floor(Date.now() / 1000)
      const { initData } = launch
      for (const bad of [
        { initData: initData.replace(String(person.id), '12345') },
        { initData: initData.replace('fixture_signature', 'wrong_signature') },
        { initData: initData.replace(/hash=.*/, 'hash=' + 'a'.repeat(64)) },
        { initData: initData.replace(/hash=.*/, 'hash=ab') },
        { initData: initData.split('&hash=')[0] },
        { initData: initData + '&user=%7B%7D' },
        { initData: initData + '&hash=00' },
        { initData: initData + '&auth_date=' + now },
        telegramLaunch(person, String(now - 3601)),
        telegramLaunch(person, String(now + 120)),
        telegramLaunch(person, 'abc'),
        telegramLaunch(null),
        telegramLaunch({ id: '1234' }),
        telegramLaunch({ id: -5 }),
        telegramLaunch({ id: 2 ** 53 }),
        telegramLaunch({ id: 123, is_bot: true }),
      ])
        await request(telegramPath, bad, 401)
      assert.equal((await request('/me')).user, null)
      assert.equal((await pool.query('SELECT 1 FROM users WHERE telegram_id IS NOT NULL')).rowCount, 0)
    },
  )

  await t.test(
    'Telegram creates an independent passwordless identity and preserves profile edits and sessions',
    async () => {
      let cookies: string[] = []
      const request = browser(telegramUrl, (headers) => {
        cookies = headers
      })
      const { user } = await request(telegramPath, { ...launch, email: admin.email, admin: true })
      assert.equal(cookies.length, 1)
      assert.match(cookies[0], /Partitioned; SameSite=None/)
      assert.equal(user.telegram, true)
      assert.equal(user.admin, false)
      assert.equal(user.email, null)
      assert.equal(user.name, 'Анна Мария')
      assert.notEqual(user.id, adminUser.id)
      assert.deepEqual((await request('/me')).user, user)
      const { rows } = await pool.query(
        'SELECT telegram_id, email, password_hash FROM users WHERE id=$1',
        [user.id],
      )
      assert.deepEqual(rows, [{ telegram_id: String(person.id), email: null, password_hash: null }])
      const current = await sessions(user.id)
      assert.equal(current.length, 1)
      await request('/admin/users', undefined, 403)
      await request(
        '/profile',
        { currentPassword: 'something', newPassword: 'another-one' },
        400,
        'PATCH',
      )
      const renamed = (await request('/profile', { name: 'AnnaTG' }, 200, 'PATCH')).user
      assert.deepEqual(renamed, { ...user, name: 'AnnaTG' })
      await migrate(pool)
      for (const data of [launch, telegramLaunch({ id: person.id, first_name: 'Другой' })]) {
        assert.deepEqual((await request(telegramPath, data)).user, renamed)
        assert.equal(cookies.length, 0)
      }
      assert.deepEqual(await sessions(user.id), current)
      const list = await root('/admin/users?q=AnnaTG')
      assert.equal(list.total, 1)
      assert.equal(list.users[0].telegram, true)
      assert.equal(list.users[0].email, null)
      const { room } = await request('/rooms', open)
      assert.equal(room.host.id, user.id)
      assert.equal(room.host.telegram, undefined)
      await request('/rooms/' + room.code + '/leave', {})
      await request('/logout', {})
      assert.equal(cookies.length, 2)
      assert.match(cookies[0], /SameSite=Lax/)
      assert.match(cookies[1], /Partitioned; SameSite=None/)
      assert.ok(cookies.every((header) => header.startsWith('__Host-four_session=;')))
      assert.equal((await sessions(user.id)).length, 0)
      assert.deepEqual((await request(telegramPath, launch)).user, renamed)
    },
  )

  await t.test('Telegram account switching revokes only the previous browser session', async () => {
    let cookies: string[] = []
    const request = browser(telegramUrl, (headers) => {
      cookies = headers
    })
    const credentials = signup('SameName')
    const { user: original } = await request('/register', credentials)
    assert.match(cookies[0], /SameSite=Lax/)
    const other = browser(telegramUrl)
    await other('/login', credentials)
    const data = telegramLaunch({
      id: person.id + 1,
      first_name: ' ',
      username: credentials.name,
      email: credentials.email,
    })
    const { user: first } = await request(telegramPath, data)
    assert.match(cookies[0], /^__Host-four_session=;.*SameSite=Lax/)
    assert.match(cookies[1], /Partitioned; SameSite=None/)
    assert.equal(first.name, original.name)
    assert.notEqual(first.id, original.id)
    assert.equal((await sessions(original.id)).length, 1)
    assert.deepEqual((await other('/me')).user, original)
    await request(telegramPath, { initData: 'bad' }, 401)
    assert.deepEqual((await request('/me')).user, first)
    const second = (await request(telegramPath, launch)).user
    assert.notEqual(second.id, first.id)
    assert.deepEqual((await request('/me')).user, second)
    assert.equal((await sessions(first.id)).length, 0)
    assert.equal((await sessions(second.id)).length, 2)
    assert.deepEqual((await request(telegramPath, data)).user, first)
    assert.equal((await sessions(second.id)).length, 1)
  })

  await t.test(
    'simultaneous Telegram signup and admin moderation respect the verified identity',
    async () => {
      const first = browser(telegramUrl),
        second = browser(telegramUrl)
      const data = telegramLaunch({ id: person.id + 2, first_name: 'Я'.repeat(23) + '🐈' })
      const results = await Promise.all([first(telegramPath, data), second(telegramPath, data)])
      const { user } = results[0]
      assert.equal(user.name, 'Я'.repeat(23))
      assert.deepEqual(results[0], results[1])
      const route = '/admin/users/' + user.id
      for (const status of ['blocked', 'inactive']) {
        const response = await root(route, { status }, 200, 'PATCH')
        assert.equal(response.user.telegram, true)
        assert.equal(response.user.status, status)
        assert.equal((await first('/me')).user, null)
        assert.equal((await second('/me')).user, null)
        await first(telegramPath, launch)
        await first(telegramPath, data, 403)
        assert.equal((await first('/me')).user, null)
        assert.equal((await sessions(user.id)).length, 0)
      }
      await root(route, { status: 'active' }, 200, 'PATCH')
      assert.deepEqual((await first(telegramPath, data)).user, user)
      await root(route, undefined, 200, 'DELETE')
      assert.equal((await first('/me')).user, null)
    },
  )

  await t.test('Telegram sign-in throttles excessive attempts per IP', async () => {
    for (let n = 1; n <= 61; n++) {
      const response = await fetch(telegramUrl + telegramPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin, 'X-Forwarded-For': '192.0.2.42' },
        body: '{"initData":"invalid"}',
      })
      await response.text()
      assert.equal(response.status, n > 60 ? 429 : 401)
    }
  })

  async function chatPlayer(alias: string, name = alias) {
    const request = browser(telegramUrl)
    const credentials = { ...signup(alias), name }
    const { user } = await request('/register', credentials)
    return { request, user, credentials }
  }
  const feed = async (request = anon, path = '/chat'): Promise<ChatMessage[]> =>
    (await request(path)).messages

  await t.test(
    'public chat accepts only validated messages and exposes public player fields',
    async () => {
      assert.deepEqual(await feed(), [])
      await anon('/chat', { text: 'Тест' }, 401)
      await anon('/chat/players?q=Al', undefined, 401)
      const { request, user } = await chatPlayer('ChatPublic')
      for (const invalid of [
        {},
        { text: 123 },
        { text: '  ' },
        { text: '\u200b' },
        { text: 'а\0б' },
        { text: 'я'.repeat(501) },
        { text: 'тест', mentions: null },
        { text: 'тест', mentions: Array(6).fill({ id: user.id, name: user.name }) },
        { text: 'подмена', author: adminUser },
        { text: 'личное', roomCode: 'ABC123' },
      ])
        await request('/chat', invalid, 400)
      await request('/chat/players?q=x&q=y', undefined, 400)
      const text = 'т'.repeat(499) + '🤝'
      const { message } = await request('/chat', { text: '  ' + text + '  ' })
      assert.ok(Date.parse(message.createdAt))
      assert.deepEqual(message, {
        id: message.id,
        text,
        author: { id: user.id, name: user.name, rating: user.rating, avatar: null },
        mentions: [],
        createdAt: message.createdAt,
      })
      assert.deepEqual(await feed(), [message])
    },
  )

  await t.test(
    'mentions use active IDs, handle duplicate names and preserve the selected name after rename',
    async () => {
      const { request } = await chatPlayer('ChatAuthor')
      const first = await chatPlayer('ChatFirst', 'Два Имени')
      const second = await chatPlayer('ChatSecond', 'Два Имени')
      const other = await chatPlayer('ChatThird', 'Игрок Ёж')
      const choices: ChatPlayer[] = (await request('/chat/players?q=' + encodeURIComponent('два им')))
        .players
      assert.deepEqual(choices.map((p) => p.id).sort(), [first.user.id, second.user.id].sort())
      for (const player of choices)
        assert.deepEqual(Object.keys(player).sort(), ['avatar', 'id', 'name', 'rating'])
      const a = { id: first.user.id, name: first.user.name }
      const b = { id: second.user.id, name: second.user.name }
      const c = { id: other.user.id, name: other.user.name }
      const text = '🐱 @Два Имени, привет! @игрок ёж?'
      const auto = (await request('/chat', { text })).message
      assert.deepEqual(auto.mentions, [c])
      const chosen = (await request('/chat', { text, mentions: [b] })).message
      assert.deepEqual(chosen.mentions, [b, c])
      assert.deepEqual(
        findMentions(text, chosen.mentions).map((m) => text.slice(m.start, m.end)),
        ['@Два Имени', '@игрок ёж'],
      )
      const two = (await request('/chat', { text: '@Два Имени @Два Имени', mentions: [b, a] })).message
      assert.deepEqual(two.mentions, [b, a])
      assert.deepEqual(
        (await request('/chat', { text: 'mail@Игрок Ёж, @Игрок Ёжик' })).message.mentions,
        [],
      )
      for (const mentions of [
        [a, b],
        [{ id: adminUser.id, name: a.name }],
        [null],
        [{ id: a.id, name: c.name }],
      ])
        await request('/chat', { text, mentions }, 400)
      await request('/chat', { text: 'без упоминаний', mentions: [a] }, 400)
      const path = '/admin/users/' + first.user.id
      await root(path, { status: 'inactive' }, 200, 'PATCH')
      await request('/chat', { text, mentions: [a] }, 400)
      assert.equal((await request('/chat/players?q=' + encodeURIComponent('два им'))).players.length, 1)
      await second.request('/profile', { name: 'Новое имя' }, 200, 'PATCH')
      assert.deepEqual(
        (await feed()).find((m) => m.id === chosen.id),
        chosen,
      )
      await root('/admin/users/' + b.id, undefined, 200, 'DELETE')
      assert.deepEqual((await feed()).find((m) => m.id === chosen.id)?.mentions, [c])
    },
  )

  await t.test('only both players can use their room chat during and after a game', async () => {
    const host = await chatPlayer('ChatHost')
    const guest = await chatPlayer('ChatGuest')
    const outsider = await chatPlayer('ChatObserver')
    const { room } = await host.request('/rooms', open)
    const route = '/rooms/' + room.code
    const chat = route + '/chat'
    await host.request(chat, undefined, 403)
    await host.request(chat, { text: 'ожидание' }, 403)
    await guest.request(route + '/join', {})
    const text = 'Приватное сообщение @ChatObserver'
    const secret = (await host.request(chat, { text })).message
    assert.deepEqual(secret.mentions, [])
    await guest.request(
      chat,
      { text, mentions: [{ id: outsider.user.id, name: outsider.user.name }] },
      400,
    )
    assert.deepEqual(await feed(guest.request, chat.toLowerCase()), [secret])
    const denyObservers = async () => {
      await anon(chat, undefined, 401)
      await anon(chat, { text }, 401)
      for (const request of [root, outsider.request]) {
        await request(chat, undefined, 403)
        await request(chat, { text }, 403)
      }
      assert.ok(!(await feed()).some((message) => message.id === secret.id || message.text === text))
    }
    await denyObservers()
    await guest.request(route + '/leave', {})
    await denyObservers()
    const answer = (await guest.request(chat, { text: 'Спасибо за партию!' })).message
    assert.deepEqual(
      (await feed(host.request, chat)).map((m) => m.id),
      [secret.id, answer.id],
    )
    const next = (await host.request('/rooms', hidden)).room
    await outsider.request('/rooms/' + next.code + '/join', {})
    const nextPath = '/rooms/' + next.code + '/chat'
    assert.deepEqual(await feed(host.request, nextPath), [])
    await guest.request(nextPath, undefined, 403)
    await outsider.request(chat, undefined, 403)
    await root('/admin/users/' + outsider.user.id, { status: 'blocked' }, 200, 'PATCH')
    await host.request(nextPath, undefined, 403)
    await host.request(nextPath, { text }, 403)
    const sent = (await host.request('/chat', { text: 'Общее сообщение' })).message
    await root('/admin/users/' + host.user.id, undefined, 200, 'DELETE')
    assert.ok(!(await feed()).some((m) => m.id === sent.id))
    assert.deepEqual(
      (await feed(guest.request, chat)).map((m) => m.id),
      [answer.id],
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM chat_messages WHERE author_id=$1', [host.user.id])).rowCount,
      0,
    )
  })

  await t.test(
    'the new sticker pack replaces the preview constraint once and preserves captions',
    async () => {
      const { room } = await alice('/rooms', hidden)
      const path = '/rooms/' + room.code
      const chat = path + '/chat'
      await bob(path + '/join', {})
      // Recreate the column-level CHECK added by the previous development build.
      await pool.query(`ALTER TABLE chat_messages DROP COLUMN sticker;
        ALTER TABLE chat_messages ADD COLUMN sticker text CHECK (
          sticker IS NULL OR (room_code IS NOT NULL AND sticker IN ('wave','hello'))
        )`)
      await pool.query(
        `INSERT INTO chat_messages(author_id, room_code, sticker, text, created_at)
         VALUES ($1,$2,'wave','Старая подпись',now()-interval '4 seconds'),
                ($1,$2,'hello','Привет!',now()-interval '3 seconds')`,
        [room.host.id, room.code],
      )
      await migrate(pool)
      const [retired, kept] = await feed(bob, chat)
      assert.equal(retired.text, 'Старая подпись')
      assert.ok(!('sticker' in retired))
      assert.equal(kept.sticker, 'hello')
      // A partially migrated database can contain both checks at once.
      await pool.query(`ALTER TABLE chat_messages
        ADD CONSTRAINT chat_messages_sticker_check CHECK (sticker IN ('wave','hello'))`)
      await migrate(pool)
      const { message } = await alice(chat, { sticker: 'sixes' })
      assert.equal(message.sticker, 'sixes')
      await migrate(pool)
      assert.deepEqual(await feed(bob, chat), [retired, kept, message])
      await bob(path + '/leave', {})
    },
  )

  await t.test(
    'only room players can send a sticker, with the server supplying its caption',
    async () => {
      const host = await chatPlayer('StickerHost')
      const guest = await chatPlayer('StickerGuest')
      const outsider = await chatPlayer('StickerViewer')
      const { room } = await host.request('/rooms', open)
      const path = '/rooms/' + room.code
      const chat = path + '/chat'
      const hello = { sticker: 'hello' }
      await host.request('/chat', hello, 400)
      await host.request(chat, hello, 403)
      await guest.request(path + '/join', {})
      await anon(chat, hello, 401)
      await outsider.request(path + '/watch')
      await outsider.request(chat, hello, 403)
      for (const invalid of [
        { sticker: 'unknown' },
        { sticker: 'wave' },
        { sticker: 'grin' },
        { sticker: 'constructor' },
        { sticker: '__proto__' },
        { sticker: ' hello' },
        { sticker: null },
        { sticker: ['hello'] },
        { ...hello, text: 'подмена' },
        { ...hello, mentions: [] },
        { ...hello, text: stickers.hello },
        { ...hello, url: 'https://example.org/' },
      ])
        await guest.request(chat, invalid, 400)
      assert.deepEqual(await feed(guest.request, chat), [])
      const { message } = await host.request(chat, hello)
      assert.equal(message.text, stickers.hello)
      assert.deepEqual(await feed(guest.request, chat), [message])
      await outsider.request(chat, undefined, 403)
      assert.ok((await feed()).every((m) => !('sticker' in m)))
      for (const args of [
        [null, 'hello'],
        [room.code, 'wave'],
        [room.code, 'grin'],
        [room.code, 'unknown'],
      ]) {
        await assert.rejects(
          pool.query(
            'INSERT INTO chat_messages(author_id, room_code, sticker, text) VALUES ($1,$2,$3,$4)',
            [host.user.id, ...args, 'Привет!'],
          ),
          { code: '23514' },
        )
      }
      await guest.request(path + '/leave', {})
    },
  )

  await t.test(
    'the single sticker pack has exactly twenty supported IDs in the supplied order',
    async () => {
      const ids = [
        'hello',
        'calm',
        'laugh',
        'sixes',
        'whistle',
        'smile',
        'wink',
        'cheer',
        'bravo',
        'flowers',
        'tease',
        'cool',
        'kiss',
        'sly',
        'worried',
        'point',
        'hmm',
        'facepalm',
        'dislike',
        'meme',
      ]
      assert.deepEqual(Object.keys(stickers), ids)
      // Keep these two extra signups independent of the existing login rate-limit tests.
      const stickerServer = await startTelegramServer()
      const host = browser(stickerServer)
      const guest = browser(stickerServer)
      await host('/register', signup('PackHost'))
      await guest('/register', signup('PackGuest'))
      const path = '/rooms/' + (await host('/rooms', hidden)).room.code
      const chat = path + '/chat'
      await guest(path + '/join', {})
      for (const [i, [sticker, text]] of Object.entries(stickers).entries()) {
        const [sender, recipient] = i % 2 ? [host, guest] : [guest, host]
        const { message } = await sender(chat, { sticker })
        assert.equal(message.sticker, sticker)
        assert.equal(message.text, text)
        assert.deepEqual(message.mentions, [])
        assert.deepEqual((await feed(recipient, chat)).at(-1), message)
        // Simulate the cooldown elapsing in the disposable test database.
        await pool.query(
          "UPDATE chat_messages SET created_at=created_at-interval '3 seconds' WHERE id=$1",
          [message.id],
        )
      }
      assert.deepEqual(
        (await feed(guest, chat)).map((m) => m.sticker),
        ids,
      )
      await guest(path + '/leave', {})
    },
  )

  await t.test('sticker cooldown follows the sender across devices without delaying text', async () => {
    const host = await chatPlayer('StickerLimit')
    const { request: guest } = await chatPlayer('StickerPartner')
    const device = browser(telegramUrl)
    await device('/login', host.credentials)
    const path = '/rooms/' + (await host.request('/rooms', hidden)).room.code
    const chat = path + '/chat'
    await guest(path + '/join', {})
    const attempts = await Promise.all(
      [host.request, device].map((request) => request(chat, { sticker: 'hello' }, [200, 429])),
    )
    assert.equal(attempts.filter(({ message }) => message).length, 1)
    for (let i = 0; i < 12; i++) await device(chat, { sticker: 'meme' }, 429)
    const { message: text } = await host.request(chat, { text: stickers.hello })
    assert.ok(!('sticker' in text))
    const { message: reply } = await guest(chat, { sticker: 'bravo' })
    assert.deepEqual(await feed(device, chat), [attempts.find((r) => r.message).message, text, reply])
    await guest(path + '/leave', {})
    const next = '/rooms/' + (await host.request('/rooms', open)).room.code
    await guest(next + '/join', {})
    await host.request(next + '/chat', { sticker: 'laugh' }, 429)
    // Only the accepted sticker and the first text count toward the 12-message limit.
    for (let i = 0; i < 10; i++) await device(next + '/chat', { text: 'Ход' })
    await host.request(next + '/chat', { text: 'Лишнее' }, 429)
    await guest(next + '/leave', {})
  })

  await t.test(
    'chat retention and pagination isolate both feeds, expire before cleanup, and cascade mentions',
    async () => {
      const sender = await chatPlayer('ChatHistory')
      const partner = await chatPlayer('ChatPartner')
      const { room } = await sender.request('/rooms', hidden)
      const chat = '/rooms/' + room.code + '/chat'
      await partner.request('/rooms/' + room.code + '/join', {})
      const old = (await sender.request('/chat', { text: '@ChatPartner, привет' })).message
      const oldRoom = (await sender.request(chat, { text: 'старое' })).message
      await pool.query(
        "UPDATE chat_messages SET created_at=now()-interval '30 days' WHERE id=ANY($1::uuid[])",
        [[old.id, oldRoom.id]],
      )
      assert.ok(!(await feed()).some((m) => m.id === old.id))
      assert.deepEqual(await feed(partner.request, chat), [])
      const countLinks = async () =>
        (await pool.query('SELECT 1 FROM chat_mentions WHERE message_id=$1', [old.id])).rowCount
      assert.equal(await countLinks(), 1)
      await purgeChat(pool)
      assert.equal(await countLinks(), 0)
      assert.equal(
        (
          await pool.query('SELECT 1 FROM chat_messages WHERE id=ANY($1::uuid[])', [
            [old.id, oldRoom.id],
          ])
        ).rowCount,
        0,
      )
      for (const code of [null, room.code]) {
        const label = code ? 'private ' : 'public '
        await pool.query(
          `INSERT INTO chat_messages(author_id, room_code, text, created_at)
        SELECT $1,$2,$3::text || n, now()-(66-n)*interval '1 microsecond' FROM generate_series(1,65) n`,
          [sender.user.id, code, label],
        )
        const recent = code ? await feed(partner.request, chat) : await feed()
        assert.deepEqual(
          recent.map((m) => m.text),
          Array.from({ length: 60 }, (_, i) => label + (i + 6)),
        )
      }
      await partner.request('/rooms/' + room.code + '/leave', {})
    },
  )

  await t.test('chat rate limit follows an account across sessions', async () => {
    const first = await chatPlayer('ChatLimit')
    const device = browser(telegramUrl)
    await device('/login', first.credentials)
    for (let i = 0; i < 12; i++) await (i % 2 ? device : first.request)('/chat', { text: 'тест' })
    await device('/chat', { text: 'лишнее' }, 429)
    await first.request('/chat', { text: 'лишнее' }, 429)
    assert.equal((await feed(first.request)).length, 60)
  })

  await t.test(
    'spectators see only live public games and cannot acknowledge a timeout for either player',
    async () => {
      const host = await chatPlayer('WatchHost')
      const guest = await chatPlayer('WatchGuest')
      await anon('/watch?page=-1', undefined, 400)
      const { room } = await host.request('/rooms', { ...open, mode: 'timed', seconds: 15 })
      const path = '/rooms/' + room.code
      const watching = path + '/watch'
      const listed = async () => (await anon('/watch')).rooms.find((r: Room) => r.code === room.code)
      await anon(watching, undefined, 404)
      assert.equal(await listed(), undefined)
      const joined = (await guest.request(path + '/join', {})).room
      const live = await listed()
      assert.equal(live.host.name, 'WatchHost')
      assert.equal(live.guest.name, 'WatchGuest')
      assert.equal(live.board, undefined)
      samePosition((await anon(watching)).room, spectatorView(joined))
      await anon(path, undefined, 401)
      await root(path + '/move', { cell: 1, moves: 0 }, 403)
      await root(path + '/leave', {}, 403)
      await host.request(path + '/move', { cell: 1, moves: 0 })
      assert.equal((await anon(watching)).room.moves, 1)
      await elapse(room.code, 16_000)
      await expireRooms(pool)
      const result = (await anon(watching)).room
      assert.equal(result.winner, 'white')
      assert.equal(result.reason, 'timeout')
      assert.equal(await listed(), undefined)
      assert.equal((await host.request('/me')).room.code, room.code)
      assert.equal((await guest.request('/me')).room.code, room.code)
      await pool.query("UPDATE rooms SET finished_at=now()-interval '11 minutes' WHERE code=$1", [
        room.code,
      ])
      await anon(watching, undefined, 404)
      assert.equal((await guest.request(path)).room.winner, 'white')
      const hiddenRoom = (await guest.request('/rooms', hidden)).room
      const privatePath = '/rooms/' + hiddenRoom.code
      await host.request(privatePath + '/join', {})
      await anon(privatePath + '/watch', undefined, 404)
      await guest.request(privatePath + '/leave', {})
      await anon(privatePath + '/watch', undefined, 404)
    },
  )

  async function rematchRoom(name: string, options: object = open) {
    const { request: host } = await chatPlayer(name + 'Host')
    const { request: guest } = await chatPlayer(name + 'Guest')
    const { room } = await host('/rooms', options)
    const path = '/rooms/' + room.code
    return { host, guest, path, rematch: path + '/rematch', code: room.code }
  }

  const offer = { action: 'offer', round: 1 }
  await t.test('only the two players can manage an offer after a completed game', async () => {
    const { host, guest, path, rematch } = await rematchRoom('Offer')
    await host(rematch, offer, 409)
    await guest(path + '/join', {})
    await guest(rematch, offer, 409)
    const ended: Room = (await guest(path + '/leave', { round: 1 })).room
    assert.equal(ended.round, 1)
    assert.equal(ended.canRematch, true)
    await anon(rematch, offer, 401)
    await root(rematch, offer, 403)
    for (const body of [{ action: 'offer' }, { ...offer, round: '1' }, { ...offer, action: 'play' }])
      await host(rematch, body, 400)
    const offered: Room = (await host(rematch, offer)).room
    assert.ok(offered.rematch)
    assert.equal(offered.rematch.by, ended.host.id)
    const lifetime = offered.rematch.expiresAt - offered.serverNow
    assert.ok(lifetime > 110_000 && lifetime <= 120_000)
    await migrate(pool)
    for (const request of [host, guest]) samePosition((await request('/me')).room, offered)
    samePosition((await anon(path + '/watch')).room, spectatorView(offered))
    const reply = { round: 1, offerId: offered.rematch.id }
    const accept = { ...reply, action: 'accept' }
    await root(rematch, accept, 403)
    await host(rematch, accept, 403)
    await host(rematch, { ...reply, action: 'decline' }, 403)
    await guest(rematch, { ...reply, action: 'cancel' }, 403)
    await host(rematch, offer, 409)
    await guest(rematch, offer, 409)
    samePosition((await guest(rematch, { ...reply, action: 'decline' })).room, ended)
    assert.equal((await host('/me')).room, null)
    await guest(rematch, accept, 409)

    const next = (await host(rematch, offer)).room.rematch
    assert.notEqual(next.id, reply.offerId)
    await guest(rematch, accept, 409)
    await guest(rematch, { action: 'accept', round: 1 }, 409)
    samePosition((await host(rematch, { action: 'cancel', round: 1, offerId: next.id })).room, ended)
    assert.equal((await guest('/me')).room, null)
  })

  await t.test('concurrent accepts swap colours once and preserve the result and chat', async () => {
    const { host, guest, path, rematch, code } = await rematchRoom('Replay', {
      ...hidden,
      mode: 'blitz',
      seconds: 60,
    })
    const opening: Room = (await guest(path + '/join', {})).room
    await elapse(code, 5000)
    for (const [moves, cell] of [0, 24, 1, 24, 2, 24, 3].entries())
      await (moves % 2 ? host : guest)(path + '/move', { round: 1, moves, cell })
    const first: Room = (await host(path)).room
    assert.equal(first.reason, 'line')
    assert.equal(first.hostDelta, -16)
    const fields = `round,host_color,board,moves,last_cell,line,winner,reason,host_delta,clock,
                    created_at,finished_at`
    const prior = await pool.query(`SELECT ${fields} FROM rooms WHERE code=$1`, [code])
    const { message } = await guest(path + '/chat', { text: 'Ещё партию?' })
    const { message: sticker } = await guest(path + '/chat', { sticker: 'cheer' })
    const { id: offerId } = (await guest(rematch, offer)).room.rematch
    const accept = { action: 'accept', round: 1, offerId }
    const attempts = await Promise.all([0, 1].map(() => host(rematch, accept, [200, 409])))
    assert.equal(attempts.filter((result) => result.error).length, 1)
    const next: Room = attempts.find((result) => result.room).room
    assert.ok(next.clock.startedAt && next.clock.startedAt >= first.serverNow)
    samePosition(next, {
      ...opening,
      round: 2,
      host: first.host,
      guest: first.guest,
      hostColor: 'white',
      createdAt: next.createdAt,
      clock: { white: 60_000, black: 60_000, startedAt: next.clock.startedAt },
    })
    samePosition((await guest('/me')).room, next)
    const history = await pool.query(`SELECT ${fields} FROM room_rounds WHERE code=$1`, [code])
    assert.deepEqual(history.rows, prior.rows)
    const { message: reply } = await host(path + '/chat', { sticker: 'bravo' })
    assert.deepEqual(await feed(host, path + '/chat'), [message, sticker, reply])
    await root(path + '/chat', undefined, 403)
    await anon(path + '/watch', undefined, 404)

    // Move counts and status match again, so only the round distinguishes stale requests.
    for (const round of [1, undefined]) {
      await host(path + '/move', { round, moves: 0, cell: 12 }, 409)
      await guest(path + '/leave', { round, status: 'playing' }, 409)
    }
    samePosition((await host(path)).room, next)
    await host(path + '/move', { round: 2, moves: 0, cell: 12 })
    const second: Room = (await guest(path + '/leave', { round: 2 })).room
    assert.equal(second.host.wins, 1)
    assert.equal(second.host.losses, 1)
    assert.equal(second.hostDelta, 17)
    assert.equal(second.host.rating, first.host.rating + second.hostDelta)
    assert.equal(second.guest?.rating, first.guest!.rating - second.hostDelta)
    await host(rematch, offer, 409)
    samePosition((await guest(path)).room, second)

    const again = (await host(rematch, { action: 'offer', round: 2 })).room.rematch
    const third = (await guest(rematch, { action: 'accept', round: 2, offerId: again.id })).room
    assert.equal(third.round, 3)
    assert.equal(third.hostColor, opening.hostColor)
    assert.deepEqual(third.host, second.host)
    await guest(path + '/move', { round: 1, moves: 0, cell: 0 }, 409)
    await host(path + '/leave', { round: 3 })
  })

  await t.test('a rematch after timeout resets both clocks and clears pending results', async () => {
    const { host, guest, path, rematch, code } = await rematchRoom('Timeout', {
      ...open,
      mode: 'timed',
      seconds: 15,
    })
    await guest(path + '/join', {})
    await elapse(code, 16_000)
    await expireRooms(pool)
    const { room } = await host(rematch, offer)
    assert.equal(room.reason, 'timeout')
    const accept = { action: 'accept', round: 1, offerId: room.rematch.id }
    const next: Room = (await guest(rematch, accept)).room
    assert.equal(next.hostColor, 'black')
    assert.equal(next.round, 2)
    assert.ok(next.clock.startedAt && next.clock.startedAt >= room.serverNow)
    assert.deepEqual(next.clock, { white: 15_000, black: 15_000, startedAt: next.clock.startedAt })
    samePosition((await anon(path + '/watch')).room, spectatorView(next))
    await guest(path + '/leave', { round: 2 })
    for (const request of [host, guest]) assert.equal((await request('/me')).room, null)
  })

  await t.test('offers expire and starting another game closes the old room to rematches', async () => {
    const { host, guest, path, rematch, code } = await rematchRoom('Unavailable')
    await guest(path + '/join', {})
    const ended = (await host(path + '/leave', { round: 1 })).room
    const invite = async () => ({
      action: 'accept',
      round: 1,
      offerId: (await host(rematch, offer)).room.rematch.id,
    })
    const expired = await invite()
    await pool.query("UPDATE rooms SET rematch_expires_at=now()-interval '1 second' WHERE code=$1", [
      code,
    ])
    assert.equal((await guest('/me')).room, null)
    await guest(rematch, expired, 409)
    samePosition((await host(path)).room, ended)

    const busy = await invite()
    const other = (await host('/rooms', hidden)).room
    await guest(rematch, busy, 409)
    await guest(rematch, offer, 409)
    await host('/rooms/' + other.code + '/leave', { round: 1 })
    await guest(rematch, busy, 409)
    await guest(rematch, offer, 409)
    samePosition((await guest(path)).room, { ...ended, canRematch: false })
  })

  await t.test('blocking the sender invalidates an outstanding rematch', async () => {
    const { host, guest, path, rematch } = await rematchRoom('Blocked')
    await guest(path + '/join', {})
    const ended = (await host(path + '/leave', { round: 1 })).room
    const { id: offerId } = (await host(rematch, offer)).room.rematch
    await root('/admin/users/' + ended.host.id, { status: 'blocked' }, 200, 'PATCH')
    await guest(rematch, { action: 'accept', round: 1, offerId }, 409)
    await guest(rematch, offer, 409)
    samePosition((await guest(path)).room, { ...ended, canRematch: false })
  })

  const cups = '/tournaments'
  const settings = { name: 'Кубок друзей', size: 4, mode: 'blitz', seconds: 180 }
  const cupServer = await startTelegramServer()
  const clients = new Map<string, ReturnType<typeof browser>>()
  let cupIdentity = 7_000_000_000
  async function entrants(n: number) {
    return Promise.all(
      Array.from({ length: n }, async () => {
        const request = browser(cupServer)
        const id = cupIdentity++
        const { user } = await request(telegramPath, telegramLaunch({ id, first_name: 'Игрок ' + id }))
        clients.set(user.id, request)
        return request
      }),
    )
  }
  const readCup = async (path: string): Promise<Tournament> => (await anon(path)).tournament
  const listedCup = async (code: string) =>
    (await anon(cups)).tournaments.find((cup: TournamentSummary) => cup.code === code)
  const watch = async (code: string): Promise<Room> => (await anon('/rooms/' + code + '/watch')).room

  async function startCup(roster: ReturnType<typeof browser>[], format?: Tournament['format']) {
    const [owner, ...others] = roster
    const size = roster.length
    const { tournament } = await owner(cups, { ...settings, size, mode: 'timed', seconds: 15, format })
    const path = cups + '/' + tournament.code
    await Promise.all(others.map((request) => request(path + '/join', {})))
    const cup = await readCup(path)
    assert.equal(cup.status, 'playing')
    assert.equal(cup.count, size)
    assert.equal(cup.format, format ?? 'classic')
    function player(entryId: string | null) {
      const userId = cup.entries.find((entry) => entry.id === entryId)?.userId
      assert.ok(userId)
      return clients.get(userId)!
    }
    return { cup, path, player }
  }

  await t.test(
    'tournament registration validates settings, entry permissions and availability',
    async () => {
      const [owner, guest, rival] = await entrants(3)
      await anon(cups, settings, 401)
      await anon(cups + '/bad', undefined, 400)
      await anon(cups + '/ABC123', undefined, 404)
      for (const invalid of [
        { name: ' ' },
        { name: '🏆' },
        { name: 'Кубок\u0000' },
        { name: 'я'.repeat(49) },
        { name: 9 },
        { size: 2 },
        { size: 17 },
        { size: 3.5 },
        { size: '4' },
        { format: null },
        { format: 'invalid' },
        { mode: 'classic', seconds: 0 },
        { seconds: 12 },
      ])
        await owner(cups, { ...settings, ...invalid }, 400)
      const cup: Tournament = (await owner(cups, { ...settings, name: '  Кубок друзей  ' })).tournament
      const path = cups + '/' + cup.code
      assert.match(cup.code, /^[A-Z0-9]{6}$/)
      assert.equal(cup.status, 'waiting')
      assert.equal(cup.format, 'classic')
      assert.equal(cup.name, settings.name)
      assert.equal(cup.ownerId, (await owner('/me')).user.id)
      assert.equal(cup.entries.length, 1)
      assert.equal(cup.entries[0].userId, cup.ownerId)
      assert.equal(cup.matches.length, 0)
      assert.deepEqual(await readCup(path.toLowerCase()), cup)
      assert.equal((await listedCup(cup.code)).count, 1)
      assert.doesNotMatch(JSON.stringify(cup), /email|telegram|admin|sessions/i)
      for (const action of ['join', 'cancel', 'leave']) await anon(path + '/' + action, {}, 401)
      await owner(path + '/join', {}, 409)
      await owner(cups, settings, 409)
      await owner('/rooms', open, 409)
      const lobby = (await rival('/rooms', hidden)).room
      await rival(path + '/join', {}, 409)
      await owner('/rooms/' + lobby.code + '/join', {}, 409)
      await rival('/rooms/' + lobby.code + '/leave', {})
      await guest(path + '/join', {})
      assert.equal((await guest('/me')).tournament, cup.code)
      await guest(path + '/cancel', {}, 403)
      await guest(path + '/leave', {})
      assert.equal((await readCup(path)).count, 1)
      assert.ok(!(await guest('/me')).tournament)
      await guest(path + '/join', {})
      await owner(path + '/cancel', {})
      assert.equal((await readCup(path)).status, 'cancelled')
      assert.ok(!(await guest('/me')).tournament)
      assert.equal(await listedCup(cup.code), undefined)
      await rival(path + '/join', {}, 409)
    },
  )

  await t.test('sign-up expiry frees all players and prevents late joins', async () => {
    const [owner, guest, late] = await entrants(3)
    const { tournament } = await owner(cups, settings)
    const path = cups + '/' + tournament.code
    await guest(path + '/join', {})
    await pool.query("UPDATE tournaments SET created_at=now()-interval '61 minutes' WHERE code=$1", [
      tournament.code,
    ])
    await expireRooms(pool)
    assert.equal((await readCup(path)).status, 'cancelled')
    assert.equal(await listedCup(tournament.code), undefined)
    await late(path + '/join', {}, 409)
    assert.ok(!(await owner('/me')).tournament)
    assert.ok(!(await guest('/me')).tournament)
    const { room } = await guest('/rooms', open)
    await guest('/rooms/' + room.code + '/leave', {})
  })

  await t.test('joining from two tabs reserves one seat and invalidates old rematches', async () => {
    const [left, right, player, previous] = await entrants(4)
    const { room } = await player('/rooms', open)
    const route = '/rooms/' + room.code
    await previous(route + '/join', {})
    await previous(route + '/leave', {})
    const { id: offerId } = (await previous(route + '/rematch', offer)).room.rematch
    const paths = await Promise.all(
      [left, right].map(async (owner) => cups + '/' + (await owner(cups, settings)).tournament.code),
    )
    const joined = await Promise.all(paths.map((p) => player(p + '/join', {}, [200, 409])))
    assert.equal(joined.filter((r) => r.error).length, 1)
    assert.equal((await player('/me')).tournament, joined.find((r) => r.tournament).tournament.code)
    await player(route + '/rematch', { action: 'accept', offerId, round: 1 }, 409)
    await left(paths[0] + '/cancel', {})
    await right(paths[1] + '/cancel', {})
    await previous(route + '/rematch', offer, 409)
  })

  await t.test(
    'only one player can claim the last place, a draw starts a new game with colours reversed',
    async () => {
      const [owner, second, ...last] = await entrants(4)
      const { tournament } = await owner(cups, { ...settings, size: 3 })
      const path = cups + '/' + tournament.code
      await second(path + '/join', {})
      const results = await Promise.all(last.map((join) => join(path + '/join', {}, [200, 409])))
      assert.equal(results.filter((r) => r.error).length, 1)
      const cup = await readCup(path)
      assert.equal(cup.count, 3)
      assert.equal(cup.matches.length, 3)
      const bye = cup.matches.find((m) => m.status === 'bye')!
      assert.ok(bye.winner && !bye.room)
      const code = cup.matches.find((m) => m.status === 'playing')!.room!
      const game = await watch(code)
      assert.equal(game.tournament, cup.code)
      assert.equal(game.mode, 'blitz')
      assert.equal(game.seconds, settings.seconds)
      const players = [clients.get(game.host.id)!, clients.get(game.guest!.id)!]
      if (game.hostColor === 'black') players.reverse()
      for (const [moves, cell] of drawSequence.entries()) {
        await players[moves % 2]('/rooms/' + code + '/move', { moves, cell })
      }
      assert.equal((await watch(code)).winner, 'draw')
      const replay = (await readCup(path)).matches.find((m) => m.status === 'playing')!.room!
      assert.notEqual(replay, code)
      const next = await watch(replay)
      assert.equal(next.moves, 0)
      assert.equal(
        (next.hostColor === 'black' ? next.host : next.guest)?.id,
        (await players[0]('/me')).user.id,
      )
      assert.equal((await players[1]('/me')).room.code, replay)
      await players[0]('/rooms/' + replay + '/leave', {})
      const final = (await readCup(path)).matches.find((m) => m.stage === 2)!
      assert.ok([final.a, final.b].includes(bye.winner))
      await players[1]('/rooms/' + final.room + '/leave', {})
      assert.equal((await readCup(path)).matches.find((m) => m.stage === 2)?.winner, bye.winner)
    },
  )

  await t.test(
    'semifinalists can watch the other game, timed wins advance to a single rated final',
    async () => {
      const { cup, path, player } = await startCup(await entrants(4))
      const [left, right] = cup.matches.filter((m) => m.status === 'playing')
      const winner = player(left.a),
        loser = player(left.b)
      const leftRoute = '/rooms/' + left.room
      const rightRoute = '/rooms/' + right.room
      const game = await watch(right.room!)
      const { message } = await player(right.a)(rightRoute + '/chat', { sticker: 'hmm' })
      assert.deepEqual(await feed(player(right.b), rightRoute + '/chat'), [message])
      assert.ok(game.clock.startedAt! - game.serverNow > 10_000)
      assert.equal(game.mode, 'timed')
      assert.equal(game.seconds, 15)
      assert.equal((await winner('/me')).room.code, left.room)
      await winner(path + '/leave', {}, 409)
      const attempts = await Promise.all([1, 2].map(() => loser(leftRoute + '/leave', {}, [200, 409])))
      assert.equal(attempts.filter((r) => r.error).length, 1)
      assert.equal(attempts.find((r) => r.room).room.canRematch, false)
      await winner(leftRoute + '/rematch', offer, 409)
      assert.equal((await readCup(path)).entries.find((entry) => entry.id === left.b)?.out, true)
      assert.ok(!(await loser('/me')).tournament)
      const pending = await winner('/me')
      assert.equal(pending.room, null)
      assert.equal(pending.tournament, cup.code)
      assert.equal(pending.user.rating, 1216)
      await winner('/rooms', open, 409)
      for (const spectator of [winner, loser]) {
        samePosition((await spectator(rightRoute + '/watch')).room, game)
        await spectator(rightRoute + '/chat', undefined, 403)
        await spectator(rightRoute + '/chat', { sticker: 'sixes' }, 403)
        await spectator(rightRoute + '/move', { cell: 4, moves: 0 }, 403)
      }
      await elapse(right.room!, 31_000)
      await expireRooms(pool)
      assert.equal((await watch(right.room!)).reason, 'timeout')
      const other = clients.get((game.hostColor === 'black' ? game.host : game.guest!).id)!
      const final = (await readCup(path)).matches.find((m) => m.stage === 2)!
      assert.equal(final.status, 'playing')
      assert.equal((await other('/me')).room.code, final.room)
      assert.equal((await winner('/me')).room.code, final.room)
      const finalGame = await watch(final.room!)
      const white = clients.get(
        (finalGame.hostColor === 'white' ? finalGame.host : finalGame.guest!).id,
      )!
      const black = white === winner ? other : winner
      for (const [moves, cell] of [0, 24, 1, 24, 2, 24, 3].entries()) {
        await (moves % 2 ? black : white)('/rooms/' + final.room + '/move', { moves, cell })
      }
      const ended = await readCup(path)
      const champion = await white('/me')
      assert.equal(ended.status, 'finished')
      assert.equal(ended.champion, champion.user.name)
      assert.equal((await listedCup(cup.code)).champion, ended.champion)
      assert.equal(champion.user.wins, 2)
      assert.equal(champion.user.rating, 1232)
      assert.ok(!champion.tournament)
      assert.equal(ended.entries.filter((entry) => entry.out).length, 3)
      assert.equal(
        ended.entries.reduce((sum, entry) => sum + entry.rating, 0),
        4800,
      )
    },
  )

  await t.test(
    'withdrawing between rounds advances the next opponent without a fictitious game',
    async () => {
      const { cup, path, player } = await startCup(await entrants(4))
      const [first, second] = cup.matches.filter((m) => m.status === 'playing')
      await player(first.b)('/rooms/' + first.room + '/leave', {})
      const departed = player(first.a)
      await departed(path + '/leave', {})
      assert.ok(!(await departed('/me')).tournament)
      await player(second.b)('/rooms/' + second.room + '/leave', {})
      const ended = await readCup(path)
      assert.equal(ended.status, 'finished')
      const final = ended.matches.find((m) => m.stage === 2)!
      assert.equal(final.status, 'bye')
      assert.equal(final.room, null)
      assert.equal(final.winner, second.a)
      assert.equal((await player(second.a)('/me')).user.wins, 1)
    },
  )

  await t.test(
    'moderation gives a walkover without Elo and removing a waiting organizer releases entrants',
    async () => {
      const { cup, path, player } = await startCup(await entrants(3))
      const game = cup.matches.find((m) => m.status === 'playing')!
      const blocked = (await player(game.b)('/me')).user.id
      await root('/admin/users/' + blocked, { status: 'blocked' }, 200, 'PATCH')
      const bracket = await readCup(path)
      const win = bracket.matches.find((m) => m.stage === 1 && m.slot === game.slot)!
      assert.equal(win.status, 'bye')
      assert.equal(win.winner, game.a)
      const finalist = await player(game.a)('/me')
      assert.equal(finalist.user.rating, 1200)
      assert.equal(finalist.room.code, bracket.matches.find((m) => m.stage === 2)?.room)
      await player(game.a)('/rooms/' + finalist.room.code + '/leave', {})

      const [owner, guest] = await entrants(2)
      const { tournament } = await owner(cups, settings)
      const lobby = cups + '/' + tournament.code
      await guest(lobby + '/join', {})
      await root('/admin/users/' + tournament.ownerId, undefined, 200, 'DELETE')
      assert.equal((await readCup(lobby)).status, 'cancelled')
      assert.ok(!(await guest('/me')).tournament)
    },
  )

  await t.test(
    'simultaneous finishes advance each slot once for every bracket size from 3 to 16',
    async () => {
      const roster = await entrants(16)
      for (let size = 3; size <= roster.length; size++) {
        const { cup, path, player } = await startCup(roster.slice(0, size))
        const capacity = 2 ** Math.ceil(Math.log2(size))
        assert.equal(cup.matches.length, capacity - 1)
        assert.equal(cup.matches.filter((m) => m.status === 'bye').length, capacity - size)
        const rooms = new Set<string>()
        let bracket = cup
        // Byes can start a game in a later round before every earlier one has finished.
        for (let step = 0; step < Math.log2(capacity); step++) {
          const live = bracket.matches.filter((m) => m.status === 'playing')
          assert.ok(live.length)
          assert.equal(new Set(live.flatMap((m) => [m.a, m.b])).size, live.length * 2)
          await Promise.all(
            live.map((m) => {
              rooms.add(m.room!)
              return player(m.b)('/rooms/' + m.room + '/leave', {})
            }),
          )
          bracket = await readCup(path)
          for (const game of live) {
            assert.equal(bracket.matches.find((m) => m.room === game.room)?.winner, game.a)
          }
        }
        assert.equal(bracket.status, 'finished')
        for (const match of bracket.matches.filter((m) => m.stage > 1)) {
          const prev = bracket.matches.filter((m) => m.stage === match.stage - 1)
          assert.equal(match.a, prev[2 * match.slot].winner)
          assert.equal(match.b, prev[2 * match.slot + 1].winner)
        }
        assert.equal(rooms.size, size - 1)
        const stored = await pool.query('SELECT code FROM rooms WHERE tournament_code=$1', [cup.code])
        assert.equal(stored.rowCount, size - 1)
        assert.equal(bracket.entries.filter((entry) => !entry.out).length, 1)
      }
    },
  )

  const playoffRoster = await entrants(16)
  await t.test(
    'upgrade preserves live classic brackets and backfills decided legacy finalists',
    async () => {
      const { cup, path, player } = await startCup(playoffRoster.slice(0, 3), 'classic')
      const past = (await anon(cups)).tournaments.find(
        (t: TournamentSummary) => t.status === 'finished',
      )!
      // Mimic a release before match sources and individual places were stored.
      await pool.query(
        `UPDATE tournaments t SET matches=(
      SELECT jsonb_agg(m.value - ARRAY['kind','sources','winPlace','lossPlace'] ORDER BY m.ordinality)
      FROM jsonb_array_elements(t.matches) WITH ORDINALITY m) WHERE code=$1`,
        [cup.code],
      )
      await pool.query(
        'ALTER TABLE tournaments DROP COLUMN format, DROP COLUMN rated; ALTER TABLE tournament_entries DROP COLUMN place',
      )
      await migrate(pool)
      await migrate(pool)
      const restored = await readCup(cups + '/' + past.code)
      assert.equal(restored.format, 'classic')
      assert.equal(restored.rated, true)
      assert.equal(restored.entries.find((e) => e.place === 1)?.name, past.champion)
      assert.equal(restored.champion, past.champion)
      const live = cup.matches.find((m) => m.status === 'playing')!
      await player(live.b)('/rooms/' + live.room + '/leave', {})
      const final = (await readCup(path)).matches.at(-1)!
      assert.equal(final.status, 'playing')
      await player(final.a)('/rooms/' + final.room + '/leave', {})
      const ended = await readCup(path)
      assert.equal(ended.status, 'finished')
      assert.equal(ended.format, 'classic')
      assert.equal(ended.entries.find((e) => e.place === 1)?.id, final.b)
      assert.equal(ended.entries.find((e) => e.place === 2)?.id, final.a)
    },
  )

  await t.test(
    'placement playoffs decide every rank exactly once for 3 through 16 players',
    async () => {
      const placementGames = [0, 0, 1, 2, 4, 5, 7, 9, 12]
      for (let size = 3; size <= 16; size++) {
        const { cup, path, player } = await startCup(playoffRoster.slice(0, size), 'places')
        assert.equal((await listedCup(cup.code)).format, 'places')
        const capacity = 2 ** Math.ceil(Math.log2(size))
        let t = cup
        const ranks = new Map<string, number>()
        const games = new Set<string>()
        for (let step = 0; step < 10 && t.status === 'playing'; step++) {
          const live = t.matches.filter((m) => m.status === 'playing')
          assert.ok(live.length)
          const ids = live.flatMap((m) => [m.a!, m.b!])
          assert.equal(new Set(ids).size, ids.length)
          assert.ok(ids.every((id) => !ranks.has(id)))
          await Promise.all(
            live.map((m, i) => {
              assert.ok(m.room && !games.has(m.room))
              games.add(m.room)
              return player((step + i) % 2 === 0 ? m.a : m.b)('/rooms/' + m.room + '/leave', {})
            }),
          )
          t = await readCup(path)
          for (const entry of t.entries) {
            if (ranks.has(entry.id)) assert.equal(entry.place, ranks.get(entry.id))
            assert.equal(entry.out, entry.place !== null)
            if (entry.place) ranks.set(entry.id, entry.place)
          }
        }
        assert.equal(t.status, 'finished')
        assert.deepEqual(
          [...ranks.values()].sort((a, b) => a - b),
          Array.from({ length: size }, (_, i) => i + 1),
        )
        assert.equal(t.champion, t.entries.find((e) => e.place === 1)?.name)
        assert.equal((await listedCup(cup.code)).champion, t.champion)
        const semis = t.matches.filter(
          (m) => m.kind === 'main' && m.stage === Math.log2(capacity) - 1 && m.room,
        )
        const gold = t.matches.find((m) => m.kind === 'main' && m.winPlace === 1)!
        const podium = t.matches.find((m) => m.kind === 'podium')
        const silver = t.matches.find((m) => m.kind === 'silver')!
        const loser = (m: Tournament['matches'][number]) => (m.winner === m.a ? m.b : m.a)
        assert.equal(ranks.get(gold.winner!), 1)
        assert.equal(silver.a, loser(gold))
        if (size === 3) {
          assert.equal(podium, undefined)
          assert.equal(silver.b, loser(semis[0]))
        } else {
          assert.ok(podium)
          assert.deepEqual([podium.a, podium.b], semis.map(loser))
          assert.equal(ranks.get(loser(podium)!), 4)
          assert.equal(silver.b, podium.winner)
        }
        assert.equal(ranks.get(silver.winner!), 2)
        assert.equal(ranks.get(loser(silver)!), 3)
        for (const [index, m] of t.matches.entries()) {
          if (m.sources) {
            const inputs = m.sources.map((s) => {
              if (!s) return null
              assert.ok(s.index < index)
              const earlier = t.matches[s.index]
              return s.outcome === 'winner' ? earlier.winner : loser(earlier)
            })
            assert.deepEqual([m.a, m.b], inputs)
          }
          if (m.kind === 'main' && m.room) {
            const placesFrom = 2 ** (Math.log2(capacity) - m.stage)
            if (placesFrom >= 4) {
              const rank = ranks.get(loser(m)!)!
              assert.ok(rank > placesFrom && rank <= 2 * placesFrom)
            }
          }
          if (m.winPlace) assert.equal(ranks.get(m.winner!), m.winPlace)
          if (m.lossPlace) assert.equal(ranks.get(loser(m)!), m.lossPlace)
        }
        const extra =
          placementGames[Math.min(4, Math.max(0, size - 4))] + placementGames[Math.max(0, size - 8)]
        assert.equal(games.size, size - 1 + (size === 3 ? 1 : 2) + extra)
        const saved = await pool.query('SELECT code FROM rooms WHERE tournament_code=$1', [t.code])
        assert.equal(saved.rowCount, games.size)
      }
    },
  )

  await t.test(
    'ranked finalists are released while silver is pending and a draw swaps colours',
    async () => {
      const { cup, path, player } = await startCup(playoffRoster.slice(0, 4), 'places')
      const [first, second] = cup.matches
      await player(first.b)('/rooms/' + first.room + '/leave', {})
      assert.equal((await player(first.b)('/me')).tournament, cup.code)
      await player(first.b)('/rooms', open, 409)
      await player(second.b)('/rooms/' + second.room + '/leave', {})
      const next = await readCup(path)
      const final = next.matches.find((m) => m.winPlace === 1)!
      const podium = next.matches.find((m) => m.kind === 'podium')!
      assert.equal(final.status, 'playing')
      assert.equal(podium.status, 'playing')
      await player(final.b)('/rooms/' + final.room + '/leave', {})
      const waiting = await readCup(path)
      assert.equal(waiting.status, 'playing')
      assert.equal(waiting.champion, (await player(final.a)('/me')).user.name)
      assert.ok(!(await player(final.a)('/me')).tournament)
      const separate = (await player(final.a)('/rooms', open)).room
      await player(podium.b)('/rooms/' + podium.room + '/leave', {})
      assert.ok(!(await player(podium.b)('/me')).tournament)
      const silver = (await readCup(path)).matches.find((m) => m.kind === 'silver')!
      assert.equal((await player(final.b)('/me')).room.code, silver.room)
      assert.equal((await player(podium.a)('/me')).room.code, silver.room)
      const game = await watch(silver.room!)
      const pair = [player(silver.a), player(silver.b)]
      if (game.hostColor === 'black') pair.reverse()
      for (const [moves, cell] of drawSequence.entries()) {
        await pair[moves % 2]('/rooms/' + game.code + '/move', { moves, cell })
      }
      const replay = (await readCup(path)).matches.find((m) => m.kind === 'silver')!
      assert.notEqual(replay.room, silver.room)
      assert.notEqual((await watch(replay.room!)).hostColor, game.hostColor)
      await player(replay.a)('/rooms/' + replay.room + '/leave', {})
      const end = await readCup(path)
      assert.equal(end.status, 'finished')
      assert.equal(end.entries.find((e) => e.place === 2)?.id, replay.b)
      assert.equal((await player(final.a)('/me')).room.code, separate.code)
      await player(final.a)('/rooms/' + separate.code + '/leave', {})
    },
  )

  await t.test(
    'restoring an expired semifinal in places mode immediately opens the next board',
    async () => {
      const { cup, path, player } = await startCup(playoffRoster.slice(0, 3), 'places')
      const semi = cup.matches.find((m) => m.status === 'playing')!
      const game = await watch(semi.room!)
      const black = player(game.hostColor === 'black' ? semi.a : semi.b)
      await elapse(game.code, 31_000)
      const resumed = await black('/me')
      const final = (await readCup(path)).matches.find((m) => m.winPlace === 1)!
      assert.equal(resumed.room.code, final.room)
      assert.equal(resumed.room.status, 'playing')
      await black('/rooms/' + final.room + '/leave', {})
      const silver = (await readCup(path)).matches.find((m) => m.kind === 'silver')!
      await black('/rooms/' + silver.room + '/leave', {})
      assert.equal((await readCup(path)).status, 'finished')
    },
  )

  await t.test('withdrawals and moderation settle places by walkover without extra games', async () => {
    const { cup, path, player } = await startCup(playoffRoster.slice(0, 4), 'places')
    const [first, second] = cup.matches
    await player(first.b)('/rooms/' + first.room + '/leave', {})
    await player(first.a)(path + '/leave', {})
    const target = (await player(second.b)('/me')).user
    await root('/admin/users/' + target.id, undefined, 200, 'DELETE')
    const ended = await readCup(path)
    assert.equal(ended.status, 'finished')
    const places = ended.entries.sort((a, b) => a.place! - b.place!)
    assert.deepEqual(
      places.map((e) => e.place),
      [1, 2, 3, 4],
    )
    assert.deepEqual(
      places.map((e) => e.id),
      [second.a, first.b, first.a, second.b],
    )
    assert.equal(places[3].userId, null)
    assert.equal(ended.matches.filter((m) => m.room).length, 2)
    assert.ok(!(await player(second.a)('/me')).tournament)
  })

  async function linkPair(n: number) {
    const mail = browser(telegramUrl)
    const mini = browser(telegramUrl)
    const registration = signup('LinkMail' + n)
    const credentials = { email: registration.email, password: registration.password }
    const person = { id: 6_000_000_000 + n, first_name: 'LinkTG' + n }
    const proof = telegramLaunch(person)
    const { user: email } = await mail('/register', registration)
    const { user: telegram } = await mini(telegramPath, proof)
    return { mail, mini, credentials, person, proof, email, telegram }
  }

  await t.test('legacy sessions retain their sign-in method when linking is enabled', async () => {
    const { mail, mini, proof, email, telegram } = await linkPair(0)
    await pool.query(`ALTER TABLE sessions DROP COLUMN via_telegram, DROP COLUMN in_mini_app;
      ALTER TABLE users DROP CONSTRAINT users_auth_methods,
      ADD CONSTRAINT users_auth_method CHECK ((telegram_id IS NULL) <> (email IS NULL))`)
    await migrate(pool)
    await migrate(pool)
    assert.deepEqual((await mail('/me')).user, email)
    assert.deepEqual((await mini('/me')).user, telegram)
    await mail('/link/code', proof, 403)
    await mini('/link/code', proof)
  })

  await t.test('linking requires fresh Telegram proof and unexpired challenges', async () => {
    const { mail, mini, credentials, person, proof, email, telegram } = await linkPair(1)
    const { password } = credentials
    const stale = telegramLaunch(person, String(Math.floor(Date.now() / 1000) - 1800))
    await browser(telegramUrl)('/link/code', proof, 401)
    await mail('/link/code', proof, 403)
    await mini('/link/code', stale, 401)
    await mini('/link/code', launch, 403)
    await mini('/link/preview', { ...launch, ...credentials }, 403)
    await mini('/link/preview', { ...proof, ...credentials, password: 'incorrect' }, 401)
    await mail('/link/preview', { password, code: '123', expectedId: email.id }, 400)

    const { code, expiresAt } = await mini('/link/code', proof)
    assert.match(code, /^\d{12}$/)
    assert.ok(Date.parse(expiresAt) > Date.now())
    await mail('/link/preview', { code, password: 'incorrect', expectedId: email.id }, 401)
    const codes = await pool.query(
      "UPDATE account_link_codes SET expires_at=now()-interval '1 second' WHERE user_id=$1 RETURNING digest",
      [telegram.id],
    )
    assert.equal(codes.rowCount, 1)
    assert.notEqual(codes.rows[0].digest, code)
    await mail('/link/preview', { code, password, expectedId: email.id }, 409)

    const preview = await mini('/link/preview', { ...proof, ...credentials })
    assert.ok(Date.parse(preview.expiresAt) > Date.now())
    assert.match(preview.token, /^[0-9a-f]{64}$/)
    const links = await pool.query(
      "UPDATE account_links SET expires_at=now()-interval '1 second' WHERE email_id=$1 RETURNING digest",
      [email.id],
    )
    assert.equal(links.rowCount, 1)
    assert.notEqual(links.rows[0].digest, preview.token)
    await mini('/link/confirm', { token: preview.token, keep: 'telegram' }, 409)
    assert.deepEqual((await mail('/me')).user, email)
    assert.deepEqual((await mini('/me')).user, telegram)
  })

  await t.test(
    'a single-use code binds the choice to one email session and preserves the selected stats',
    async () => {
      const { mail, mini, credentials, proof, email, telegram } = await linkPair(2)
      const other = browser(telegramUrl)
      await other('/login', credentials)
      const { room } = await mail('/rooms', hidden)
      const path = '/rooms/' + room.code
      await mini(path + '/join', {})
      const { room: finished } = await mini(path + '/leave', {})
      const previous = await sessions(email.id)
      const { code } = await mini('/link/code', proof)
      await mail('/link/preview', { code, password: credentials.password, expectedId: telegram.id }, 409)
      const devices = [mail, other]
      const results = await Promise.all(
        devices.map((client) =>
          client(
            '/link/preview',
            { code, password: credentials.password, expectedId: email.id },
            [200, 409],
          ),
        ),
      )
      assert.equal(results.filter((result) => result.error).length, 1)
      const index = results.findIndex((result) => result.token)
      const preview = results[index]
      assert.deepEqual(preview.email, finished.host)
      assert.deepEqual(preview.telegram, finished.guest)
      const { token } = preview
      const confirm = { token, keep: 'email' }
      const active = devices[index]
      const second = devices[1 - index]
      await second('/link/confirm', confirm, 409)
      await active('/link/confirm', { token }, 400)
      await active('/link/confirm', { token, keep: 'both' }, 400)
      const { user } = await active('/link/confirm', confirm)
      assert.deepEqual(user, { ...email, ...finished.host, telegram: true })
      assert.deepEqual((await active('/me')).user, user)
      assert.equal((await second('/me')).user, null)
      assert.equal((await mini('/me')).user, null)
      const current = await sessions(user.id)
      assert.equal(current.length, 1)
      assert.ok(previous.every((s) => s.digest !== current[0].digest))
      assert.equal((await pool.query('SELECT 1 FROM users WHERE id=$1', [telegram.id])).rowCount, 0)
      await active('/link/confirm', confirm, 409)
      assert.deepEqual((await mini(telegramPath, proof)).user, user)
      assert.deepEqual((await second('/login', credentials)).user, user)
    },
  )

  await t.test('linking rechecks pending rooms, changes in Elo and account moderation', async () => {
    const { mail, mini, credentials, proof, email } = await linkPair(3)
    const body = { ...proof, ...credentials }
    const { token } = await mini('/link/preview', body)
    const { tournament } = await mail(cups, settings)
    await mini('/link/confirm', { token, keep: 'email' }, 409)
    await mini('/link/preview', body, 409)
    await mail(cups + '/' + tournament.code + '/cancel', {})
    const { room } = await mail('/rooms', open)
    const path = '/rooms/' + room.code
    await mini('/link/confirm', { token, keep: 'email' }, 409)
    await mini('/link/preview', body, 409)
    await mini(path + '/join', {})
    await mini('/link/preview', body, 409)
    await mail(path + '/leave', {})
    await mini('/link/confirm', { token, keep: 'email' }, 409)
    await root('/admin/users/' + email.id, { status: 'inactive' }, 200, 'PATCH')
    await mini('/link/preview', body, 403)
  })

  await t.test('replacing a code or logging out of Telegram revokes outstanding proofs', async () => {
    const { mail, mini, proof, credentials, email } = await linkPair(5)
    const { password } = credentials
    const old = await mini('/link/code', proof)
    const { code } = await mini('/link/code', proof)
    await mail('/link/preview', { code: old.code, password, expectedId: email.id }, 409)
    const { token } = await mail('/link/preview', { code, password, expectedId: email.id })
    await mini('/logout', {})
    await mail('/link/confirm', { token, keep: 'email' }, 409)
    assert.deepEqual((await mail('/me')).user, email)
  })

  await t.test(
    'concurrent confirmations keep Telegram once and transfer email games, chat and mentions',
    async () => {
      const { mail, mini, credentials, proof, email, telegram } = await linkPair(4)
      const { request: rival } = await chatPlayer('LinkRival')
      const { room: first } = await mini('/rooms', hidden)
      await rival('/rooms/' + first.code + '/join', {})
      const { room: finished } = await mini('/rooms/' + first.code + '/leave', {})
      const body = { ...proof, ...credentials }
      const stale = await mini('/link/preview', body)
      const { room } = await mail('/rooms', hidden)
      const path = '/rooms/' + room.code
      await rival(path + '/join', {})
      const { message } = await mail(path + '/chat', { text: 'Привет!' })
      await rival(path + '/leave', {})
      const { id: offerId } = (await rival(path + '/rematch', offer)).room.rematch
      await mini('/link/confirm', { token: stale.token, keep: 'telegram' }, 409)
      const single = (await rival('/chat', { text: '@' + email.name })).message
      const both = (await rival('/chat', { text: '@' + email.name + ' @' + telegram.name })).message
      assert.equal(both.mentions.length, 2)
      const { token } = await mini('/link/preview', body)
      const results = await Promise.all(
        [0, 1].map(() => mini('/link/confirm', { token, keep: 'telegram' }, [200, 401, 409])),
      )
      assert.equal(results.filter((result) => result.error).length, 1)
      const { user } = results.find((result) => result.user)
      assert.deepEqual(user, { ...telegram, ...finished.host, email: email.email })
      assert.deepEqual((await mini('/me')).user, user)
      assert.equal((await mail('/me')).user, null)
      assert.equal((await sessions(user.id)).length, 1)
      assert.deepEqual((await mail('/login', credentials)).user, user)
      assert.deepEqual((await browser(telegramUrl)(telegramPath, proof)).user, user)
      assert.equal((await mini(path)).room.host.id, user.id)
      await mini(path + '/rematch', { action: 'accept', round: 1, offerId }, 409)
      assert.equal((await rival('/me')).room, null)
      const [saved] = await feed(mail, path + '/chat')
      assert.equal(saved.id, message.id)
      assert.equal(saved.author.id, user.id)
      const messages = await feed()
      assert.deepEqual(messages.find((m) => m.id === single.id)?.mentions, [
        { id: user.id, name: email.name },
      ])
      assert.deepEqual(
        messages.find((m) => m.id === both.id)?.mentions.map((m) => m.id),
        [user.id],
      )
    },
  )

  // Give website login its own IP rate limits, independent of the Telegram sign-in tests.
  const loginUrl = await startTelegramServer()
  const check = telegramPath + '/check'
  const info = telegramPath + '/info'
  const approve = telegramPath + '/approve'
  const cancel = telegramPath + '/cancel'
  async function webLogin(web: ReturnType<typeof browser>, identity: unknown = person) {
    const { requestId, secret, number, expiresAt } = await web(telegramPath + '/start', {})
    const proof = telegramLaunch(identity, undefined, 'login_' + requestId)
    return { request: { requestId, secret }, number, expiresAt, proof }
  }

  await t.test(
    'website Telegram sign-in is bound to its origin and secret and can be used once',
    async () => {
      const cookies: string[] = []
      const web = browser(loginUrl, (headers) => cookies.push(...headers), alternateOrigin)
      const mini = browser(loginUrl)
      const other = browser(loginUrl)
      const { request, number, expiresAt, proof } = await webLogin(web)
      assert.match(request.requestId, /^[0-9a-f]{32}$/)
      assert.match(request.secret, /^[0-9a-f]{64}$/)
      assert.match(number, /^\d{4}$/)
      const lifetime = Date.parse(expiresAt) - Date.now()
      assert.ok(lifetime > 240_000 && lifetime <= 300_000)
      const stored = await pool.query('SELECT secret_digest FROM telegram_logins WHERE request_id=$1', [
        request.requestId,
      ])
      assert.notEqual(stored.rows[0].secret_digest, request.secret)
      await web(check, { ...request, secret: number }, 400)
      assert.deepEqual(await web(check, request), { user: null })
      assert.equal(cookies.length, 0)
      const { user } = await mini(telegramPath, proof)
      assert.deepEqual(await mini(info, proof), {
        domain: new URL(alternateOrigin).hostname,
        number,
        expiresAt,
      })
      assert.deepEqual(await mini(approve, { ...proof, allow: true }), { ok: true })
      await other(check, request, 409)
      await web(check, { ...request, secret: randomBytes(32).toString('hex') }, 409)
      const polls = await Promise.all([0, 1].map(() => web(check, request, [200, 409])))
      assert.equal(polls.filter((result) => result.error).length, 1)
      assert.deepEqual(
        polls.find((result) => result.user),
        { user },
      )
      assert.equal(cookies.length, 1)
      assert.match(cookies[0], /SameSite=Lax/)
      assert.deepEqual((await web('/me')).user, user)
      await web('/link/code', proof, 403)
      await web(info, proof, 403)
      await web(telegramPath + '/start', {}, 409)
      await browser(loginUrl, undefined, alternateOrigin)(check, request, 409)
      await mini(approve, { ...proof, allow: true }, 409)
    },
  )

  await t.test('only the signed Telegram launch can approve or decline a website login', async () => {
    const web = browser(loginUrl)
    const mini = browser(loginUrl)
    const { request, proof } = await webLogin(web)
    const param = 'login_' + request.requestId
    const stale = telegramLaunch(person, String(Math.floor(Date.now() / 1000) - 601), param)
    const wrong = telegramLaunch({ id: person.id + 1 }, undefined, param)
    await mini(info, proof, 401)
    await mini(approve, { ...proof, allow: true }, 401)
    await mini(telegramPath, proof)
    await mini(info, stale, 401)
    await mini(info, launch, 403)
    await mini(info, wrong, 403)
    await mini(info, { initData: launch.initData + '&start_param=' + param }, 401)
    await mini(approve, { ...wrong, allow: true }, 403)
    await mini(approve, { ...proof, allow: 'true' }, 400)
    assert.deepEqual(await web(check, request), { user: null })
    assert.deepEqual(await mini(approve, { ...proof, allow: false }), { ok: true })
    await web(check, request, 409)
    await mini(approve, { ...proof, allow: true }, 409)
    assert.equal((await web('/me')).user, null)
  })

  await t.test('cancellation, expiry or Telegram logout invalidates a website login', async () => {
    const web = browser(loginUrl)
    const mini = browser(loginUrl)
    const first = await webLogin(web)
    await mini(telegramPath, first.proof)
    assert.deepEqual(await web(cancel, first.request), { ok: true })
    await mini(info, first.proof, 409)
    await mini(approve, { ...first.proof, allow: true }, 409)
    await web(check, first.request, 409)
    const { request, proof } = await webLogin(web)
    await pool.query(
      "UPDATE telegram_logins SET expires_at=now()-interval '1 second' WHERE request_id=$1",
      [request.requestId],
    )
    await mini(info, proof, 409)
    await mini(approve, { ...proof, allow: true }, 409)
    await web(check, request, 409)
    const loggedOut = await webLogin(web)
    await mini(approve, { ...loggedOut.proof, allow: true })
    await mini('/logout', {})
    await web(check, loggedOut.request, 409)
    assert.equal((await web('/me')).user, null)
  })

  await t.test('a linked administrator can manage accounts only in password sessions', async () => {
    await bootstrapAdmin(pool, admin.email, admin.password)
    const mini = browser(loginUrl)
    const identity = { id: 6_000_000_006, first_name: 'AdminTG' }
    const proof = telegramLaunch(identity)
    const { user: telegram } = await mini(telegramPath, proof)
    const { token } = await mini('/link/preview', { ...proof, ...admin })
    const { user } = await mini('/link/confirm', { token, keep: 'telegram' })
    assert.deepEqual(user, { ...telegram, email: admin.email, admin: false })
    await mini('/admin/users', undefined, 403)
    await migrate(pool)
    await bootstrapAdmin(pool, admin.email, admin.password)
    let cookies: string[] = []
    const device = browser(loginUrl, (headers) => {
      cookies = headers
    })
    assert.deepEqual((await device('/login', admin)).user, { ...user, admin: true })
    assert.match(cookies[0], /SameSite=Lax/)
    await device('/admin/users')
    assert.deepEqual((await device(telegramPath, proof)).user, user)
    assert.match(cookies[0], /^__Host-four_session=;.*SameSite=Lax/)
    assert.match(cookies[1], /Partitioned; SameSite=None/)
    assert.deepEqual((await device('/me')).user, user)
    await device('/admin/users', undefined, 403)
    const web = browser(loginUrl)
    const login = await webLogin(web, identity)
    await mini(approve, { ...login.proof, allow: true })
    assert.deepEqual((await web(check, login.request)).user, user)
    assert.deepEqual((await web('/me')).user, user)
    await web('/admin/users', undefined, 403)
  })
})
