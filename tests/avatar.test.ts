import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Pool } from 'pg'
import sharp from 'sharp'
import { bootstrapAdmin } from '../server/accounts.ts'
import { createApp } from '../server/app.ts'
import { maintainAvatars, purgeAvatars } from '../server/avatars.ts'
import { migrate } from '../server/db.ts'

const enabled =
  process.getuid?.() !== 0 &&
  ['initdb', 'pg_ctl'].every((bin) => spawnSync(bin, ['--version']).status === 0)
const skip = enabled ? false : 'Needs a non-root user with initdb and pg_ctl on PATH'
const endpoint = '/api/profile/avatar'
const telegramEndpoint = endpoint + '/telegram'

function signedLaunch(id: number, token: string) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: 'Вера' }),
  }
  const key = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', key)
    .update('auth_date=' + fields.auth_date + '\nuser=' + fields.user)
    .digest('hex')
  return { initData: new URLSearchParams({ ...fields, hash }).toString() }
}

async function waitUntil(check: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await delay(25)
  }
  assert.fail('Timed out waiting for avatar synchronization')
}

test('avatars with local PostgreSQL and isolated storage and Telegram adapters', { skip }, async (t) => {
  const temp = mkdtempSync('/tmp/four-avatar-')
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

  const photo = sharp({ create: { width: 700, height: 480, channels: 3, background: '#f7a432' } })
  const png = await photo.clone().png().toBuffer()
  const jpeg = await photo.clone().withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const webp = await photo.clone().negate().webp().toBuffer()
  const objects = new Map<string, Buffer>()
  let writeFailure = false
  const storage = {
    async put(key: string, data: Buffer) {
      if (writeFailure) throw Error('internal storage error')
      objects.set(key, data)
    },
    async get(key: string) {
      const data = objects.get(key)
      if (!data) throw Error('internal storage error')
      return data
    },
    async remove(key: string) {
      objects.delete(key)
    },
  }
  let fetchPhoto: (id: string) => Promise<Buffer | null> = async () => jpeg
  const requests: string[] = []
  const origin = 'https://game.example.org'
  const telegramToken = randomBytes(32).toString('hex')
  const options = {
    production: true,
    origin,
    telegramToken,
    avatars: {
      storage,
      telegram: async (id: string) => {
        requests.push(id)
        return fetchPhoto(id)
      },
    },
  }
  const server = createApp(pool, options).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  function browser() {
    let cookie = ''
    return async (
      path: string,
      body?: object,
      status = 200,
      method = Buffer.isBuffer(body) ? 'PUT' : body ? 'POST' : 'GET',
      contentType = Buffer.isBuffer(body) ? 'image/png' : 'application/json',
      source = origin,
    ) => {
      const response = await fetch(base + path, {
        headers: { cookie, origin: source, 'Content-Type': contentType },
        method,
        body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
      })
      const data = await response.json()
      assert.equal(response.status, status, method + ' ' + path + ' ' + (data.error || ''))
      if (!response.ok) assert.equal(typeof data.error, 'string')
      assert.doesNotMatch(JSON.stringify(data), /internal storage error|telegram_id|bot_token|blob_key/i)
      const session = response.headers.getSetCookie()[0]
      if (session) cookie = session.split(';')[0]
      return data
    }
  }

  const anonymous = browser()
  const signup = async () => {
    const call = browser()
    const account = { name: 'Никита', email: randomUUID() + '@example.org', password: randomUUID() }
    const { user } = await call('/api/register', account)
    return { call, user }
  }

  await t.test('requires owner session, same origin and a valid bounded raster upload', async () => {
    const { call } = await signup()
    await anonymous(endpoint, undefined, 401)
    await anonymous(endpoint, png, 401)
    await anonymous(endpoint, undefined, 401, 'DELETE')
    await anonymous(telegramEndpoint, {}, 401)
    await call(endpoint, png, 403, 'PUT', 'image/png', 'https://elsewhere.example.org')
    await call(endpoint, png, 415, 'PUT', 'image/svg+xml')
    await call(endpoint, jpeg, 400, 'PUT', 'image/png')
    await call(endpoint, Buffer.from('damaged PNG'), 400)
    await call(endpoint, Buffer.alloc(5 * 1024 * 1024 + 1), 413)
    await call(telegramEndpoint, {}, 400)
    assert.deepEqual(await call(endpoint), { avatar: null, avatarSource: 'auto' })
    assert.equal(objects.size, 0)
    assert.deepEqual(requests, [])
  })

  await t.test(
    'stores only a sanitized square WebP and exposes the same public URL across surfaces',
    async () => {
      const { call: owner, user } = await signup()
      const { call: other } = await signup()
      const { avatar, avatarSource } = await owner(endpoint, jpeg, 200, 'PUT', 'image/jpeg')
      assert.equal(avatarSource, 'custom')
      assert.match(avatar, /^\/api\/avatars\//)
      assert.ok(!avatar.includes(user.id))
      assert.equal(objects.size, 1)
      const image = await fetch(base + avatar)
      assert.equal(image.status, 200)
      assert.equal(image.headers.get('content-type'), 'image/webp')
      const bytes = Buffer.from(await image.arrayBuffer())
      assert.deepEqual(bytes, [...objects.values()][0])
      const meta = await sharp(bytes).metadata()
      assert.deepEqual([meta.format, meta.width, meta.height, meta.exif], ['webp', 384, 384, undefined])
      const profile = await anonymous('/api/players/' + user.id)
      assert.equal(profile.player.avatar, avatar)
      assert.equal(profile.player.avatarSource, undefined)
      assert.equal((await owner('/api/me')).user.avatar, avatar)
      const { players } = await anonymous('/api/leaderboard')
      assert.equal(players.find((p: { id: string }) => p.id === user.id).avatar, avatar)
      const { message } = await owner('/api/chat', { text: 'Привет' })
      assert.equal(message.author.avatar, avatar)
      const { room } = await owner('/api/rooms', { hostColor: 'white', isPrivate: false })
      assert.equal(room.host.avatar, avatar)
      await other('/api/rooms/' + room.code + '/join', {})
      await other('/api/rooms/' + room.code + '/leave', {})
      assert.equal((await other(endpoint)).avatar, null)
      const { avatar: next } = await owner(endpoint, webp, 200, 'PUT', 'image/webp')
      assert.notEqual(next, avatar)
      assert.equal((await fetch(base + avatar)).status, 404)
      writeFailure = true
      try {
        await owner(endpoint, png, 503)
        assert.equal((await owner(endpoint)).avatar, next)
      } finally {
        writeFailure = false
      }
      await owner(endpoint, undefined, 200, 'DELETE')
      assert.equal((await fetch(base + next)).status, 404)
      assert.equal((await anonymous('/api/players/' + user.id)).player.avatar, null)
    },
  )

  await t.test(
    'moderation immediately hides an avatar, even if storage cleanup is delayed',
    async () => {
      const admin = browser()
      const credentials = { email: 'admin@example.org', password: randomUUID() }
      await bootstrapAdmin(pool, credentials.email, credentials.password)
      await admin('/api/login', credentials)
      const { call, user } = await signup()
      const { avatar } = await call(endpoint, png)
      const account = '/api/admin/users/' + user.id
      const status = async () => (await fetch(base + avatar)).status
      assert.equal(await status(), 200)
      await admin(account, { status: 'blocked' }, 200, 'PATCH')
      assert.equal(await status(), 404)
      await admin(account, { status: 'active' }, 200, 'PATCH')
      assert.equal(await status(), 200)
      const key = avatar.split('/').at(-1)
      const stale = objects.get(key)!
      await admin(account, undefined, 200, 'DELETE')
      objects.set(key, stale)
      assert.equal(await status(), 404)
      objects.delete(key)
    },
  )

  await t.test(
    'imports signed Telegram identity, respects custom photos and removal, allows explicit reimport',
    async () => {
      const mini = browser()
      const id = 80123456
      const auth = () => mini('/api/auth/telegram', signedLaunch(id, telegramToken))
      await auth()
      await waitUntil(async () => (await mini(endpoint)).avatarSource === 'telegram')
      assert.equal(requests[0], String(id))
      await mini(telegramEndpoint, { telegramId: id + 1 }, 400)
      assert.deepEqual(requests, [String(id)])
      const imported = await mini(endpoint)
      assert.equal((await fetch(base + imported.avatar)).status, 200)
      const custom = await mini(endpoint, png)
      const count = requests.length
      await auth()
      assert.deepEqual(await mini(endpoint), custom)
      const removed = await mini(endpoint, undefined, 200, 'DELETE')
      assert.deepEqual(removed, { avatar: null, avatarSource: 'none' })
      await auth()
      assert.deepEqual(await mini(endpoint), removed)
      assert.equal(requests.length, count)
      fetchPhoto = async () => null
      await mini(telegramEndpoint, {}, 404)
      fetchPhoto = async () => {
        throw Error('unavailable')
      }
      await mini(telegramEndpoint, {}, 503)
      assert.deepEqual(await mini(endpoint), removed)
      fetchPhoto = async () => jpeg
      const restored = await mini(telegramEndpoint, {})
      assert.equal(restored.avatarSource, 'telegram')
      assert.equal((await fetch(base + restored.avatar)).status, 200)
    },
  )

  await t.test('an unavailable Telegram photo never prevents a new login', async () => {
    fetchPhoto = async () => null
    const mini = browser()
    const id = 80123999
    await mini('/api/auth/telegram', signedLaunch(id, telegramToken))
    await waitUntil(async () => requests.includes(String(id)))
    assert.equal((await mini('/api/me')).user.telegram, true)
    assert.equal((await mini(endpoint)).avatar, null)
  })

  await t.test('a manual upload wins over a slower scheduled Telegram refresh', async () => {
    const mini = browser()
    const id = 80123001
    fetchPhoto = async () => jpeg
    const { user } = await mini('/api/auth/telegram', signedLaunch(id, telegramToken))
    await waitUntil(async () => (await mini(endpoint)).avatarSource === 'telegram')
    await pool.query('UPDATE users SET avatar_retry_at=now() WHERE id=$1', [user.id])

    // Keep Telegram waiting until the owner has finished a different upload.
    let release!: (data: Buffer) => void
    const pendingPhoto = new Promise<Buffer>((resolve) => {
      release = resolve
    })
    fetchPhoto = async (telegramId) => (telegramId === String(id) ? pendingPhoto : null)
    const refreshing = maintainAvatars(pool, options.avatars)
    const count = () => requests.filter((n) => n === String(id)).length
    let custom
    try {
      await waitUntil(async () => count() === 2)
      await mini('/api/me')
      custom = await mini(endpoint, webp, 200, 'PUT', 'image/webp')
    } finally {
      release(png)
      await refreshing
    }
    assert.equal(count(), 2)
    assert.equal(custom.avatarSource, 'custom')
    assert.deepEqual(await mini(endpoint), custom)
    assert.equal((await fetch(base + custom.avatar)).status, 200)
  })

  await t.test(
    'deleting during a manual Telegram download wins and its stale upload is collected',
    async () => {
      const mini = browser()
      const id = 80123002
      fetchPhoto = async () => jpeg
      await mini('/api/auth/telegram', signedLaunch(id, telegramToken))
      await waitUntil(async () => (await mini(endpoint)).avatarSource === 'telegram')
      let release!: (data: Buffer) => void
      const pendingPhoto = new Promise<Buffer>((resolve) => {
        release = resolve
      })
      fetchPhoto = async () => pendingPhoto
      const importing = mini(telegramEndpoint, {}, 409)
      try {
        await waitUntil(async () => requests.filter((n) => n === String(id)).length === 2)
        await mini(endpoint, undefined, 200, 'DELETE')
      } finally {
        release(webp)
        await importing
      }
      assert.deepEqual(await mini(endpoint), { avatar: null, avatarSource: 'none' })
      await pool.query('UPDATE avatar_cleanup SET due=now()')
      await purgeAvatars(pool, storage)
      const { rows } = await pool.query('SELECT avatar FROM users WHERE avatar IS NOT NULL')
      assert.deepEqual(
        new Set([...objects.keys()].map((k) => '/api/avatars/' + k)),
        new Set(rows.map((r) => r.avatar)),
      )
    },
  )
})
