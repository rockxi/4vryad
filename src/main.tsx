import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ArrowsInIcon,
  ArrowsOutIcon,
  ArrowCounterClockwiseIcon,
  ArrowLeftIcon,
  BookOpenIcon,
  CubeIcon,
  GearSixIcon,
  PaletteIcon,
  GridNineIcon,
  HandSwipeRightIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  TrophyIcon,
  UserIcon,
  UsersThreeIcon,
  XIcon,
} from '@phosphor-icons/react'
import '@fontsource-variable/nunito'
import '@fontsource-variable/rubik'
import '@fontsource-variable/unbounded'
import '@fontsource-variable/oswald'
import '@fontsource-variable/onest'
import './style.css'
import type { Api, RematchAction, Room, User } from '../shared/api'
import { turn } from '../shared/game'
import Board3D, { defaultModel, type Skin } from './board/Board3D'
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
import { Avatar, useAvatarSync } from './Avatar'
import { Customize, type Theme } from './Customize'
import { Match, Guide } from './Match'
import { WatchList } from './Watch'
import { Chat } from './Chat'
import { OnlineCount } from './OnlineCount'
import {
  useFriends,
  FriendsPanel,
  FriendActions,
  FriendNotice,
  ChallengeForm,
  type Person,
} from './Friends'
import { initialTournament, useTournament, entrant, currentMatch } from './useTournament'
import { matchName } from '../shared/bracket'
import { PlayerNavigation, profileLink, type PlayerPage } from './PlayerLink'

import { CompactClocks } from './Clocks'
import { ModePicker } from './Modes'
import { control, type TimeControl } from '../shared/clock'
import { Looks, looks, Wordmark } from './Looks'
import {
  cleanLaunch,
  signInTelegram,
  telegramRoom,
  useTelegram,
  miniApp,
  openRequests,
  openMentions,
} from './telegram'
import './themes.css'
import './social.css'
import './friends.css'
import './industrial.css'
import './presence.css'
const Tournaments = lazy(() => import('./Tournaments').then((m) => ({ default: m.Tournaments })))
const PlayerPanel = lazy(() => import('./PlayerPanel'))
const initialPlayer = profileLink()

const TelegramApproval = lazy(() =>
  import('./TelegramLogin').then((m) => ({ default: m.TelegramApproval })),
)

const titles = {
  modes: 'Режим игры',
  auth: 'Аккаунт «4 в ряд 3D»',
  approve: 'Вход на сайт',
  profile: 'Мой профиль',
  player: 'Профиль игрока',
  friends: 'Друзья',
  challenge: 'Вызов на бой',
  admin: 'Пользователи',
  rating: 'Рейтинг игроков',
  guide: 'Как играть',
  rooms: 'Найти комнату',
  watch: 'Идут сейчас',
  quit: 'Завершить игру?',
}
type DialogName = keyof typeof titles
const invited = (new URL(location.href).searchParams.get('room') ?? telegramRoom ?? '').toUpperCase()
const invitation = /^[A-Z0-9]{6}$/.test(invited) ? invited : ''

const watchLink =
  new URL(location.href).searchParams.get('watch') ??
  telegramRoom?.match(/^watch_([a-z0-9]{6})$/i)?.[1] ??
  ''

