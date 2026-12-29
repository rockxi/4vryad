import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ArrowsInIcon,
  ArrowsOutIcon,
  ArrowCounterClockwiseIcon,
  BookOpenIcon,
  CubeIcon,
  GearSixIcon,
  GridNineIcon,
  HandSwipeRightIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  TrophyIcon,
  UserIcon,
  XIcon,
} from '@phosphor-icons/react'
import '@fontsource-variable/nunito'
import '@fontsource-variable/rubik'
import './style.css'
import { type Api, type Room, type User } from '../shared/api'
import { turn } from '../shared/game'
import Board3D, { defaultModel } from './board/Board3D'
import { request, ApiError } from './api'
import {
  useLocal,
  useSaved,
  pick,
  flip,
  demo,
  enableSound,
  clickSound,
  type Level,
  type Choice,
} from './game'
import { Setup, RoomFinder, Waiting } from './Setup'
import { Auth, Profile, Admin, Leaderboard } from './Accounts'
import { Customize, type Theme } from './Customize'
import { Match, Guide } from './Match'

const titles = {
  auth: 'Аккаунт',
  profile: 'Мой профиль',
  admin: 'Пользователи',
  rating: 'Рейтинг игроков',
  guide: 'Как играть',
  rooms: 'Найти комнату',
  quit: 'Завершить игру?',
}
type DialogName = keyof typeof titles
const invited = new URL(location.href).searchParams.get('room')?.toUpperCase() ?? ''
const invitation = /^[A-Z0-9]{6}$/.test(invited) ? invited : ''

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [room, setRoom] = useState<Room | null>(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [offline, setOffline] = useState(false)
  const [notice, notify] = useState('')
  const [modal, open] = useState<DialogName | null>(null)
  const [pending, setPending] = useState('')
  const [online, setOnline] = useState(!!invitation)
  const [level, setLevel] = useSaved<Level>('level', 2)
  const [choice, setChoice] = useSaved<Choice>('color', 'white')
  const [privateRoom, setPrivate] = useState(false)
  const [settings, customize] = useState(false)
  const [model, changeModel] = useSaved('model', defaultModel)
  const [theme, setTheme] = useSaved<Theme>('theme', 'sky')
  const [photo, upload] = useSaved('photo', '')
  const [sound, setSound] = useSaved('sound', true)
  const [view, setView] = useState<{ type: 'reset' | 'top'; id: number }>({ type: 'reset', id: 0 })
  const [big, expand] = useState(false)
  const ai = useLocal()
  const { local } = ai
  const match = room ?? local
  const moves = room?.moves ?? local?.moves.length ?? 0
  const previous = useRef(moves)
  const board = settings && !moves ? demo : (match?.board ?? demo)
  const myColor = room
    ? room.host.id === user?.id
      ? room.hostColor
      : flip(room.hostColor)
    : (local?.color ?? 'white')
  const next = match ? turn(match.board) : myColor
  const canPlay =
    !!match &&
    !match.winner &&
    (!room || room.status === 'playing') &&
    myColor === next &&
    !busy &&
    !settings
  const look = (type: 'reset' | 'top') => setView((v) => ({ id: v.id + 1, type }))
  const close = () => {
    setPending('')
    open(null)
  }
  const reset = () => {
    setOffline(false)
    setRoom(null)
    ai.end()
    expand(false)
    look('reset')
    close()
  }
  function showError(error: unknown) {
    notify(error instanceof Error ? error.message : 'Не удалось выполнить запрос')
  }
  useEffect(() => {
    if (!notice) return
    const timeout = setTimeout(() => notify(''), 4200)
    return () => clearTimeout(timeout)
  }, [notice])
  useEffect(() => {
    if (sound && moves > previous.current) clickSound(moves % 2 === 0)
    previous.current = moves
  }, [moves, sound])
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !modal) {
        expand(false)
        customize(false)
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [modal])
  const playing = !!local || room?.status === 'playing'
  useEffect(() => {
    if (settings) {
      if (innerHeight < 610) document.querySelector('aside')?.scrollIntoView({ block: 'start' })
      return
    }
    if (playing && !match?.winner) {
      if (innerHeight < 530 && innerWidth < 610) expand(true)
      window.scrollTo(0, 0)
    }
  }, [playing, settings, match?.winner])
  useEffect(() => {
    if (match?.winner || room?.status === 'cancelled') {
      expand(false)
      if (innerWidth < 610 && innerHeight < 610)
        requestAnimationFrame(() =>
          document.querySelector('aside')?.scrollIntoView({ block: 'nearest' }),
        )
    }
  }, [match?.winner, room?.status])
  function accept(r: Room) {
    setRoom(r)
    setOffline(false)
    if (r.status === 'finished') {
      const current = r.host.id === user?.id ? r.host : r.guest
      if (current) setUser((u) => (u && u.id === current.id ? { ...u, ...current } : u))
    }
  }
  function signedOut() {
    setOffline(false)
    setUser(null)
    if (room) {
      setRoom(null)
      expand(false)
    }
    close()
  }
  async function onlineAction(path: string, body: unknown = {}, newRoom = false) {
    if (busy) return
    setBusy(true)
    try {
      const { room: r } = await request<{ room: Room }>(path, body)
      if (newRoom) {
        look('reset')
        ai.end()
        customize(false)
        setOnline(true)
      }
      if (r.status === 'cancelled') {
        reset()
        return
      }
      accept(r)
      close()
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        signedOut()
        open('auth')
      }
      showError(error)
    } finally {
      setBusy(false)
    }
  }
  async function enter(action: string, loggedIn = !!user) {
    if (!loggedIn) {
      setPending(action)
      open('auth')
      return
    }
    if (action === 'create')
      await onlineAction('/api/rooms', { hostColor: pick(choice), isPrivate: privateRoom }, true)
    else await onlineAction('/api/rooms/' + action + '/join', {}, true)
  }
  async function me(afterLogin = false) {
    try {
      const state = await request<Api['GET /api/me']>('/api/me')
      setUser(state.user)
      if (state.room) {
        setRoom(state.room)
        setOnline(true)
        ai.end()
        customize(false)
        close()
      } else if (afterLogin) {
        close()
        if (pending) await enter(pending, true)
      } else if (invitation) {
        ai.end()
        open('rooms')
      }
    } catch (error) {
      showError(error)
    } finally {
      setReady(true)
    }
  }
  useEffect(() => {
    if (invitation) history.replaceState(null, '', location.pathname)
    void me()
  }, [])
  useEffect(() => {
    if (!room || busy || !['waiting', 'playing'].includes(room.status)) return
    let disposed = false,
      timer: number
    async function update(code: string) {
      try {
        const { room: r } = await request<{ room: Room }>('/api/rooms/' + code)
        if (disposed) return
        if (r.moves !== room?.moves || r.status !== room.status) {
          accept(r)
          if (r.status !== 'playing') open(null)
        }
        setOffline(false)
      } catch (error) {
        if (disposed) return
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          signedOut()
          showError(error)
          return
        }
        setOffline(true)
      }
      if (!disposed) timer = window.setTimeout(() => update(code), document.hidden ? 5000 : 1100)
    }
    timer = window.setTimeout(() => update(room.code), 850)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [room, busy])

  function start() {
    if (online) void enter('create')
    else {
      ai.begin(choice, level)
      look('reset')
    }
  }
  function play(cell: number) {
    if (!canPlay) return
    if (board[cell].length >= 5) {
      notify('В стопке уже пять фишек')
      return
    }
    if (room) void onlineAction('/api/rooms/' + room.code + '/move', { cell, moves })
    else ai.move(cell)
  }
  function leave() {
    if (room) void onlineAction('/api/rooms/' + room.code + '/leave', { status: room.status })
    else reset()
  }

  return (
    <div
      className={'app' + (big ? ' expanded' : '')}
      onPointerDown={() => {
        if (sound) enableSound()
      }}
    >
      <div
        className={'scenery ' + (theme === 'custom' && !photo ? 'sky' : theme)}
        style={theme === 'custom' && photo ? { backgroundImage: 'url(' + photo + ')' } : undefined}
      />
      <header>
        <div className="logo" aria-label="4 в ряд 3D">
          <b>4</b>
          <strong>В РЯД</strong>
          <i>3D</i>
        </div>
        <nav>
          <button className="float" onClick={() => open('rating')} aria-label="Рейтинг">
            <TrophyIcon weight="fill" />
            <span>Рейтинг</span>
          </button>
          <button className="float" onClick={() => open('guide')} aria-label="Как играть">
            <BookOpenIcon weight="fill" />
            <span>Как играть</span>
          </button>
        </nav>
        <div className="actions">
          <button
            aria-label={sound ? 'Выключить звук' : 'Включить звук'}
            title={sound ? 'Выключить звук' : 'Включить звук'}
            className="float round"
            onClick={() => {
              if (!sound) {
                enableSound()
                clickSound(false)
              }
              setSound(!sound)
            }}
          >
            {sound ? <SpeakerHighIcon weight="fill" /> : <SpeakerSlashIcon weight="fill" />}
          </button>
          <button
            className="float round"
            aria-pressed={settings}
            title="Оформление"
            aria-label="Оформление"
            onClick={() => customize(!settings)}
          >
            <GearSixIcon weight="fill" />
          </button>
          <button
            className="float account"
            aria-label={user ? 'Мой профиль' : 'Войти'}
            onClick={() => open(user ? 'profile' : 'auth')}
          >
            <UserIcon weight="fill" />
            <span>{user?.name ?? 'Войти'}</span>
          </button>
        </div>
      </header>
      <main className={match && !settings ? 'in-game' : ''}>
        <aside>
          {settings ? (
            <Customize
              model={model}
              change={changeModel}
              theme={theme}
              setTheme={setTheme}
              custom={photo}
              upload={upload}
              close={() => customize(false)}
            />
          ) : room?.status === 'waiting' ? (
            <Waiting room={room} busy={busy} leave={leave} />
          ) : match ? (
            <Match
              room={room}
              local={local}
              myColor={myColor}
              next={next}
              moves={moves}
              busy={busy}
              quit={() => open('quit')}
              reset={reset}
              replay={() => {
                ai.begin(myColor, local?.level ?? level)
                look('reset')
              }}
            />
          ) : (
            <Setup
              {...{
                online,
                setOnline,
                level,
                setLevel,
                choice,
                setChoice,
                privateRoom,
                setPrivate,
                start,
              }}
              openRooms={() => open('rooms')}
              busy={busy || (!ready && online)}
            />
          )}
        </aside>
        <div className="table">
          <div className="stage">
            <Board3D
              mode={room ? 4 : (local?.level ?? (online ? 4 : level))}
              board={board}
              color={myColor}
              model={model}
              view={view}
              line={match?.line ?? []}
              lastCell={room?.lastCell ?? local?.moves.at(-1)}
              onPlay={canPlay ? play : undefined}
            />
          </div>
          <div className="tools">
            <span className="drag">
              {big && match ? (
                match.winner || room?.status === 'cancelled' ? (
                  'Партия завершена'
                ) : room?.status === 'waiting' ? (
                  'Ждём соперника'
                ) : next === myColor ? (
                  'Ваш ход'
                ) : (
                  'Ход соперника'
                )
              ) : (
                <>
                  <HandSwipeRightIcon weight="bold" />
                  Вращайте поле
                </>
              )}
            </span>
            <div>
              <button
                aria-label={view.type === 'top' ? 'Вид в 3D' : 'Вид сверху'}
                title={view.type === 'top' ? 'Вид в 3D' : 'Вид сверху'}
                onClick={() => look(view.type === 'top' ? 'reset' : 'top')}
              >
                {view.type === 'top' ? <CubeIcon weight="bold" /> : <GridNineIcon weight="fill" />}
              </button>
              <button aria-label="Сбросить ракурс" title="Сбросить ракурс" onClick={() => look('reset')}>
                <ArrowCounterClockwiseIcon weight="bold" />
              </button>
              <button
                aria-label={big ? 'Свернуть' : 'Развернуть поле'}
                title={big ? 'Свернуть' : 'Развернуть поле'}
                onClick={() => expand(!big)}
              >
                {big ? <ArrowsInIcon weight="bold" /> : <ArrowsOutIcon weight="bold" />}
              </button>
            </div>
          </div>
        </div>
      </main>
      {modal && (
        <Dialog.Root
          open
          onOpenChange={(opened) => {
            if (!opened) close()
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="veil" />
            <Dialog.Content className={'dialog ' + modal} aria-describedby={undefined}>
              <div className="row dialog-header">
                <Dialog.Title>{titles[modal]}</Dialog.Title>
                <Dialog.Close className="close" aria-label="Закрыть">
                  <XIcon weight="bold" />
                </Dialog.Close>
              </div>
              {modal === 'auth' && (
                <>
                  {pending && (
                    <p className="authNote">
                      Чтобы {pending === 'create' ? 'создать комнату' : 'присоединиться к партии'},
                      войдите или зарегистрируйтесь.
                    </p>
                  )}
                  <Auth onSuccess={() => void me(true)} />
                </>
              )}
              {modal === 'profile' && user && (
                <Profile
                  user={user}
                  onAdmin={() => open('admin')}
                  onLogout={() => void request('/api/logout', {}).then(signedOut).catch(showError)}
                />
              )}
              {modal === 'admin' && user?.admin && <Admin />}
              {modal === 'rating' && <Leaderboard user={user} />}
              {modal === 'guide' && <Guide close={close} />}
              {modal === 'rooms' && (
                <RoomFinder initial={invitation} join={(code) => void enter(code)} busy={busy} />
              )}
              {modal === 'quit' && (
                <div className="stack">
                  <p>
                    {room
                      ? 'Если сдаться, вам засчитают поражение и пересчитают рейтинг Elo.'
                      : 'Партия с ботом не влияет на рейтинг. Вернуться к ней после выхода не получится.'}
                  </p>
                  <button className="primary" onClick={close}>
                    Продолжить игру
                  </button>
                  <button className="danger" disabled={busy} onClick={leave}>
                    {room ? 'Сдаться' : 'Завершить игру'}
                  </button>
                </div>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
      {(notice || offline) && (
        <div role="alert" className="toast">
          {notice || 'Восстанавливаем соединение…'}
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
