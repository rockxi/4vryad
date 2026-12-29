import { once } from 'node:events'
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { isAbsolute } from 'node:path'

export const maxPhotoBytes = 5 * 1024 * 1024

export function validTelegramId(id) {
  return typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id))
}

async function contents(response, maxBytes) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw Error()
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) throw Error()
    chunks.push(chunk)
  }
  if (!size) throw Error()
  return Buffer.concat(chunks, size)
}

// Use only Telegram's Bot API, never a photo URL supplied by a browser.
// In polling mode these requests use the same host-local proxy as getUpdates.
export async function fetchAvatar(token, telegramId) {
  const options = { signal: AbortSignal.timeout(8000), redirect: 'error' }
  async function call(method, body) {
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      ...options,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = JSON.parse((await contents(response, 65536)).toString('utf8'))
    if (data.ok !== true) throw Error()
    return data.result
  }
  try {
    if (!validTelegramId(telegramId) || !/^\d+:[\w-]+$/.test(token)) throw Error()
    const { total_count, photos } = await call('getUserProfilePhotos', {
      user_id: Number(telegramId),
      limit: 1,
    })
    if (!Array.isArray(photos)) throw Error()
    if (total_count === 0 && photos.length === 0) return null
    if (!Number.isInteger(total_count) || total_count < 1 || !Array.isArray(photos[0])) throw Error()
    const photo = photos[0]
      .filter((p) => p.width > 0 && p.height > 0 && (p.file_size ?? 0) <= maxPhotoBytes)
      .sort((a, b) => b.width * b.height - a.width * a.height)[0]
    if (!photo || typeof photo.file_id !== 'string' || !photo.file_id) throw Error()
    const file = await call('getFile', { file_id: photo.file_id })
    const path = file.file_path
    if (
      typeof path !== 'string' ||
      !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(path) ||
      file.file_size > maxPhotoBytes
    )
      throw Error()
    const response = await fetch('https://api.telegram.org/file/bot' + token + '/' + path, options)
    return await contents(response, maxPhotoBytes)
  } catch {
    // A fetch error can include the bot token or the proxy credentials.
    throw Error('Не удалось загрузить фото из Telegram')
  }
}

// Private sockets let the app use the bot for photos and notifications
// without sharing the host network, proxy credentials or a listening port.
export async function listenPrivate(socketPath, server) {
  if (!isAbsolute(socketPath)) throw Error()
  if (lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socketPath)
  server.listen(socketPath)
  await once(server, 'listening')
  try {
    chmodSync(socketPath, 0o600)
    return server
  } catch (error) {
    server.close()
    throw error
  }
}

export async function listenForAvatars(socketPath, token) {
  const server = createServer(async (req, res) => {
    const id = /^\/avatar\/(\d+)$/.exec(req.url)?.[1]
    if (req.method !== 'GET' || !validTelegramId(id)) {
      res.writeHead(400).end()
      return
    }
    try {
      const bytes = await fetchAvatar(token, id)
      if (!bytes) res.writeHead(204).end()
      else res.writeHead(200, { 'Content-Length': bytes.length }).end(bytes)
    } catch {
      res.writeHead(502).end()
    }
  })
  return listenPrivate(socketPath, server)
}