const wideScreen = window.matchMedia('(min-width: 1024px) and (min-height: 540px)')
// Large foldable phones and zoomed-out mobile WebViews can match the desktop width.
const phone =
  (navigator as Navigator & { userAgentData?: { mobile: boolean } }).userAgentData?.mobile ||
  /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(navigator.userAgent)

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [room, setRoom] = useState<Room | null>(null)
  const [watching, setWatching] = useState(false)
  const [page, setPage] = useState(initialTournament)
  const [competing, setCompeting] = useState<string | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [wide, setWide] = useState(wideScreen.matches)
  const [collapsed, setCollapsed] = useState(false)
  const [dockTarget, setDockTarget] = useState<HTMLDivElement | null>(null)
  const [stickerTarget, setStickerTarget] = useState<HTMLSpanElement | null>(null)
  const [boardStage, setBoardStage] = useState<HTMLDivElement | null>(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [offline, setOffline] = useState(false)
  const [notice, notify] = useState('')
  const [modal, open] = useState<DialogName | null>(initialPlayer ? 'player' : null)
  useAvatarSync(user, modal === 'profile', setUser)
  const [profiles, setProfiles] = useState<PlayerPage[]>(initialPlayer ? [initialPlayer] : [])
  const [returnTo, setReturnTo] = useState<DialogName | 'chat' | null>(null)
  const profile = modal === 'player' ? profiles.at(-1) : undefined
  const contacts = useFriends(user?.id, !!profile || modal === 'friends', notify)
  const [duel, setDuel] = useState<{ person: Person; from: 'player' | 'friends' }>()
  const [startLink, setStartLink] = useState(false)
  const [pending, setPending] = useState('')
  const [inviteCode, setInviteCode] = useState(invitation)
  const [level, setLevel] = useSaved<Level>('level', 2)
  const [choice, setChoice] = useSaved<Choice>('color', 'white')
  const [privateRoom, setPrivate] = useState(false)
  const [rated, setRated] = useState(true)
  const [settings, customize] = useState<false | 'looks' | 'edit'>(false)
  const [serverOffsetMs, setOffset] = useState(0)
  const [timeControl, setControl] = useSaved<TimeControl>('timeControl', control())
  const [savedSkin, setSkin] = useSaved<Skin>('skin', 'classic')
  const skin = Object.hasOwn(looks, savedSkin) ? savedSkin : 'classic'
  useLayoutEffect(() => {
    document.documentElement.dataset.skin = skin
    document.body.style.backgroundColor = looks[skin].accent
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', looks[skin].accent)
  }, [skin])
  const [model, changeModel] = useSaved('model', defaultModel)
  const [theme, setTheme] = useSaved<Theme>('theme', 'sky')
  const [photo, upload] = useSaved('photo', '')
  const [sound, setSound] = useSaved('sound', true)
  const [view, setView] = useState<{ type: 'reset' | 'top'; id: number }>({ type: 'reset', id: 0 })
  const [big, expand] = useState(false)
  const ai = useLocal(user)
  const { local } = ai
  const [online, setOnline] = useState(!local || !!invitation)
  const match = room ?? local
  const showTournaments = page !== null && !match && !settings
  const visibleCode = room?.tournament || page
  const tournament = useTournament(visibleCode)
  const other = useTournament(competing && competing !== visibleCode ? competing : null)
  const active = competing && competing !== visibleCode ? other : tournament
  const pairing = active.data && currentMatch(active.data, user?.id)
  const stage = tournament.data?.matches.find((m) => m.room === room?.code)
  const docked = wide && !phone && !match && !settings && !big && !showTournaments
  const showDock = docked && !collapsed
  useEffect(() => {
    const resize = () => setWide(wideScreen.matches)
    wideScreen.addEventListener('change', resize)
    return () => wideScreen.removeEventListener('change', resize)
  }, [])
  useEffect(() => {
    if (docked && chatOpen) {
      setCollapsed(false)
      setChatOpen(false)
    }
  }, [docked, chatOpen])
  const moves = room?.moves ?? local?.moves.length ?? 0
  const previous = useRef(moves)
  const board = match?.board ?? demo
  const myColor = watching
    ? 'white'
    : room
      ? room.host.id === user?.id
        ? room.hostColor
        : flip(room.hostColor)
      : (local?.color ?? 'white')
  const next = match ? turn(match.board) : myColor
  const canPlay =
    !!match &&
    !watching &&
    !match.winner &&
    (!room || room.status === 'playing') &&
    myColor === next &&
    !busy &&
    !settings
  const look = (type: 'reset' | 'top') => setView((v) => ({ id: v.id + 1, type }))
  const close = () => {
    setStartLink(false)
    setInviteCode('')
    setPending('')
    open(null)
  }
  function visitPlayer(id: string) {
    if (profile?.id === id && !profile.replay) return
    if (!profile) setReturnTo(chatOpen ? 'chat' : modal)
    setChatOpen(false)
    setProfiles((stack) => [...(profile ? stack.slice(-9) : []), { id, tab: 'games', page: 0 }])
    open('player')
  }
  function updateProfile(update: Partial<PlayerPage>) {
    setProfiles((stack) => stack.map((p, i) => (i === stack.length - 1 ? { ...p, ...update } : p)))
  }
  function backProfile() {
    if (profile?.replay)
      updateProfile({ replay: undefined, selected: profile.replay.code + '.' + profile.replay.round })
    else if (profiles.length > 1) setProfiles((stack) => stack.slice(0, -1))
    else if (returnTo === 'chat') {
      close()
      setChatOpen(true)
    } else if (returnTo) open(returnTo)
    else close()
  }
  const reset = () => {
    setWatching(false)
    setChatOpen(false)
    setOffline(false)
    setRoom(null)
    ai.end()
    expand(false)
    look('reset')
    close()
  }
  function tournaments(code: string | null) {
    if (room?.tournament && !watching) tournament.update()
    reset()
    customize(false)
    setPage(code)
    window.scrollTo(0, 0)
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
      if (e.key === 'Escape' && !modal && !chatOpen && !e.defaultPrevented) {
        expand(false)
        customize(false)
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [modal, chatOpen])
  const live = (!!local && !local.winner) || room?.status === 'playing'
  const playing = !watching && live
  const unavailable = competing
    ? 'Вызовы доступны после участия в турнире.'
    : watching
      ? 'Для вызова выйдите из режима наблюдения.'
      : room?.status === 'waiting'
        ? 'У вас уже есть комната. Сначала закройте её.'
        : playing
          ? 'Вызовы доступны после завершения партии.'
          : busy
            ? 'Дождитесь завершения запроса.'
            : ''
  function showFriends(requests = false) {
    contacts.setTab(requests || contacts.count ? 'requests' : 'list')
    contacts.setQuery('')
    setChatOpen(false)
    open('friends')
  }
  const interactions = {
    contacts,
    unavailable,
    requests: () => showFriends(true),
    challenge: (person: Person) => {
      if (unavailable) return
      setDuel({ person, from: profile ? 'player' : 'friends' })
      open('challenge')
    },
  }
  const inChatRoom = !watching && room && (room.status === 'playing' || room.status === 'finished')
  const canChat = !match || !!inChatRoom || room?.status === 'waiting'
  const launchHandled = useRef(false)
  useEffect(() => {
    if (!ready || launchHandled.current || !user || modal) return
    launchHandled.current = true
    if (openRequests) showFriends(true)
    else if (openMentions && canChat) setChatOpen(true)
  }, [ready, user, modal, canChat])
  useTelegram(
    playing,
    looks[skin].accent,
    chatOpen
      ? () => setChatOpen(false)
      : profile
        ? backProfile
        : modal === 'challenge' && duel
          ? () => open(duel.from)
          : modal
            ? close
            : settings
              ? () => customize(false)
              : big
                ? () => expand(false)
                : !playing && match
                  ? exitResult
                  : showTournaments
                    ? () => tournaments(page ? '' : null)
                    : null,
  )
  const showSmallClocks = (big || !!settings) && live && match && match.mode !== 'classic'
  function home() {
    if (playing || busy) return
    customize(false)
    setOnline(true)
    setPage(null)
    window.scrollTo(0, 0)
    if (room?.status === 'waiting') {
      leave()
      return
    }
    exitResult(true)
  }
  useEffect(() => {
    if (settings) {
      if (innerHeight < 610) document.querySelector('aside')?.scrollIntoView({ block: 'start' })
      return
    }
    if (live && !match?.winner) {
      if (innerHeight < 530 && innerWidth < 610) expand(true)
      window.scrollTo(0, 0)
    }
  }, [live, settings, match?.winner])
  useEffect(() => {
    if (match?.winner || room?.status === 'cancelled') {
      setChatOpen(false)
      expand(false)
      customize(false)
      open((m) => (m === 'quit' ? null : m))
      if (innerWidth < 610 && innerHeight < 610)
        requestAnimationFrame(() =>
          document.querySelector('aside')?.scrollIntoView({ block: 'nearest' }),
        )
    }
  }, [match?.winner, room?.status])
  function accept(r: Room) {
    if (room?.code === r.code && r.round > room.round) {
      setChatOpen(false)
      expand(false)
      customize(false)
      look('reset')
      close()
      notify('Реванш начался. Игроки поменялись цветами.')
    }
    setRoom(r)
    setOffline(false)
    if (!watching && r.status === 'finished') {
      const current = r.host.id === user?.id ? r.host : r.guest
      if (current) setUser((u) => (u && u.id === current.id ? { ...u, ...current } : u))
    }
  }
  // A spectator link can be reloaded and shared without a session or exposing a private code.
  const watchedCode = watching ? room?.code : undefined
  useEffect(() => {
    const url = new URL(location.href)
    if (profile) url.searchParams.set('player', profile.id)
    else url.searchParams.delete('player')
    // Only include a replay once the server has confirmed it is public.
    const replay = profile?.replay
    if (replay?.isPrivate === false) url.searchParams.set('game', replay.code + '.' + replay.round)
    else url.searchParams.delete('game')
    if (url.href !== location.href) history.replaceState(null, '', url)
    document.querySelector('.dialog.player-view')?.scrollTo(0, 0)
  }, [profile])
  useEffect(() => {
    if (!ready) return
    const url = new URL(location.href)
    if (watchedCode) url.searchParams.set('watch', watchedCode)
    else url.searchParams.delete('watch')
    const code = room?.tournament || (!match ? page : null)
    if (code !== null) url.searchParams.set('tournament', code || 'all')
    else url.searchParams.delete('tournament')
    if (url.href !== location.href) history.replaceState(null, '', url)
  }, [ready, watchedCode, page, room?.tournament, !!match])

  async function watch(code: string) {
    if (busy) return
    setBusy(true)
    const sentAt = Date.now()
    try {
      const { room: r } = await request<Api['GET /api/rooms/:code/watch']>(
        '/api/rooms/' + code + '/watch',
      )
      setOffset(r.serverNow - (sentAt + Date.now()) / 2)
      setRoom(r)
      setWatching(true)
      setChatOpen(false)
      setOnline(true)
      setOffline(false)
      customize(false)
      ai.end()
      look('reset')
      close()
    } catch (error) {
      showError(error)
    } finally {
      setBusy(false)
    }
  }
  function signedOut() {
    setCompeting(null)
    setWatching(false)
    setChatOpen(false)
    setOffline(false)
    setUser(null)
    if (room) {
      setRoom(null)
      expand(false)
    }
    close()
  }
  async function onlineAction(path: string, body: unknown, after?: 'enter' | 'exit') {
    if (busy || watching) return
    setBusy(true)
    const sentAt = Date.now()
    try {
      const { room: r } = await request<{ room: Room }>(path, body)
      setOffset(r.serverNow - (sentAt + Date.now()) / 2)
      if (after === 'enter') {
        setPage(null)
        contacts.refresh()
        setChatOpen(false)
        look('reset')
        ai.end()
        customize(false)
        setOnline(true)
      }
      if (r.status === 'cancelled' || (after === 'exit' && r.status === 'finished')) {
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
      await onlineAction(
        '/api/rooms',
        { hostColor: pick(choice), isPrivate: privateRoom, rated, ...timeControl },
        'enter',
      )
    else await onlineAction('/api/rooms/' + action + '/join', {}, 'enter')
  }
  async function me(afterLogin = false) {
    try {
      const telegramUser = afterLogin ? null : await signInTelegram()
      const sentAt = Date.now()
      const state = await request<Api['GET /api/me']>('/api/me')
      if (telegramUser && (telegramUser !== state.user?.id || !state.user.telegram))
        throw Error('Не удалось сохранить вход. Откройте игру в приложении Telegram.')
      setUser(state.user)
      setCompeting(state.tournament || null)
      const previousResult =
        state.room?.status === 'finished' &&
        (pending || inviteCode || watchLink || profile || page !== null || (local && !local.winner))
      if (state.room?.reason === 'timeout' && previousResult) {
        const color =
          state.room.host.id === state.user?.id ? state.room.hostColor : flip(state.room.hostColor)
        notify(
          (state.room.winner === color
            ? 'Предыдущая партия выиграна по времени.'
            : 'В предыдущей партии у вас закончилось время.') +
            (state.room.rated === false ? ' Рейтинг не изменился.' : ''),
        )
      }
      if (state.room && !previousResult) {
        setWatching(false)
        setChatOpen(false)
        setOffset(state.room.serverNow - (sentAt + Date.now()) / 2)
        setRoom(state.room)
        setPage(state.room.tournament || null)
        setOnline(true)
        ai.end()
        customize(false)
        close()
      } else if (state.tournament && !watchLink && page === null && !profile) {
        tournaments(state.tournament)
      } else if (afterLogin) {
        close()
        if (pending) await enter(pending, true)
      } else if (telegramUser && telegramRoom === 'link') {
        setStartLink(true)
        open('profile')
      } else if (/^[a-z0-9]{6}$/i.test(watchLink) && !inviteCode && (!local || local.winner)) {
        await watch(watchLink.toUpperCase())
      } else if (inviteCode) {
        open('rooms')
      }
      if (telegramUser && telegramRoom && /^login_[a-f0-9]{32}$/.test(telegramRoom)) open('approve')
    } catch (error) {
      showError(error)
    } finally {
      setReady(true)
    }
  }
  useEffect(() => {
    cleanLaunch()
    void me()
  }, [])
  useEffect(() => {
    if (!active.data || !user) return
    if (entrant(active.data, user.id)) setCompeting(active.data.code)
    else if (active.data.code === competing) setCompeting(null)
  }, [active.data, competing, user?.id])

  // A participant can browse the lobby or observe another pair until their next board is ready.
  const nextBoard = pairing?.room
  useEffect(() => {
    if (!nextBoard || busy || !ready || (!watching && room?.code === nextBoard)) return
    let ended = false,
      timer: number
    async function enterMatch() {
      try {
        const sentAt = Date.now()
        const { room: r } = await request<Api['GET /api/rooms/:code']>('/api/rooms/' + nextBoard)
        if (ended) return
        setOffset(r.serverNow - (sentAt + Date.now()) / 2)
        reset()
        setRoom(r)
        setPage(r.tournament || null)
        setOnline(true)
        customize(false)
        window.scrollTo(0, 0)
        notify('')
      } catch (error) {
        if (ended) return
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          signedOut()
          showError(error)
          return
        }
        setOffline(true)
        timer = window.setTimeout(enterMatch, 1500)
      }
    }
    void enterMatch()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [nextBoard, ready, busy, watching, room?.code, user?.id])
  useEffect(() => {
    if (!room || busy || room.status === 'cancelled') return
    if (!watching && room.status === 'finished' && room.canRematch === false) return
    let disposed = false,
      timer: number
    async function update(code: string) {
      try {
        const sentAt = Date.now()
        const { room: r } = await request<{ room: Room }>(
          '/api/rooms/' + code + (watching ? '/watch' : ''),
        )
        if (disposed || !room) return
        if (room.status === 'waiting' && room.expiresAt && r.status === 'cancelled') {
          reset()
          contacts.refresh()
          notify(
            Date.parse(room.expiresAt) <= r.serverNow
              ? 'Время на ответ истекло'
              : 'Вызов больше не активен',
          )
          return
        }
        const changedRound = r.round !== room.round
        const changedOffer = r.rematch?.id !== room.rematch?.id
        if (changedOffer || (r.status === 'playing' && r.mode !== 'classic'))
          setOffset(r.serverNow - (sentAt + Date.now()) / 2)
        if (
          r.moves !== room.moves ||
          r.status !== room.status ||
          changedRound ||
          changedOffer ||
          r.canRematch !== room.canRematch
        ) {
          if (room.rematch && !r.rematch && !changedRound && r.status === 'finished') {
            const expired = room.rematch.expiresAt <= r.serverNow
            notify(
              expired
                ? 'Время на ответ истекло'
                : r.canRematch === false
                  ? 'Реванш больше недоступен'
                  : room.rematch.by === user?.id
                    ? 'Соперник отклонил реванш'
                    : 'Предложение отозвано',
            )
          }
          accept(r)
          if (room.status === 'waiting' && r.status === 'playing') {
            customize(false)
            expand(false)
            close()
          } else if (r.status !== 'playing' && r.status !== room.status) close()
        }
        setOffline(false)
      } catch (error) {
        if (disposed) return
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          if (watching) reset()
          else signedOut()
          showError(error)
          return
        }
        setOffline(true)
      }
      if (!disposed)
        timer = window.setTimeout(
          () => update(code),
          document.hidden ? 3500 : room?.status === 'finished' || room?.mode === 'classic' ? 1100 : 500,
        )
    }
    timer = window.setTimeout(
      () => update(room.code),
      room.status === 'finished' || room.mode === 'classic' ? 850 : 400,
    )
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [room, busy, watching])

  function start() {
    if (online) void enter('create')
    else {
      ai.begin(choice, level, timeControl.mode, timeControl.seconds)
      look('reset')
    }
  }
  function play(cell: number) {
    if (!canPlay) return
    if (board[cell].length >= 5) {
      notify('В стопке уже пять фишек')
      return
    }
    if (room) void onlineAction('/api/rooms/' + room.code + '/move', { cell, moves, round: room.round })
    else ai.move(cell)
  }
  function rematch(action: RematchAction, after?: 'exit') {
    if (!room || room.status !== 'finished' || watching) return
    const body =
      action === 'offer'
        ? { action, round: room.round }
        : { action, round: room.round, offerId: room.rematch?.id }
    void onlineAction('/api/rooms/' + room.code + '/rematch', body, after)
  }
  function exitResult(toHome = false) {
    if (busy) return
    if (!watching && room?.status === 'finished' && room.rematch) {
      // Don't abandon a live game if acceptance raced with the exit button.
      const action = room.rematch.by === user?.id ? 'cancel' : 'decline'
      rematch(action, 'exit')
      return
    }
    if (room?.tournament) tournaments(toHome ? null : room.tournament)
    else reset()
  }
  function leave() {
    if (watching) return reset()
    if (room)
      void onlineAction('/api/rooms/' + room.code + '/leave', { status: room.status, round: room.round })
    else reset()
  }

  return (
    <PlayerNavigation.Provider value={visitPlayer}>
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
          <div className="header-brand">
            <button
              type="button"
              className="logo"
              aria-label="4 в ряд 3D · На главную"
              title={
                playing
                  ? '4 в ряд 3D'
                  : room?.status === 'waiting'
                    ? 'Закрыть комнату и вернуться на главную'
                    : 'На главную'
              }
              onClick={home}
              disabled={playing || busy}
            >
              <Wordmark skin={skin} />
            </button>
            {ready && <OnlineCount userId={user?.id} />}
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
            {user && (
              <button
                className="float friends-open"
                onClick={() => showFriends()}
                aria-label="Друзья"
                title="Друзья и приглашения"
              >
                <UsersThreeIcon weight="fill" />
                <span>Друзья</span>
                {contacts.count > 0 && (
                  <b aria-hidden="true">{contacts.count > 99 ? '99+' : contacts.count}</b>
                )}
              </button>
            )}
            {ready && canChat && (
              <Chat
                user={user}
                serverOffsetMs={serverOffsetMs}
                room={inChatRoom ? room : null}
                initialGlobal={openMentions && !launchHandled.current}
                docked={docked}
                dockTarget={dockTarget}
                stickerTarget={stickerTarget}
                stage={boardStage}
                open={docked ? showDock : chatOpen}
                toggle={docked ? (next) => setCollapsed(!next) : setChatOpen}
                rematchNotice={
                  room?.rematch &&
                  room.rematch.by !== user?.id && (
                    <button
                      className="rematch-notice"
                      type="button"
                      onClick={() => {
                        setChatOpen(false)
                        customize(false)
                        expand(false)
                      }}
                    >
                      Соперник предлагает реванш →
                    </button>
                  )
                }
                login={() => {
                  setChatOpen(false)
                  open('auth')
                }}
              />
            )}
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
              aria-pressed={settings === 'edit'}
              title="Оформление"
              aria-label="Оформление"
              onClick={() => customize(settings === 'edit' ? false : 'edit')}
            >
              <GearSixIcon weight="fill" />
            </button>
            <button
              className="float account"
              disabled={miniApp && !ready}
              aria-label={user ? 'Мой профиль' : 'Войти'}
              onClick={() => open(user ? 'profile' : 'auth')}
            >
              {user ? <Avatar player={user} className="header-avatar" /> : <UserIcon weight="fill" />}
              <span>{user?.name ?? 'Войти'}</span>
            </button>
          </div>
        </header>
        {user && (
          <FriendNotice
            contacts={contacts}
            show={interactions.requests}
            visible={!modal && !notice && !match && !settings && !chatOpen}
          />
        )}
        {showTournaments ? (
          <Suspense
            fallback={
              <main>
                <section className="panel">Открываем турниры…</section>
              </main>
            }
          >
            <Tournaments
              code={page}
              user={user}
              active={competing}
              busy={busy || !ready}
              data={tournament.data}
              error={tournament.error}
              navigate={tournaments}
              update={tournament.update}
              watch={watch}
              login={() => open('auth')}
              notify={notify}
            />
          </Suspense>
        ) : (
          <main className={match && !settings ? 'in-game' : showDock ? 'with-chat' : ''}>
            <aside>
              {settings === 'looks' ? (
                <Looks
                  skin={skin}
                  change={(v) => {
                    setSkin(v)
                    setTheme(looks[v].bg)
                  }}
                  edit={() => customize('edit')}
                  close={() => customize(false)}
                />
              ) : settings === 'edit' ? (
                <Customize
                  skin={skin}
                  chooseSkin={() => customize('looks')}
                  model={model}
                  change={changeModel}
                  theme={theme}
                  setTheme={setTheme}
                  custom={photo}
                  upload={upload}
                  close={() => customize(false)}
                />
              ) : room?.status === 'waiting' ? (
                <Waiting room={room} busy={busy} leave={leave} serverOffsetMs={serverOffsetMs} />
              ) : match ? (
                <Match
                  watching={watching}
                  notify={notify}
                  serverOffsetMs={serverOffsetMs}
                  room={room}
                  local={local}
                  myColor={myColor}
                  next={next}
                  moves={moves}
                  busy={busy}
                  quit={() => open('quit')}
                  reset={() => exitResult()}
                  stage={
                    stage && tournament.data
                      ? matchName(Math.ceil(Math.log2(tournament.data.size)), stage)
                      : undefined
                  }
                  place={tournament.data?.entries.find((entry) => entry.userId === user?.id)?.place}
                  rematch={rematch}
                  replay={() => {
                    ai.begin(myColor, local?.level ?? level, local?.mode, local?.seconds)
                    look('reset')
                  }}
                />
              ) : (
                <Setup
                  timeControl={timeControl}
                  chooseMode={() => open('modes')}
                  {...{
                    online,
                    setOnline,
                    level,
                    setLevel,
                    choice,
                    setChoice,
                    privateRoom,
                    setPrivate,
                    rated,
                    setRated,
                    start,
                  }}
                  openRooms={() => open('rooms')}
                  openWatch={() => open('watch')}
                  tournaments={() => tournaments(competing || '')}
                  competing={!!competing}
                  busy={busy || !ready}
                />
              )}
            </aside>
            <div className="table">
              <div className="stage" ref={setBoardStage}>
                <Board3D
                  skin={skin}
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
                {showSmallClocks && match ? (
                  <CompactClocks
                    watching={watching}
                    match={match}
                    myColor={myColor}
                    next={next}
                    serverOffsetMs={serverOffsetMs}
                  />
                ) : (
                  <span className="drag">
                    {big && match ? (
                      match.winner || room?.status === 'cancelled' ? (
                        'Партия завершена'
                      ) : room?.status === 'waiting' ? (
                        'Ждём соперника'
                      ) : watching ? (
                        next === 'white' ? (
                          'Ход белых'
                        ) : (
                          'Ход чёрных'
                        )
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
                )}
                {!big && !live && (
                  <button
                    className="theme-toggle"
                    aria-label="Темы"
                    title="Темы"
                    aria-pressed={settings === 'looks'}
                    onClick={() => customize(settings === 'looks' ? false : 'looks')}
                  >
                    <PaletteIcon weight="fill" />
                    <span>Темы</span>
                  </button>
                )}
                <div>
                  {inChatRoom && room.status === 'playing' && !settings && (
                    <span className="sticker-slot" ref={setStickerTarget} />
                  )}
                  <button
                    aria-label={view.type === 'top' ? 'Вид в 3D' : 'Вид сверху'}
                    title={view.type === 'top' ? 'Вид в 3D' : 'Вид сверху'}
                    onClick={() => look(view.type === 'top' ? 'reset' : 'top')}
                  >
                    {view.type === 'top' ? <CubeIcon weight="bold" /> : <GridNineIcon weight="fill" />}
                  </button>
                  <button
                    aria-label="Сбросить ракурс"
                    title="Сбросить ракурс"
                    onClick={() => look('reset')}
                  >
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
            {showDock && <div className="home-chat-slot" ref={setDockTarget} />}
          </main>
        )}
        {modal && (
          <Dialog.Root
            open
            onOpenChange={(opened) => {
              if (!opened) close()
            }}
          >
            <Dialog.Portal>
              <Dialog.Overlay
                className="veil"
                onPointerDown={(e) => {
                  const rect = document.querySelector('.logo')?.getBoundingClientRect()
                  if (
                    rect &&
                    e.clientX >= rect.left &&
                    e.clientX <= rect.right &&
                    e.clientY >= rect.top &&
                    e.clientY <= rect.bottom
                  )
                    home()
                }}
              />
              <Dialog.Content
                className={
                  'dialog ' + (profile ? 'player-view' + (profile.replay ? ' game-view' : '') : modal)
                }
                aria-describedby={undefined}
              >
                <div className="row dialog-header">
                  {modal === 'challenge' && duel && (
                    <button
                      className="close"
                      aria-label="Назад"
                      disabled={busy}
                      onClick={() => open(duel.from)}
                    >
                      <ArrowLeftIcon weight="bold" />
                    </button>
                  )}
                  {profile && (profile.replay || profiles.length > 1 || returnTo) && (
                    <button className="close" aria-label="Назад" onClick={backProfile}>
                      <ArrowLeftIcon weight="bold" />
                    </button>
                  )}
                  <Dialog.Title>{profile?.replay ? 'Просмотр партии' : titles[modal]}</Dialog.Title>
                  <Dialog.Close className="close" aria-label="Закрыть">
                    <XIcon weight="bold" />
                  </Dialog.Close>
                </div>
                {modal === 'friends' && user && (
                  <FriendsPanel {...interactions} self={user.id} accept={(code) => void enter(code)} />
                )}
                {modal === 'challenge' && user && duel && (
                  <ChallengeForm
                    opponent={duel.person}
                    time={timeControl}
                    busy={busy}
                    send={(options) =>
                      void onlineAction('/api/challenges/' + duel.person.id, options, 'enter')
                    }
                  />
                )}
                {profile && (
                  <Suspense fallback={<p role="status">Загрузка…</p>}>
                    {playing && match?.mode !== 'classic' && (
                      <div className="view-live">
                        <span>Ваша партия идёт</span>
                        <CompactClocks
                          match={match!}
                          myColor={myColor}
                          next={next}
                          serverOffsetMs={serverOffsetMs}
                        />
                      </div>
                    )}
                    {ready && (
                      <PlayerPanel
                        key={profile.id}
                        profile={profile}
                        actions={
                          user && profile.id !== user.id
                            ? (person) => <FriendActions {...interactions} person={person} />
                            : undefined
                        }
                        update={updateProfile}
                        viewerId={user?.id}
                        friendOnline={contacts.online(profile.id)}
                        model={model}
                        skin={skin}
                        browse={!match && !busy ? tournaments : undefined}
                        notify={notify}
                      />
                    )}
                  </Suspense>
                )}
                {modal === 'modes' && (
                  <ModePicker
                    value={timeControl}
                    apply={(value) => {
                      setControl(value)
                      close()
                    }}
                  />
                )}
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
                {modal === 'approve' && (
                  <Suspense fallback={<p role="status">Проверяем запрос на вход…</p>}>
                    <TelegramApproval onClose={close} />
                  </Suspense>
                )}
                {modal === 'profile' && user && (
                  <Profile
                    user={user}
                    startLink={startLink}
                    onAvatarChange={(photo) =>
                      setUser((u) => (u?.id === user.id ? { ...u, ...photo } : u))
                    }
                    onChange={(updated) => {
                      if (updated.id !== user.id && room && !watching) {
                        setRoom(null)
                        setChatOpen(false)
                        expand(false)
                      }
                      setUser(updated)
                    }}
                    onAdmin={() => open('admin')}
                    onLogout={() => void request('/api/logout', {}).then(signedOut).catch(showError)}
                  />
                )}
                {modal === 'admin' && user?.admin && <Admin />}
                {modal === 'rating' && <Leaderboard user={user} />}
                {modal === 'guide' && <Guide close={close} />}
                {modal === 'watch' && <WatchList watch={watch} busy={busy} />}
                {modal === 'rooms' && (
                  <RoomFinder initial={inviteCode} join={(code) => void enter(code)} busy={busy} />
                )}
                {modal === 'quit' && (
                  <div className="stack">
                    <p>
                      {room
                        ? room.rated === false
                          ? 'Если сдаться, вам засчитают поражение. Рейтинг останется прежним.'
                          : 'Если сдаться, вам засчитают поражение и пересчитают рейтинг Elo.'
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
    </PlayerNavigation.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
