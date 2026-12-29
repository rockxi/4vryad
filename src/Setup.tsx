import { useEffect, useState } from 'react'
import {
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  DiceFiveIcon,
  GlobeHemisphereWestIcon,
  EyeIcon,
  MagnifyingGlassIcon,
  LinkIcon,
  LockKeyIcon,
  PlayIcon,
  PlusIcon,
  RobotIcon,
  TrophyIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import type { Api, LobbyRoom, Room } from '../shared/api'
import { levels, type Choice, type Level } from './game'
import type { TimeControl } from '../shared/clock'
import { ModeButton, modeText } from './Modes'
import { request } from './api'
import { miniApp } from './telegram'
import { RatingChoice, ratingText } from './RatingChoice'
import { Avatar } from './Avatar'
import { OfferClock } from './Clocks'

export function Chip({ color }: { color: Choice }) {
  return color === 'random' ? (
    <DiceFiveIcon className="dice" size={29} weight="fill" />
  ) : (
    <i aria-hidden="true" className={'chip ' + color} />
  )
}

type SetupProps = {
  timeControl: TimeControl
  chooseMode: () => void
  online: boolean
  setOnline: (on: boolean) => void
  level: Level
  setLevel: (v: Level) => void
  choice: Choice
  setChoice: (v: Choice) => void
  privateRoom: boolean
  setPrivate: (v: boolean) => void
  rated: boolean
  setRated: (value: boolean) => void
  start: () => void
  openRooms: () => void
  openWatch: () => void
  tournaments: () => void
  competing: boolean
  busy: boolean
}
export function Setup(p: SetupProps) {
  if (p.competing)
    return (
      <section className="panel stack setup">
        <h1>Мой турнир</h1>
        <p className="muted">Вы участвуете в турнире. Ваша следующая партия откроется автоматически.</p>
        <button className="start" onClick={p.tournaments}>
          <TrophyIcon weight="fill" />К турниру
        </button>
      </section>
    )
  return (
    <section className="panel setup">
      <h1>Новая игра</h1>
      {!p.online && <img className="mascot" src="/bot.png" alt="" />}
      <div className="segments game-tabs" role="group" aria-label="Соперник">
        <button aria-pressed={p.online} onClick={() => p.setOnline(true)}>
          <UsersIcon weight="fill" />
          Онлайн
        </button>
        <button disabled={p.busy} onClick={p.tournaments}>
          <TrophyIcon className="tournament-icon" weight="fill" />
          Турниры
        </button>
        <button aria-pressed={!p.online} onClick={() => p.setOnline(false)}>
          <RobotIcon weight="fill" />С ботом
        </button>
      </div>
      <ModeButton value={p.timeControl} onClick={p.chooseMode} />
      {!p.online ? (
        <div className="field">
          <h3>Сложность</h3>
          <div className="options difficulty">
            {levels.map((name, i) => (
              <button
                key={name}
                onClick={() => p.setLevel((i + 1) as Level)}
                aria-pressed={p.level === i + 1}
              >
                <span className={'signal s' + i} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {name}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="field">
          <h3>Комната</h3>
          <div className="options privacy">
            <button aria-pressed={!p.privateRoom} onClick={() => p.setPrivate(false)}>
              <GlobeHemisphereWestIcon weight="fill" />
              Открытая
            </button>
            <button aria-pressed={p.privateRoom} onClick={() => p.setPrivate(true)}>
              <LockKeyIcon weight="fill" />
              По коду
            </button>
          </div>
          <RatingChoice rated={p.rated} setRated={p.setRated} />
        </div>
      )}
      <div className="field">
        <h3>Цвет фишек</h3>
        <div className="options colors">
          {(['white', 'black', 'random'] as const).map((color, i) => (
            <button key={color} onClick={() => p.setChoice(color)} aria-pressed={p.choice === color}>
              <Chip color={color} />
              {['Белые', 'Чёрные', 'Любой'][i]}
            </button>
          ))}
        </div>
      </div>
      <button className="start" onClick={p.start} disabled={p.busy}>
        {p.online ? (
          <>
            <PlusIcon weight="bold" />
            Создать комнату
          </>
        ) : (
          <>
            <PlayIcon weight="fill" />
            Начать игру
          </>
        )}
      </button>
      {p.online && (
        <div className="roomsButton">
          <button
            className="plain"
            onClick={p.openRooms}
            aria-label="Найти комнату или ввести код"
            title="Найти комнату или ввести код"
          >
            <MagnifyingGlassIcon weight="bold" /> Найти комнату
          </button>
          <button className="plain" onClick={p.openWatch} disabled={p.busy}>
            <EyeIcon weight="fill" /> Смотреть
          </button>
        </div>
      )}
    </section>
  )
}

export function RoomFinder({
  initial,
  join,
  busy,
}: {
  initial: string
  join: (code: string) => void
  busy: boolean
}) {
  const [code, setCode] = useState(initial)
  const [preview, setPreview] = useState<LobbyRoom>()
  const [previewError, setPreviewError] = useState('')
  useEffect(() => {
    setPreview(undefined)
    setPreviewError('')
    if (code.length !== 6) return
    let active = true
    request<Api['GET /api/rooms/:code/preview']>('/api/rooms/' + code + '/preview')
      .then(({ room }) => {
        if (active) setPreview(room)
      })
      .catch((err) => {
        if (active) setPreviewError(err.message)
      })
    return () => {
      active = false
    }
  }, [code])
  const [rooms, setRooms] = useState<LobbyRoom[]>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let ended = false,
      timer: number
    async function load() {
      try {
        const result = await request<Api['GET /api/rooms']>('/api/rooms')
        if (!ended) {
          setRooms(result.rooms)
          setFailed(false)
        }
      } catch {
        if (!ended) setFailed(true)
      }
      if (!ended) timer = window.setTimeout(load, 5000)
    }
    void load()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [])
  return (
    <div className="stack">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (preview?.code === code) join(code)
        }}
      >
        <label htmlFor="code">Код комнаты</label>
        <div className="inline">
          <input
            id="code"
            type="text"
            required
            minLength={6}
            maxLength={6}
            placeholder="6 символов"
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
          />
          <button className="primary" disabled={busy || preview?.code !== code}>
            Войти
          </button>
        </div>
        {code.length === 6 && (
          <div className="preview-room" role="status">
            {preview?.code === code ? (
              <>
                <b>{preview.host.name}</b> · {modeText(preview)} · {ratingText(preview.rated)}
              </>
            ) : (
              previewError || 'Ищем комнату…'
            )}
          </div>
        )}
      </form>
      <h3>Открытые комнаты</h3>
      {failed ? (
        <p className="error">Не удалось обновить список</p>
      ) : !rooms ? (
        <p>Ищем соперников…</p>
      ) : rooms.length === 0 ? (
        <p className="muted">Открытых комнат пока нет. Создайте свою или введите код друга.</p>
      ) : (
        rooms.map((r) => (
          <button key={r.code} className="secondary room" onClick={() => join(r.code)} disabled={busy}>
            <Chip color={r.hostColor} />
            <span>
              {r.host.name}
              <small>{modeText(r)}</small>
              <small>{ratingText(r.rated)}</small>
            </span>
            <small>{r.host.rating} Elo</small>
            <ArrowRightIcon weight="bold" />
          </button>
        ))
      )}
      <p className="muted">В партиях без рейтинга результат сохраняется в истории, а Elo не меняется.</p>
    </div>
  )
}
export function Waiting({
  room,
  leave,
  busy,
  serverOffsetMs,
}: {
  room: Room
  leave: () => void
  busy: boolean
  serverOffsetMs?: number
}) {
  const [copied, setCopied] = useState('')
  async function copy(type: 'url' | 'code') {
    try {
      await navigator.clipboard.writeText(
        type === 'url'
          ? (miniApp ? 'https://t.me/vryad4_bot?start=' : location.origin + '/?room=') + room.code
          : room.code,
      )
      setCopied(type)
    } catch {
      setCopied('failed')
    }
    setTimeout(() => setCopied(''), 2400)
  }
  const invited = room.invited
  const canShare = !invited || !room.isPrivate
  return (
    <section className={'panel waiting stack' + (invited ? ' waiting-challenge' : '')}>
      <h1>{invited ? 'Вызов отправлен' : 'Ждём соперника'}</h1>
      {invited && (
        <div className="waiting-rival">
          <Avatar player={invited} className="list-avatar" />
          <div>
            <bdi>{invited.name}</bdi>
            <small>{invited.rating} Elo</small>
          </div>
          {room.expiresAt && (
            <div className="waiting-deadline">
              <small>На ответ</small>
              <OfferClock expiresAt={Date.parse(room.expiresAt)} offset={serverOffsetMs} />
            </div>
          )}
        </div>
      )}
      <strong className="waiting-mode">
        {modeText(room)} <span>{ratingText(room.rated)}</span>
      </strong>
      <p className="muted">
        {invited ? (
          room.isPrivate ? (
            'Закрытая комната. Сыграть может только приглашённый игрок.'
          ) : (
            'Открытая комната. Место может занять любой игрок.'
          )
        ) : (
          <>
            {room.isPrivate
              ? 'Войти можно по ссылке или коду.'
              : 'За открытой партией могут наблюдать гости.'}{' '}
            Игра начнётся, когда подключится второй игрок.
          </>
        )}
      </p>
      {canShare && (
        <>
          <div className="stack waiting-share">
            <button
              className="code"
              onClick={() => copy('code')}
              aria-label={'Скопировать код ' + room.code}
            >
              <b>{room.code}</b>
              {copied === 'code' ? <CheckIcon weight="bold" /> : <CopyIcon weight="bold" />}
            </button>
            <button
              className="primary"
              onClick={() => copy('url')}
              aria-label={copied === 'url' ? 'Ссылка скопирована' : 'Скопировать ссылку'}
              title="Скопировать ссылку"
            >
              {copied === 'url' ? <CheckIcon weight="bold" /> : <LinkIcon weight="bold" />}
              {!invited && (copied === 'url' ? 'Ссылка скопирована' : 'Скопировать ссылку')}
            </button>
          </div>
          {copied === 'failed' && (
            <p className="error">Буфер обмена недоступен. Передайте код вручную.</p>
          )}
        </>
      )}
      <button className={invited ? 'secondary' : 'plain'} onClick={leave} disabled={busy}>
        {invited ? 'Отозвать вызов' : 'Закрыть комнату'}
      </button>
    </section>
  )
}
