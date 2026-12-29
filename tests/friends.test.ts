import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Pool } from 'pg'
import { createApp } from '../server/app.ts'
import { migrate } from '../server/db.ts'
import { expireRooms } from '../server/rooms.ts'
import { Presence } from '../server/presence.ts'
import type { Api, Player, Room, Tournament } from '../shared/api.ts'
import type { Friends } from '../shared/friends.ts'
import type { PlayerHistory } from '../shared/history.ts'

test('a missed heartbeat expires only that tab, including after a renewal', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const presence = new Presence()
  assert.equal(presence.update('phone', 'one'), 1)
  assert.equal(presence.update('laptop', 'one'), 1)
  assert.equal(presence.update('other', 'two'), 2)
  t.mock.timers.tick(7000)
  assert.equal(presence.update('phone', 'one'), 2)
  t.mock.timers.tick(17999)
  assert.equal(presence.online('two'), true)
  t.mock.timers.tick(1)
  assert.equal(presence.online('two'), false)
  assert.equal(presence.online('one'), true)
  t.mock.timers.tick(7000)
  assert.equal(presence.online('one'), false)
  assert.equal(presence.update('unknown', null), 0)
})

const enabled =
  process.getuid?.() !== 0 &&
  ['initdb', 'pg_ctl'].every((bin) => spawnSync(bin, ['--version']).status === 0)
const skip = enabled ? false : 'Needs a non-root user with initdb and pg_ctl on PATH'

