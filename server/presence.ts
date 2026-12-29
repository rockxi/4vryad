import { randomUUID } from 'node:crypto'
import type { Express } from 'express'
import { HttpError } from './db.ts'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const guestCookie = 'four_visitor'

// One application process serves both domains and the Mini App. A tab has a
// short lease, while a player can have several tabs and authenticated sessions.
export class Presence {
  private tabs = new Map<string, { owner: string; timeout: NodeJS.Timeout }>()
  private players = new Map<string, number>()

  online(id: string) {
    return this.players.has(id)
  }

  update(tab: string, owner: string | null) {
    const previous = this.tabs.get(tab)
    if (previous) {
      clearTimeout(previous.timeout)
      this.tabs.delete(tab)
      const remaining = this.players.get(previous.owner)! - 1
      if (remaining) this.players.set(previous.owner, remaining)
      else this.players.delete(previous.owner)
    }
    if (owner) {
      const timeout = setTimeout(() => this.update(tab, null), 25_000)
      timeout.unref()
      this.tabs.set(tab, { owner, timeout })
      this.players.set(owner, (this.players.get(owner) ?? 0) + 1)
    }
    return this.players.size
  }
}

export function registerPresence(app: Express, secure: boolean) {
  const presence = new Presence()
  app.post('/api/presence', (req, res) => {
    const { tab, active } = req.body
    if (
      typeof tab !== 'string' ||
      !uuid.test(tab) ||
      typeof active !== 'boolean' ||
      Object.keys(req.body).length !== 2
    )
      throw new HttpError(400, 'Проверьте данные вкладки')

    let owner = res.locals.user?.id
    if (active && !owner) {
      const visitor = req.headers.cookie
        ?.split(';')
        .map((value) => value.trim())
        .find((value) => value.startsWith(guestCookie + '='))
        ?.slice(guestCookie.length + 1)
      const known = visitor && uuid.test(visitor)
      const id = known ? visitor : randomUUID()
      if (!known) {
        res.cookie(guestCookie, id, {
          httpOnly: true,
          secure,
          sameSite: 'lax',
          path: '/api/presence',
        })
      }
      owner = 'guest:' + id
    }
    res.json({ count: presence.update(tab, active ? owner : null) })
  })
  return presence
}
