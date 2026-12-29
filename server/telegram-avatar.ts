import { get } from 'node:http'
import { fetchAvatar, maxPhotoBytes, validTelegramId } from '../bot/avatar.mjs'

function viaBot(socketPath: string, telegramId: string): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('Не удалось загрузить фото из Telegram'))
    if (!validTelegramId(telegramId)) return fail()
    const request = get({
      socketPath,
      path: '/avatar/' + telegramId,
      signal: AbortSignal.timeout(9000),
      agent: false,
    })
    request.on('error', fail)
    request.on('response', (response) => {
      response.on('error', fail)
      if (response.statusCode === 204) {
        response.resume()
        return resolve(null)
      }
      const length = Number(response.headers['content-length'])
      if (
        response.statusCode !== 200 ||
        !Number.isInteger(length) ||
        length < 1 ||
        length > maxPhotoBytes
      ) {
        response.destroy()
        return fail()
      }
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => {
        if (!response.complete) return fail()
        resolve(Buffer.concat(chunks, length))
      })
    })
  })
}

export function telegramAvatar(
  token?: string,
  socketPath?: string,
): ((telegramId: string) => Promise<Buffer | null>) | undefined {
  if (socketPath) return (id) => viaBot(socketPath, id)
  if (token) return (id) => fetchAvatar(token, id)
}
