import { useEffect, useState } from 'react'
import { CaretLeftIcon, CaretRightIcon, EyeIcon, LinkIcon, BroadcastIcon } from '@phosphor-icons/react'
import type { Api } from '../shared/api'
import { request } from './api'
import { Chip } from './Setup'
import { modeText } from './Modes'
import { miniApp } from './telegram'
import { ratingText } from './RatingChoice'

export function WatchList({ watch, busy }: { watch: (code: string) => void; busy: boolean }) {
  const [page, setPage] = useState(0)
  const [data, setData] = useState<Api['GET /api/watch']>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let timer: number
    async function update() {
      try {
        const result = await request<Api['GET /api/watch']>('/api/watch?page=' + page)
        if (!active) return
        setData(result)
        setFailed(false)
        if (page && !result.rooms.length) setPage(page - 1)
      } catch {
        if (active) setFailed(true)
      }
      if (active) timer = window.setTimeout(update, 4500)
    }
    setData(undefined)
    void update()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [page])

  return (
    <div className="stack watch-list">
      {failed ? (
        <p className="error">Не удалось обновить список. Пробуем снова…</p>
      ) : !data ? (
        <p className="muted">Ищем открытые партии…</p>
      ) : !data.rooms.length ? (
        <div className="watch-empty">
          <BroadcastIcon weight="duotone" />
          <h3>Сейчас нет открытых партий</h3>
          <p className="muted">Когда два игрока начнут игру в открытой комнате, она появится здесь.</p>
        </div>
      ) : (
        <>
          <p className="muted">Выберите партию. Смотреть можно без регистрации.</p>
          {data.rooms.map((room) => (
            <button
              key={room.code}
              disabled={busy}
              className="live-room"
              onClick={() => watch(room.code)}
            >
              {(['white', 'black'] as const).map((color) => {
                const player = room.hostColor === color ? room.host : room.guest
                return (
                  <span className="live-player" key={color}>
                    <Chip color={color} />
                    <strong>{player.name}</strong>
                    <small>{player.rating} Elo</small>
                  </span>
                )
              })}
              <span className="live-info">
                <small>
                  {modeText(room)}
                  <br />
                  Ход {room.moves + 1} · {ratingText(room.rated)}
                </small>
                <span>
                  <EyeIcon weight="fill" /> Смотреть
                </span>
              </span>
            </button>
          ))}
        </>
      )}
      {(page > 0 || data?.more) && (
        <div className="row">
          <button
            className="secondary"
            aria-label="Назад"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            <CaretLeftIcon />
          </button>
          {page + 1}
          <button
            className="secondary"
            aria-label="Далее"
            disabled={!data?.more}
            onClick={() => setPage(page + 1)}
          >
            <CaretRightIcon />
          </button>
        </div>
      )}
    </div>
  )
}

export function ShareWatch({ code, notify }: { code: string; notify: (text: string) => void }) {
  async function copy() {
    const link = miniApp
      ? 'https://t.me/vryad4_bot?startapp=watch_' + code
      : location.origin + '/?watch=' + code
    try {
      await navigator.clipboard.writeText(link)
      notify('Ссылка для зрителей скопирована')
    } catch {
      notify('Ссылка для зрителей — ' + link)
    }
  }
  return (
    <button
      className="secondary share-watch"
      aria-label="Скопировать ссылку для зрителей"
      title="Скопировать ссылку для зрителей"
      onClick={copy}
    >
      <LinkIcon weight="bold" />
    </button>
  )
}
