import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Pool } from 'pg'
import { createApp } from '../server/app.ts'
import { migrate } from '../server/db.ts'
import { expireRooms } from '../server/rooms.ts'
import type { Tournament } from '../shared/api.ts'
import { emptyBoard } from '../shared/game.ts'
import { historyPageSize, type GameHistory, type PlayerHistory } from '../shared/history.ts'

const enabled =
  process.getuid?.() !== 0 &&
  ['initdb', 'pg_ctl'].every((bin) => spawnSync(bin, ['--version']).status === 0)
const skip = enabled ? false : 'Needs a non-root user with initdb and pg_ctl on PATH'

test('player history on a private PostgreSQL instance', { skip }, async (t) => {
  const temp = mkdtempSync('/tmp/four-history-')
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
  const telegramToken = randomBytes(32).toString('hex')
  const app = createApp(pool, { production: true, origin, telegramToken })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  function browser() {
    let cookie = ''
    return async (path: string, body?: object, expected = 200) => {
      const response = await fetch(base + path, {
        headers: { cookie, origin, 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      })
      const data = await response.json()
      assert.equal(response.status, expected, path + ' ' + (data.error ?? ''))
      const session = response.headers.getSetCookie()[0]
      if (session) cookie = session.split(';')[0]
      if (path.startsWith('/players/')) {
        assert.equal(response.headers.get('cache-control'), 'no-store')
        assert.doesNotMatch(
          JSON.stringify(data),
          /"email"|"admin"|password|telegram|session|digest|chat_messages|rematch/i,
        )
      }
      return data
    }
  }
  const guest = browser()
  const signup = async (name: string, telegramId?: number) => {
    const call = browser()
    const password = randomBytes(24).toString('hex')
    const fields = {
      auth_date: String(Math.floor(Date.now() / 1000)),
      user: JSON.stringify({ id: telegramId, first_name: name }),
    }
    const key = createHmac('sha256', 'WebAppData').update(telegramToken).digest()
    const hash = createHmac('sha256', key)
      .update('auth_date=' + fields.auth_date + '\nuser=' + fields.user)
      .digest('hex')
    const initData = new URLSearchParams({ ...fields, hash }).toString()
    const { user } = telegramId
      ? await call('/auth/telegram', { initData })
      : await call('/register', { name, email: randomUUID() + '@example.org', password })
    const id: string = user.id
    return { id, call, path: '/players/' + id, initData, password }
  }
  const alice = await signup('Алиса')
  const bob = await signup('Борис')
  const third = await signup('Наталья')
  const play = async (a: typeof alice, b: typeof bob, isPrivate = false) => {
    const { room } = await a.call('/rooms', {
      isPrivate,
      hostColor: 'white',
      mode: 'blitz',
      seconds: 180,
    })
    const path = '/rooms/' + room.code
    await b.call(path + '/join', {})
    return { path, game: '/games/' + room.code + '/', code: room.code as string }
  }
  const accept = async (path: string, a: typeof alice, b: typeof bob) => {
    const { room } = await a.call(path + '/rematch', { action: 'offer', round: 1 })
    return b.call(path + '/rematch', { action: 'accept', round: 1, offerId: room.rematch.id })
  }
  await t.test(
    'profiles expose only game statistics and validate pagination and identifiers',
    async () => {
      const profile: PlayerHistory = await guest(alice.path)
      assert.equal(profile.player.name, 'Алиса')
      assert.equal(profile.player.rank, 1)
      assert.equal(profile.player.rating, 1200)
      assert.deepEqual(profile.games, [])
      assert.deepEqual(profile.tournaments, [])
      assert.equal(profile.gamesTotal, 0)
      assert.equal(profile.tournamentsTotal, 0)
      await guest('/players/' + randomUUID(), undefined, 404)
      await guest('/players/bad-id', undefined, 400)
      for (const suffix of [
        '?games=-1',
        '?games=1&games=2',
        '?tournaments=2.5',
        '/games/X/3',
        '/games/ABC123/0',
        '/games/ABC123/9999999999',
      ])
        await guest(alice.path + suffix, undefined, 400)
    },
  )
  await t.test(
    'winning move, 3D line, color and Elo survive concurrent rematch and timeout',
    async () => {
      const { path, game, code } = await play(alice, bob)
      await guest(alice.path + game + '1', undefined, 404)
      const cells = [0, 5, 1, 6, 2, 7, 3]
      for (const [moves, cell] of cells.entries()) {
        await (moves % 2 ? bob : alice).call(path + '/move', { cell, moves, round: 1 })
      }
      const initial: GameHistory = await guest(alice.path + game + '1')
      assert.deepEqual(initial.game.moveLog, cells)
      assert.equal(initial.game.lastCell, 3)
      assert.deepEqual(
        initial.game.line,
        [0, 1, 2, 3].map((cell) => ({ cell, level: 0 })),
      )
      assert.deepEqual(initial.game.board[3], ['white'])
      assert.equal(initial.game.result, 'win')
      assert.equal(initial.game.reason, 'line')
      assert.equal(initial.game.delta, 16)
      assert.equal(initial.game.clock.startedAt, null)
      assert.equal(initial.game.seconds, 180)
      assert.ok(initial.game.finishedAt)
      await guest(third.path + game + '1', undefined, 404)
      const [, , profile, opposing] = await Promise.all([
        accept(path, alice, bob),
        guest(alice.path + game + '1'),
        guest(alice.path),
        guest(bob.path + game + '1'),
      ])
      assert.equal(profile.gamesTotal, 1)
      assert.equal(profile.games.length, 1)
      assert.equal(opposing.game.color, 'black')
      assert.equal(opposing.game.result, 'loss')
      assert.equal(opposing.game.delta, -16)
      assert.deepEqual((await guest(alice.path + game + '1')).game, initial.game)
      await guest(alice.path + game + '2', undefined, 404)
      await bob.call(path + '/move', { round: 2, moves: 0, cell: 12 })
      await pool.query(`UPDATE rooms SET clock=jsonb_set(clock,'{startedAt}','0') WHERE code=$1`, [code])
      await expireRooms(pool)
      const after: PlayerHistory = await guest(alice.path)
      assert.deepEqual(
        after.games.map((g) => g.round),
        [2, 1],
      )
      assert.equal(after.games[0].color, 'black')
      assert.equal(after.games[0].reason, 'timeout')
      assert.equal(after.games[0].result, 'loss')
      assert.equal('board' in after.games[0], false)
      assert.equal('moveLog' in after.games[0], false)
      assert.deepEqual((await guest(bob.path + game + '2')).game.moveLog, [12])
    },
  )
  await t.test(
    'private rematches are visible only to participants, including archived rounds',
    async () => {
      const { path, game, code } = await play(alice, bob, true)
      await alice.call(path + '/leave', { round: 1 })
      await accept(path, alice, bob)
      await bob.call(path + '/leave', { round: 2 })
      for (const visitor of [guest, third.call]) {
        const profile: PlayerHistory = await visitor(bob.path)
        assert.equal(profile.gamesTotal, 2)
        assert.equal(JSON.stringify(profile).includes(code), false)
        for (const round of [1, 2]) await visitor(bob.path + game + round, undefined, 404)
      }
      await pool.query('UPDATE users SET admin=true WHERE id=$1', [third.id])
      await third.call(bob.path + game + '1', undefined, 404)
      await pool.query('UPDATE users SET admin=false WHERE id=$1', [third.id])
      for (const participant of [alice.call, bob.call]) {
        assert.equal((await participant(bob.path)).gamesTotal, 4)
        for (const round of [1, 2]) {
          const { game: g }: GameHistory = await participant(alice.path + game + round)
          assert.equal(g.isPrivate, true)
          assert.equal(g.reason, 'resign')
          assert.equal(g.lastCell, null)
          assert.deepEqual(g.moveLog, [])
          assert.deepEqual(g.line, [])
        }
      }
      await pool.query("UPDATE users SET status='blocked' WHERE id=$1", [alice.id])
      await guest(alice.path, undefined, 404)
      await bob.call(alice.path + game + '1', undefined, 404)
      await alice.call(bob.path + game + '1', undefined, 404)
      await pool.query("UPDATE users SET status='active' WHERE id=$1", [alice.id])
    },
  )
  await t.test(
    'legacy games and deleted Telegram opponents keep the actual final position',
    async () => {
      const player = await signup('Игрок без почты', 789123)
      const { path, game, code } = await play(player, third)
      await player.call(path + '/move', { round: 1, moves: 0, cell: 12 })
      await pool.query('UPDATE rooms SET move_log=NULL WHERE code=$1', [code])
      await third.call(path + '/move', { round: 1, moves: 1, cell: 0 })
      await player.call(path + '/leave', { round: 1 })
      await pool.query('UPDATE rooms SET finished_at=NULL WHERE code=$1', [code])
      await pool.query('DELETE FROM users WHERE id=$1', [player.id])
      await guest(player.path, undefined, 404)
      const { game: g }: GameHistory = await guest(third.path + game + '1')
      assert.equal(g.moveLog, null)
      assert.equal(g.lastCell, 0)
      assert.equal(g.finishedAt, null)
      assert.deepEqual(g.board[0], ['black'])
      assert.deepEqual(g.opponent, { id: null, name: 'Удалённый игрок', avatar: null })
      assert.equal(g.result, 'win')
    },
  )
  await t.test(
    'linking accounts transfers private game access while revoking the original session',
    async () => {
      const tg = await signup('Игрок', 888123)
      // The two profiles can have overlapping friends, a pending request
      // between them and a separate outgoing request to a fourth player.
      await tg.call('/friends/' + alice.id, { action: 'request' })
      await alice.call('/friends/' + third.id, { action: 'request' })
      await tg.call('/friends/' + third.id, { action: 'request' })
      await third.call('/friends/' + tg.id, { action: 'accept' })
      await tg.call('/friends/' + bob.id, { action: 'request' })
      const { path, game } = await play(tg, third, true)
      await third.call(path + '/leave', { round: 1 })
      const { code } = await tg.call('/link/code', { initData: tg.initData })
      const { token } = await alice.call('/link/preview', {
        code,
        password: alice.password,
        expectedId: alice.id,
      })
      await alice.call('/link/confirm', { token, keep: 'email' })
      const merged = await alice.call('/friends')
      assert.equal(merged.friends.length, 1)
      assert.equal(merged.friends[0].id, third.id)
      assert.deepEqual(merged.incoming, [])
      assert.equal(merged.outgoing.length, 1)
      assert.equal(merged.outgoing[0].id, bob.id)
      assert.equal((await third.call('/friends')).friends[0].id, alice.id)
      assert.equal((await bob.call('/friends')).incoming[0].id, alice.id)
      await tg.call('/friends', undefined, 401)
      await guest(tg.path, undefined, 404)
      await tg.call(third.path + game + '1', undefined, 404)
      await guest(alice.path + game + '1', undefined, 404)
      assert.equal((await alice.call(alice.path + game + '1')).game.opponent.id, third.id)
      assert.equal((await third.call(third.path + game + '1')).game.opponent.id, alice.id)
    },
  )
  await t.test('a semifinal loss can become silver in the same profile and tournament', async () => {
    const byId = new Map([alice, bob, third].map((p) => [p.id, p]))
    const { tournament }: { tournament: Tournament } = await alice.call('/tournaments', {
      name: 'Кубок друзей',
      format: 'places',
      size: 3,
      mode: 'blitz',
      seconds: 180,
    })
    const event = '/tournaments/' + tournament.code
    await bob.call(event + '/join', {})
    await third.call(event + '/join', {})
    const currentGame = async () => {
      const { tournament: cup }: { tournament: Tournament } = await guest(event)
      const active = cup.matches.find((m) => m.status === 'playing')!
      const player = (id: string | null) => byId.get(cup.entries.find((e) => e.id === id)!.userId!)!
      return { a: player(active.a), b: player(active.b), code: active.room!, kind: active.kind }
    }
    const resign = async (player: typeof alice, code: string) => {
      await player.call('/rooms/' + code + '/leave', { status: 'playing', round: 1 })
    }
    const first = await currentGame()
    const contender = first.b
    await resign(contender, first.code)
    const waiting: PlayerHistory = await guest(contender.path)
    const findCup = (profile: PlayerHistory) =>
      profile.tournaments.find((e) => e.code === tournament.code)!
    assert.equal(findCup(waiting).place, null)
    assert.equal(findCup(waiting).out, false)
    const final = await currentGame()
    await resign(final.b, final.code)
    const silver = await currentGame()
    assert.equal(silver.kind, 'silver')
    assert.equal(silver.b.id, contender.id)
    await resign(silver.a, silver.code)
    const result: PlayerHistory = await guest(contender.path)
    assert.equal(findCup(result).place, 2)
    assert.equal(findCup(result).status, 'finished')
    assert.equal(findCup(result).organizer, contender.id === alice.id)
    const games = result.games.filter((g) => g.tournament?.code === tournament.code)
    assert.deepEqual(
      games.map((g) => g.result),
      ['win', 'loss'],
    )
    const replay: GameHistory = await guest(contender.path + '/games/' + silver.code + '/1')
    assert.equal(replay.game.tournament?.name, tournament.name)
    assert.equal(replay.game.opponent.id, silver.a.id)
  })
  await t.test(
    'independent history pages include archived tournament placements beyond the lobby window',
    async () => {
      const player = await signup('Победитель')
      const count = historyPageSize + 2
      await pool.query(
        `WITH cups AS (
      INSERT INTO tournaments(code,name,size,mode,seconds,status,created_at,finished_at,format,owner_id)
      SELECT 'T'||lpad(i::text,5,'0'),'Турнир '||i,4,'timed',30,'finished',
        now()-i*interval '2 days',now()-i*interval '2 days','places',$1
      FROM generate_series(1,$2::int) AS i RETURNING code
    ) INSERT INTO tournament_entries(tournament_code,user_id,place,eliminated)
      SELECT code,$1,1,true FROM cups`,
        [player.id, count],
      )
      await pool.query(
        `INSERT INTO rooms(code,tournament_code,host_id,guest_id,host_color,is_private,status,
      board,winner,reason,created_at,finished_at,mode,seconds)
      SELECT 'G'||lpad(i::text,5,'0'),'T'||lpad(i::text,5,'0'),$1,$2,'white',false,'finished',
        $3,'white','resign',now()-i*interval '2 days',now()-i*interval '2 days','timed',30
      FROM generate_series(1,$4::int) AS i`,
        [player.id, bob.id, JSON.stringify(emptyBoard()), count],
      )
      const first: PlayerHistory = await guest(player.path + '?games=1')
      assert.equal(first.gamesTotal, count)
      assert.equal(first.tournamentsTotal, count)
      assert.equal(first.games.length, 2)
      assert.equal(first.tournaments.length, historyPageSize)
      assert.equal(first.tournaments[0].name, 'Турнир 1')
      assert.equal(first.tournaments[0].place, 1)
      assert.equal(first.tournaments[0].organizer, true)
      assert.equal(first.tournaments[0].format, 'places')
      const next: PlayerHistory = await guest(player.path + '?games=0&tournaments=1')
      assert.equal(next.games.length, historyPageSize)
      assert.equal(next.tournaments.length, 2)
      assert.equal(next.games[0].tournament?.code, first.tournaments[0].code)
      assert.equal(first.games[0].tournament?.name, next.tournaments[0].name)
      assert.equal((await guest(player.path + '/games/g00001/1')).game.tournament.code, 'T00001')
      const empty: PlayerHistory = await guest(player.path + '?games=9&tournaments=9')
      assert.equal(empty.gamesTotal, count)
      assert.equal(empty.tournamentsTotal, count)
      assert.deepEqual(empty.games, [])
      assert.deepEqual(empty.tournaments, [])
    },
  )
})