test(
  'friendships, targeted invitations and unranked games on private PostgreSQL',
  { skip },
  async (t) => {
    const temp = mkdtempSync('/tmp/four-friends-')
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
    const origin = 'https://game.example.org'
    const server = createApp(pool, { production: true, origin }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.close()
    })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
    function browser() {
      const cookies = new Map<string, string>()
      return async (
        path: string,
        body?: object,
        expected: number | number[] = 200,
        method = body ? 'POST' : 'GET',
      ) => {
        const cookie = [...cookies.values()].join('; ')
        const response = await fetch(base + path, {
          headers: { cookie, origin, 'Content-Type': 'application/json' },
          method,
          body: JSON.stringify(body),
        })
        const data = await response.json()
        assert.ok(
          [expected].flat().includes(response.status),
          [method, path, response.status, data.error].join(' '),
        )
        if (!response.ok) assert.equal(typeof data.error, 'string')
        for (const header of response.headers.getSetCookie()) {
          const pair = header.split(';')[0]
          const key = pair.split('=')[0]
          if (pair === key + '=') cookies.delete(key)
          else cookies.set(key, pair)
        }
        if (path === '/presence' || path === '/friends' || path.startsWith('/challenges/')) {
          assert.equal(response.headers.get('cache-control'), 'no-store')
          assert.doesNotMatch(
            JSON.stringify(data),
            /"(admin|email|password|telegram|telegram_id|avatarSource|session|digest)"/i,
          )
        }
        return data
      }
    }
    async function player(
      name: string,
      credentials = { email: randomUUID() + '@example.org', password: randomUUID() },
    ) {
      const call = browser()
      const { user }: Api['POST /api/register'] = await call('/register', { name, ...credentials })
      return {
        id: user.id,
        call,
        profile: '/players/' + user.id,
        social: '/friends/' + user.id,
        invite: '/challenges/' + user.id,
        list: (): Promise<Friends> => call('/friends'),
      }
    }
    const guest = browser()
    const empty = { friends: [], incoming: [], outgoing: [], challenges: [] }
    const ids = (list: Player[]) => list.map((p) => p.id)
    const white = { hostColor: 'white' }
    const open = { ...white, isPrivate: false }
    const timed = { ...white, mode: 'timed', seconds: 15 }
    const cup = { name: 'Тихий турнир', size: 3, format: 'places', mode: 'blitz', seconds: 60 }
    const roomPath = (r: Room) => '/rooms/' + r.code
    const decline = (r: Room) => '/challenges/' + r.code + '/decline'

    async function presence(
      call: ReturnType<typeof browser>,
      tab: string,
      active: boolean,
      count: number,
    ) {
      assert.deepEqual(await call('/presence', { tab, active }), { count })
    }

    await t.test(
      'presence counts guest browsers once and never accepts a claimed identity',
      async () => {
        const first = browser()
        const second = browser()
        const tab = randomUUID()
        const another = randomUUID()
        const other = randomUUID()
        for (const invalid of [
          {},
          { tab: 'invalid', active: true },
          { tab, active: 'false' },
          { tab, active: true, userId: randomUUID() },
        ])
          await first('/presence', invalid, 400)
        await presence(first, tab, false, 0)
        await presence(first, tab, true, 1)
        await presence(first, tab, true, 1)
        await presence(first, another, true, 1)
        await presence(second, other, true, 2)
        await presence(first, tab, false, 2)
        await presence(second, other, false, 1)
        await presence(first, another, false, 0)
        await presence(first, another, false, 0)
      },
    )

    await t.test('presence follows sign-in across devices and is visible only to friends', async () => {
      const credentials = { email: randomUUID() + '@example.org', password: randomUUID() }
      const a = await player('Маша', credentials)
      const b = await player('Гриша')
      const tablet = browser()
      const tab = randomUUID()
      const secondTab = randomUUID()
      await presence(a.call, tab, true, 1)
      await presence(tablet, secondTab, true, 2)
      await tablet('/login', credentials)
      await presence(tablet, secondTab, true, 1)

      await b.call(a.social, { action: 'request' })
      assert.ok(!('online' in (await b.list()).outgoing[0]))
      assert.ok(!('online' in (await a.list()).incoming[0]))
      await a.call(b.social, { action: 'accept' })
      assert.equal((await b.list()).friends[0].online, true)
      assert.equal((await a.list()).friends[0].online, false)
      assert.ok(!('online' in (await guest(a.profile)).player))

      await presence(a.call, tab, false, 1)
      assert.equal((await b.list()).friends[0].online, true)
      await tablet('/logout', {})
      await presence(tablet, secondTab, true, 1)
      assert.equal((await b.list()).friends[0].online, false)
      await presence(tablet, secondTab, false, 0)
    })

    await t.test(
      'only the intended recipient can approve a request, and both friends can end it',
      async () => {
        const a = await player('Саша'),
          b = await player('Саша'),
          c = await player('Гость')
        await guest('/friends', undefined, 401)
        await guest(a.social, { action: 'request' }, 401)
        await a.call(a.social, { action: 'request' }, 400)
        await a.call('/friends/invalid', { action: 'request' }, 400)
        await a.call('/friends/' + randomUUID(), { action: 'request' }, 409)
        await a.call(b.social, { action: 'unknown' }, 400)
        assert.deepEqual(await a.list(), empty)
        assert.deepEqual(await a.call(b.social, { action: 'request' }), { ok: true })
        assert.deepEqual(ids((await b.list()).incoming), [a.id])
        assert.deepEqual(ids((await a.list()).outgoing), [b.id])
        assert.deepEqual(await c.list(), empty)
        await a.call(b.social, { action: 'accept' }, 409)
        await a.call(b.social, { action: 'decline' }, 409)
        await b.call(a.social, { action: 'cancel' }, 409)
        await c.call(a.social, { action: 'accept' }, 409)
        await a.call(b.social, { action: 'request' }, 409)
        await b.call(a.social, { action: 'request' }, 409)
        await b.call(a.social, { action: 'decline' })
        await a.call(b.social, { action: 'request' })
        await a.call(b.social, { action: 'cancel' })
        assert.deepEqual(await b.list(), empty)
        await b.call(a.social, { action: 'request' })
        await a.call(b.social, { action: 'accept' })
        assert.deepEqual(ids((await b.list()).friends), [a.id])
        assert.deepEqual(ids((await a.list()).friends), [b.id])
        assert.deepEqual((await a.list()).incoming, [])
        await a.call(b.social, { action: 'request' }, 409)
        await b.call(a.social, { action: 'remove' })
        assert.deepEqual(await a.list(), empty)
        assert.deepEqual(await b.list(), empty)
      },
    )

    await t.test('crossed requests and competing accept/cancel tabs resolve exactly once', async () => {
      const a = await player('Олег'),
        b = await player('Виктор')
      const crossed = await Promise.all([
        a.call(b.social, { action: 'request' }, [200, 409]),
        b.call(a.social, { action: 'request' }, [200, 409]),
      ])
      assert.equal(crossed.filter((x) => x.ok).length, 1)
      const [sender, recipient] = crossed[0].ok ? [a, b] : [b, a]
      const [accept, cancel] = await Promise.all([
        recipient.call(sender.social, { action: 'accept' }, [200, 409]),
        sender.call(recipient.social, { action: 'cancel' }, [200, 409]),
      ])
      assert.notEqual(!!accept.ok, !!cancel.ok)
      for (const [one, two] of [
        [a, b],
        [b, a],
      ]) {
        const list = await one.list()
        assert.deepEqual(ids(list.friends), accept.ok ? [two.id] : [])
        assert.deepEqual(list.incoming, [])
        assert.deepEqual(list.outgoing, [])
      }
    })

    await t.test(
      'a targeted invitation is private even when the code is known and survives reload',
      async () => {
        const a = await player('Никита'),
          b = await player('Анна'),
          c = await player('Денис')
        await guest(a.invite, white, 401)
        await a.call(a.invite, white, 400)
        await a.call(b.invite, { hostColor: 'red' }, 400)
        await a.call(b.invite, { ...timed, seconds: 2 }, 400)
        await a.call(b.invite, { ...timed, rated: 'false' }, 400)
        const { room }: { room: Room } = await a.call(b.invite, timed)
        const path = roomPath(room)
        assert.equal(room.status, 'waiting')
        assert.equal(room.clock.startedAt, null)
        assert.equal(room.rated, false)
        assert.equal(room.isPrivate, true)
        assert.equal(room.invited?.id, b.id)
        assert.ok(Math.abs(Date.parse(room.expiresAt!) - Date.now() - 300000) < 5000)
        assert.equal((await a.call('/me')).room.code, room.code)
        assert.deepEqual((await a.list()).challenges, [])
        assert.equal((await b.call('/me')).room, null)
        const { challenges } = await b.list()
        assert.equal(challenges.length, 1)
        assert.equal(challenges[0].code, room.code)
        assert.equal(challenges[0].host.id, a.id)
        assert.equal(challenges[0].expiresAt, room.expiresAt)
        assert.equal(challenges[0].rated, false)
        assert.equal((await b.call(path + '/preview')).room.host.id, a.id)
        assert.deepEqual(await c.list(), empty)
        for (const user of [guest, c.call]) await user(path + '/preview', undefined, 404)
        await c.call(path + '/join', {}, 403)
        await c.call(decline(room), {}, 403)
        await a.call(decline(room), {}, 403)
        await guest(decline(room), {}, 401)
        assert.ok(!JSON.stringify(await guest('/rooms')).includes(room.code))
        await a.call(c.invite, white, 409)
        const joined: Room = (await b.call(path + '/join', {})).room
        assert.equal(joined.status, 'playing')
        assert.equal(joined.guest?.id, b.id)
        assert.equal(joined.rated, false)
        assert.ok(joined.clock.startedAt)
        assert.deepEqual((await b.list()).challenges, [])
        await guest(path + '/watch', undefined, 404)
        await c.call(b.invite, white, 409)
        const ended: Room = (await b.call(path + '/leave', {})).room
        assert.equal(ended.hostDelta, 0)
        assert.equal(ended.host.wins, 1)
        assert.equal(ended.guest?.losses, 1)
        await guest(a.profile + '/games/' + room.code + '/1', undefined, 404)
        assert.equal((await b.call(a.profile + '/games/' + room.code + '/1')).game.rated, false)
      },
    )

    await t.test(
      'open challenges invite a player but let anyone join and watch without disclosing the invitee',
      async () => {
        const host = await player('Андрей'),
          target = await player('Ирина'),
          visitor = await player('Вера')
        await host.call(target.invite, { ...white, isPrivate: 'false' }, 400)
        const { room } = await host.call(target.invite, { ...open, rated: false })
        const path = roomPath(room)
        assert.equal(room.isPrivate, false)
        const { challenges } = await target.list()
        assert.equal(challenges.length, 1)
        assert.equal(challenges[0].isPrivate, false)
        assert.equal(challenges[0].code, room.code)
        const listed = (await guest('/rooms')).rooms.find((r: Room) => r.code === room.code)
        const preview = (await guest(path + '/preview')).room
        for (const item of [listed, preview]) {
          assert.equal(item.host.id, host.id)
          assert.equal(item.rated, false)
          assert.ok(!item.invited)
          assert.ok(!JSON.stringify(item).includes(target.id))
          assert.ok(!JSON.stringify(item).includes('Ирина'))
        }
        const joined = (await visitor.call(path + '/join', {})).room
        assert.equal(joined.guest.id, visitor.id)
        assert.deepEqual((await target.list()).challenges, [])
        await target.call(path + '/join', {}, 409)
        await target.call(decline(room), {}, 409)
        const watched = (await guest(path + '/watch')).room
        assert.equal(watched.guest.id, visitor.id)
        assert.ok(!JSON.stringify(watched).includes(target.id))
        await visitor.call(path + '/leave', {})
        const result = (await guest(host.profile + '/games/' + room.code + '/1')).game
        assert.equal(result.opponent.id, visitor.id)
        assert.equal(result.isPrivate, false)
        assert.equal(result.delta, 0)
        assert.equal((await guest(target.profile)).gamesTotal, 0)
      },
    )

    for (const isPrivate of [true, false])
      await t.test(
        `declining, withdrawing or expiring a ${isPrivate ? 'private' : 'public'} challenge releases the host and prevents late joins`,
        async () => {
          const a = await player('Антон'),
            b = await player('Ольга')
          for (const action of ['decline', 'cancel', 'expire', 'worker']) {
            const { room } = await a.call(b.invite, { ...white, isPrivate })
            const path = roomPath(room)
            if (action === 'decline') await b.call(decline(room), {})
            if (action === 'cancel') await a.call(path + '/leave', { status: 'waiting' })
            if (action === 'expire' || action === 'worker') {
              await pool.query(
                "UPDATE rooms SET invite_expires_at=now()-interval '1 second' WHERE code=$1",
                [room.code],
              )
              if (action === 'worker') await expireRooms(pool)
            }
            assert.deepEqual((await b.list()).challenges, [])
            assert.ok(!JSON.stringify(await guest('/rooms')).includes(room.code))
            await b.call(path + '/preview', undefined, 404)
            await b.call(path + '/join', {}, 409)
            await expireRooms(pool)
            assert.equal((await a.call('/me')).room, null)
            assert.equal((await a.call(path)).room.status, 'cancelled')
          }
          assert.equal((await guest(a.profile)).gamesTotal, 0)
          assert.equal((await guest(b.profile)).gamesTotal, 0)
        },
      )

    await t.test(
      'a simultaneous join and decline cannot both win, and a newly busy player clears invitations',
      async () => {
        const a = await player('Мария'),
          b = await player('Юлия')
        const { room } = await a.call(b.invite, white)
        const path = roomPath(room)
        const [join, no] = await Promise.all([
          b.call(path + '/join', {}, [200, 409]),
          b.call(decline(room), {}, [200, 409]),
        ])
        assert.notEqual(!!join.room, !!no.ok)
        assert.equal((await a.call(path)).room.status, join.room ? 'playing' : 'cancelled')
        if (join.room) await b.call(path + '/leave', {})
        const again = await a.call(b.invite, white)
        const created = await b.call('/rooms', open)
        await a.call(b.invite, white, 409)
        assert.deepEqual((await b.list()).challenges, [])
        assert.equal((await a.call(roomPath(again.room))).room.status, 'cancelled')
        await b.call(roomPath(created.room) + '/leave', {})
      },
    )

    await t.test(
      'two tabs accepting different challenges select one room and release the other host',
      async () => {
        const hosts = [await player('Артур'), await player('Алла')]
        const receiver = await player('Данил')
        const rooms: Room[] = await Promise.all(
          hosts.map(async (host, i) => {
            const { room } = await host.call(receiver.invite, { ...white, rated: i === 0 })
            return room
          }),
        )
        assert.equal((await receiver.list()).challenges.length, 2)
        const results = await Promise.all(
          rooms.map((r) => receiver.call(roomPath(r) + '/join', {}, [200, 409])),
        )
        assert.equal(results.filter((r) => r.room).length, 1)
        const selected = results.findIndex((r) => r.room)
        const other = 1 - selected
        const joined = (await receiver.call('/me')).room
        assert.equal(joined.code, rooms[selected].code)
        assert.equal(joined.rated, rooms[selected].rated)
        assert.deepEqual((await receiver.list()).challenges, [])
        assert.equal((await hosts[other].call('/me')).room, null)
        assert.equal((await hosts[other].call(roomPath(rooms[other]))).room.status, 'cancelled')
        await receiver.call(roomPath(joined) + '/leave', {})
      },
    )

    await t.test('moderation withdraws invitations and hides unavailable accounts', async () => {
      const admin = await player('Модератор'),
        a = await player('Владимир'),
        b = await player('Дарина')
      await pool.query('UPDATE users SET admin=true WHERE id=$1', [admin.id])
      await a.call(b.social, { action: 'request' })
      await b.call(a.social, { action: 'accept' })
      const { room } = await a.call(b.invite, white)
      const endpoint = '/admin/users/' + b.id
      await admin.call(endpoint, { status: 'inactive' }, 200, 'PATCH')
      assert.deepEqual(await a.list(), empty)
      assert.equal((await a.call(roomPath(room))).room.status, 'cancelled')
      await a.call(b.invite, white, 409)
      await admin.call(endpoint, undefined, 200, 'DELETE')
      assert.deepEqual(await a.list(), empty)
    })

    await t.test(
      'unrated public game, archived rematch and timeout count results without moving Elo or its tie-break',
      async () => {
        const b = await player('Ева'),
          a = await player('Иван')
        const oldRank = (await guest(a.profile)).player.rank
        await a.call('/rooms', { ...open, rated: 0 }, 400)
        const { room } = await a.call('/rooms', { ...open, ...timed, rated: false })
        const path = roomPath(room)
        assert.equal((await guest('/rooms')).rooms.find((r: Room) => r.code === room.code).rated, false)
        assert.equal((await guest(path + '/preview')).room.rated, false)
        await b.call(path + '/join', {})
        assert.equal((await guest('/watch')).rooms.find((r: Room) => r.code === room.code).rated, false)
        assert.equal((await guest(path + '/watch')).room.rated, false)
        for (const [moves, cell] of [0, 5, 1, 6, 2, 7, 3].entries())
          await (moves % 2 ? b : a).call(path + '/move', { moves, cell, round: 1 })
        const first = (await a.call(path)).room
        assert.equal(first.reason, 'line')
        assert.equal(first.hostDelta, 0)
        assert.equal(first.host.rating, 1200)
        assert.equal(first.host.wins, 1)
        assert.equal((await guest(a.profile)).player.rank, oldRank)
        const board: Player[] = (await guest('/leaderboard')).players
        assert.ok(board.findIndex((p) => p.id === b.id) < board.findIndex((p) => p.id === a.id))
        const offer = await a.call(path + '/rematch', { action: 'offer', round: 1 })
        const replay = await b.call(path + '/rematch', {
          action: 'accept',
          round: 1,
          offerId: offer.room.rematch.id,
        })
        assert.equal(replay.room.rated, false)
        await pool.query("UPDATE rooms SET clock=jsonb_set(clock,'{startedAt}','0') WHERE code=$1", [
          room.code,
        ])
        await expireRooms(pool)
        const final = (await a.call('/me')).room
        assert.equal(final.reason, 'timeout')
        assert.equal(final.hostDelta, 0)
        assert.equal(final.host.wins, 2)
        assert.equal(final.guest.losses, 2)
        assert.equal(final.host.rating, 1200)
        assert.equal(final.guest.rating, 1200)
        const profile: PlayerHistory = await guest(a.profile)
        assert.equal(profile.gamesTotal, 2)
        for (const { round, delta, rated } of profile.games) {
          assert.equal(delta, 0)
          assert.equal(rated, false)
          assert.equal((await guest(a.profile + '/games/' + room.code + '/' + round)).game.rated, false)
        }
      },
    )

    await t.test(
      'rated challenges update Elo, the default stays rated after migration and a casual win cannot alter it',
      async () => {
        const a = await player('Борис'),
          b = await player('Павел')
        const { room } = await a.call(b.invite, { ...white, rated: true })
        await b.call(roomPath(room) + '/join', {})
        const result = (await b.call(roomPath(room) + '/leave', {})).room
        assert.equal(result.rated, true)
        assert.equal(result.hostDelta, 16)
        await migrate(pool)
        const normal = await a.call('/rooms', open)
        assert.equal(normal.room.rated, true)
        await a.call(roomPath(normal.room) + '/leave', {})
        const next = await b.call('/rooms', { ...open, rated: false })
        await a.call(roomPath(next.room) + '/join', {})
        const casual = (await a.call(roomPath(next.room) + '/leave', {})).room
        assert.equal(casual.host.rating, 1184)
        assert.equal(casual.guest.rating, 1216)
        assert.equal(casual.hostDelta, 0)
        const { rows } = await pool.query('SELECT rated_wins FROM users WHERE id=$1', [b.id])
        assert.equal(rows[0].rated_wins, 0)
      },
    )

    await t.test(
      'unrated tournament setting applies to gold and silver matches and the history of every participant',
      async () => {
        const players = [await player('Алиса'), await player('Василий'), await player('Егор')]
        const [a, b, c] = players
        await a.call('/tournaments', { ...cup, rated: 'yes' }, 400)
        const { tournament } = await a.call('/tournaments', { ...cup, rated: false })
        const path = '/tournaments/' + tournament.code
        assert.equal(tournament.rated, false)
        await b.call(path + '/join', {})
        await c.call(path + '/join', {})
        const kinds = []
        for (let i = 0; i < 3; i++) {
          const t: Tournament = (await guest(path)).tournament
          assert.equal(t.rated, false)
          const match = t.matches.find((m) => m.status === 'playing')!
          kinds.push(match.kind)
          const id = t.entries.find((e) => e.id === match.b)!.userId
          const player = players.find((p) => p.id === id)!
          const { room } = await player.call('/rooms/' + match.room + '/leave', { round: 1 })
          assert.equal(room.rated, false)
          assert.equal(room.hostDelta, 0)
        }
        assert.deepEqual(kinds, ['main', 'main', 'silver'])
        assert.equal((await guest(path)).tournament.status, 'finished')
        for (const player of players) {
          const profile: PlayerHistory = await guest(player.profile)
          assert.equal(profile.player.rating, 1200)
          assert.equal(profile.tournaments[0].rated, false)
          assert.ok(profile.games.length >= 1)
          assert.ok(profile.games.every((g) => g.rated === false && g.delta === 0))
        }
        const normal = await a.call('/tournaments', cup)
        assert.equal(normal.tournament.rated, true)
        await a.call('/tournaments/' + normal.tournament.code + '/cancel', {})
      },
    )
  },
)
