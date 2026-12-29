import { Agent } from 'node:http'
import { Client } from 'minio'
import type { AvatarStorage } from './avatars.ts'

// A private, single-purpose MinIO on the internal Compose network. Object
// storage never needs a public endpoint, a public bucket or a presigned URL.
export function avatarStorage(env: NodeJS.ProcessEnv): AvatarStorage | undefined {
  const { MINIO_ENDPOINT: endPoint, MINIO_ROOT_USER: accessKey, MINIO_ROOT_PASSWORD: secretKey } = env
  if (!endPoint) return
  if (!accessKey || !secretKey) throw new Error('Missing MinIO credentials')
  const bucket = 'avatars'
  const client = new Client({
    endPoint,
    port: 9000,
    useSSL: false,
    accessKey,
    secretKey,
    region: 'us-east-1',
    transportAgent: new Agent({ keepAlive: true, timeout: 6000, maxSockets: 32 }),
  })
  let ready: Promise<void> | undefined
  async function initialize() {
    if (!(await client.bucketExists(bucket))) {
      try {
        await client.makeBucket(bucket, 'us-east-1')
      } catch (error) {
        if (!(await client.bucketExists(bucket))) throw error
      }
    }
  }
  return {
    async put(key, data) {
      // Lazy initialization also lets the game start if storage is temporarily unavailable.
      ready ??= initialize().catch((err) => {
        ready = undefined
        throw err
      })
      await ready
      await client.putObject(bucket, key, data, data.length, { 'Content-Type': 'image/webp' })
    },
    async get(key) {
      const stream = await client.getObject(bucket, key)
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of stream) {
        size += chunk.length
        if (size > 1024 * 1024) throw new Error('Invalid avatar size')
        chunks.push(chunk)
      }
      return Buffer.concat(chunks, size)
    },
    async remove(key) {
      await client.removeObject(bucket, key)
    },
  }
}
