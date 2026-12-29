import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Pool } from 'pg'
import { bootstrapAdmin } from '../server/accounts.ts'
import { createApp } from '../server/app.ts'
import { migrate } from '../server/db.ts'
import type { Player, Room } from '../shared/api.ts'

const enabled =
  process.getuid?.() !== 0 &&
  ['initdb', 'pg_ctl'].every((bin) => spawnSync(bin, ['--version']).status === 0)
const skip = enabled ? false : 'Run as a non-root user with PostgreSQL 14+ initdb and pg_ctl on PATH'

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
  await migrate(pool)
  await bootstrapAdmin(pool, admin.email, admin.password)
  const server = createApp(pool, { production: true, origin }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`

  function browser() {
    let cookie = ''
    return async (
      path: string,
      body?: object,
      expected: number | number[] = 200,
      method = body ? 'POST' : 'GET',
    ) => {
      const response = await fetch(url + path, {
        method,
        headers: { origin, cookie, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const raw = await response.text()
      assert.ok(
        [expected].flat().includes(response.status),
        `${method} ${path} got ${response.status} ${raw}`,
      )
      const data = JSON.parse(raw)
      assert.doesNotMatch(raw, /password|password_hash|digest/)
      if (!response.ok) assert.equal(typeof data.error, 'string')
      const header = response.headers.get('set-cookie')
      if (header) {
        assert.match(header, /HttpOnly; Secure; SameSite=Lax/)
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
    assert.deepEqual((await alice('/me')).room, joined)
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
    assert.deepEqual((await alice(route)).room, ended)
    await alice(route + '/leave', {}, 409)
    assert.equal((await alice('/me')).room, null)
    const { players } = await anon('/leaderboard')
    assert.deepEqual(
      players.map((p: Player) => p.rating),
      [1216, 1184],
    )
    assert.equal(players[0].email, undefined)
  })

  await t.test(
    'all 64 chips placed without a win gives a draw with Elo for unequal ratings',
    async () => {
      const { room } = await alice('/rooms', open)
      const route = '/rooms/' + room.code
      await bob(route + '/join', {})
      const sequence = [
        7, 5, 4, 16, 9, 21, 24, 16, 5, 7, 9, 15, 14, 17, 13, 14, 7, 1, 20, 9, 2, 13, 12, 14, 6, 16, 20,
        11, 15, 6, 12, 22, 10, 4, 12, 10, 4, 1, 13, 4, 6, 2, 4, 2, 5, 0, 3, 1, 20, 8, 6, 20, 7, 2, 13,
        21, 14, 20, 2, 24, 15, 17, 16, 10,
      ]
      for (const [moves, cell] of sequence.entries()) {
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

  await t.test('moderation revokes sessions and cancels games without changing Elo', async () => {
    const { users, total } = await root('/admin/users?q=bob&limit=1')
    assert.equal(total, 1)
    assert.equal(users[0].id, bobUser.id)
    const { room } = await alice('/rooms', open)
    const route = '/rooms/' + room.code
    await bob(route + '/join', {})
    await root(bPath, { status: 'delete' }, 400, 'PATCH')
    await root(bPath, { status: 'blocked' }, 200, 'PATCH')
    assert.equal((await bob('/me')).user, null)
    await bob('/login', b, 403)
    const stopped: Room = (await alice(route)).room
    assert.equal(stopped.reason, 'moderation')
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

  await t.test(
    'restarting is idempotent, rotating the bootstrap password revokes admin sessions',
    async () => {
      await migrate(pool)
      await bootstrapAdmin(pool, admin.email, admin.password)
      assert.equal((await root('/me')).user.id, adminUser.id)
      const next = { ...admin, password: randomBytes(20).toString('hex') }
      await bootstrapAdmin(pool, next.email, next.password)
      assert.equal((await root('/me')).user, null)
      await root('/login', admin, 401)
      assert.equal((await root('/login', next)).user.id, adminUser.id)
    },
  )
})
