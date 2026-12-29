import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { listenForAvatars, maxPhotoBytes } from './avatar.mjs'
import { telegramAvatar } from '../server/telegram-avatar.ts'

const token = '12345:fake-example'
const id = '1000000000001'
const picture = Buffer.from('photo')
const success = (result) => Response.json({ ok: true, result })
const list = () =>
  success({
    total_count: 3,
    photos: [
      [
        { width: 640, height: 640, file_id: 'current' },
        { width: 1280, height: 1280, file_id: 'huge', file_size: maxPhotoBytes + 1 },
        { width: 160, height: 160, file_id: 'small' },
      ],
    ],
  })
const file = () => success({ file_path: 'photos/file_221.jpg' })
const missing = () => success({ total_count: 0, photos: [] })

function api(t, queue) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({
      url,
      body: options.body && JSON.parse(options.body),
      redirects: options.redirect,
      timeout: options.signal instanceof AbortSignal,
    })
    return queue.shift()()
  })
  return calls
}

test('получает крупный вариант последней фотографии только с серверов Telegram', async (t) => {
  const calls = api(t, [list, file, () => new Response(picture), missing])
  assert.equal(telegramAvatar(), undefined)
  const photo = telegramAvatar(token)
  assert.deepEqual(await photo(id), picture)
  assert.equal(await photo(id), null)
  const base = 'https://api.telegram.org/bot' + token + '/'
  assert.deepEqual(
    calls.map(({ url, body }) => [url, body]),
    [
      [base + 'getUserProfilePhotos', { user_id: Number(id), limit: 1 }],
      [base + 'getFile', { file_id: 'current' }],
      ['https://api.telegram.org/file/bot' + token + '/photos/file_221.jpg', undefined],
      [base + 'getUserProfilePhotos', { user_id: Number(id), limit: 1 }],
    ],
  )
  assert.ok(calls.every((c) => c.redirects === 'error' && c.timeout))
})

test('не использует недоверенные пути, ограничивает размер и не раскрывает секрет при ошибке', async (t) => {
  const queue = []
  const calls = api(t, queue)
  const photo = telegramAvatar(token)
  for (const value of ['abc', '../', '0', '-12345', '9999999999999999'])
    await assert.rejects(photo(value))
  assert.equal(calls.length, 0)
  for (const path of ['https://other.invalid/photo.jpg', '../photos/file.jpg', 'photo.jpg?url=other']) {
    queue.push(list, () => success({ file_path: path }))
    await assert.rejects(photo(id))
  }
  assert.equal(calls.length, 6)
  for (const responses of [
    [() => success({ total_count: 2, photos: [] })],
    [() => new Response('rate limited', { status: 429 })],
    [list, () => success({ file_path: 'photos/file.jpg', file_size: maxPhotoBytes + 1 })],
    [list, file, () => new Response(Buffer.alloc(maxPhotoBytes + 1))],
    [list, file, () => new Response(null, { status: 204 })],
    [
      list,
      file,
      () => {
        throw Error(token)
      },
    ],
  ]) {
    queue.push(...responses)
    await assert.rejects(photo(id), { message: 'Не удалось загрузить фото из Telegram' })
  }
})

test('передаёт фото по закрытому Unix-сокету без обхода прокси при ошибке', async (t) => {
  const dir = mkdtempSync('/tmp/telegram-photo-')
  const path = dir + '/avatar.sock'
  const calls = api(t, [
    list,
    file,
    () => new Response(picture),
    missing,
    () => new Response(null, { status: 500 }),
  ])
  const photo = telegramAvatar('234:never_used', path)
  const server = await listenForAvatars(path, token)
  try {
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.deepEqual(await photo(id), picture)
    assert.equal(await photo(id), null)
    await assert.rejects(photo(id))
    await assert.rejects(photo('/../'))
    assert.ok(calls.every((c) => c.url.includes(token)))
  } finally {
    const closed = once(server, 'close')
    server.close()
    await closed
    rmSync(dir, { recursive: true, force: true })
  }
  await assert.rejects(photo(id))
  assert.equal(calls.length, 5)
})
