import { useEffect, useState } from 'react'
import type { Api } from '../shared/api'
import { request } from './api'

function newTabId() {
  // randomUUID requires HTTPS. Local network previews can still use getRandomValues.
  if (crypto.randomUUID) return crypto.randomUUID()
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join(
    '-',
  )
}

export function OnlineCount({ userId }: { userId?: string }) {
  const [count, setCount] = useState<number>()
  // Reuse the tab token on sign-in and sign-out so the previous identity is replaced.
  const [tab] = useState(newTabId)
  useEffect(() => {
    let timer: number
    let current: AbortController | undefined
    const path = '/api/presence'
    function stop() {
      clearTimeout(timer)
      current?.abort()
      current = undefined
    }
    function leave() {
      if (!current) return
      stop()
      const body = JSON.stringify({ tab, active: false })
      const blob = new Blob([body], { type: 'application/json' })
      if (!navigator.sendBeacon?.(path, blob)) {
        void fetch(path, { method: 'POST', body: blob, keepalive: true }).catch(() => {})
      }
    }
    async function update() {
      if (document.hidden) return leave()
      stop()
      const controller = new AbortController()
      current = controller
      try {
        const data = await request<Api['POST /api/presence']>(
          path,
          { tab, active: true },
          'POST',
          controller.signal,
        )
        if (!controller.signal.aborted) setCount(data.count)
      } catch {
        if (!controller.signal.aborted) setCount(undefined)
      }
      if (!controller.signal.aborted) timer = window.setTimeout(update, 7000)
    }
    function offline() {
      stop()
      setCount(undefined)
    }
    const resume = (e: PageTransitionEvent) => {
      if (e.persisted) void update()
    }
    document.addEventListener('visibilitychange', update)
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', resume)
    window.addEventListener('online', update)
    window.addEventListener('offline', offline)
    void update()
    return () => {
      stop()
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('online', update)
      window.removeEventListener('offline', offline)
    }
  }, [tab, userId])
  const label = count === undefined ? 'Число игроков сейчас недоступно' : 'Сейчас на сайте — ' + count
  return (
    <span
      className="online-count"
      data-count={count}
      role="status"
      aria-live="off"
      aria-label={label}
      title={label}
    >
      <b>{count ?? '—'}</b>
      <span>онлайн</span>
    </span>
  )
}
