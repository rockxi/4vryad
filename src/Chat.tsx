import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ArrowDownIcon,
  AtIcon,
  ChatCircleDotsIcon,
  ChatsCircleIcon,
  LockKeyIcon,
  MinusIcon,
  PaperPlaneTiltIcon,
  XIcon,
} from '@phosphor-icons/react'
import type { Room, User } from '../shared/api'
import {
  findMentions,
  stickers,
  type Sticker,
  type ChatMessage,
  type ChatPlayer,
  type Mention,
} from '../shared/chat'
import { GameSticker } from './Sticker'
import { StickerFlash, StickerPicker } from './StickerPicker'
import { ApiError, request } from './api'
import { PlayerClock } from './Clocks'
import { PlayerLink } from './PlayerLink'
import { Avatar } from './Avatar'
import './chat.css'

type Props = {
  user: User | null
  room: Room | null
  serverOffsetMs: number
  open: boolean
  toggle: (isOpen: boolean) => void
  login: () => void
  docked?: boolean
  dockTarget?: HTMLElement | null
  stickerTarget: HTMLElement | null
  stage: HTMLElement | null
  rematchNotice?: ReactNode
  initialGlobal?: boolean
}

const clock = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' })
const failed = (err: unknown) => (err instanceof Error ? err.message : 'Не удалось загрузить чат')
const denied = (err: unknown) => err instanceof ApiError && [401, 403, 404].includes(err.status)
const tagged = (message: ChatMessage, id?: string) => message.mentions.some((m) => m.id === id)

// Each channel owns its history, composer and pending writes, even when the other one is visible.
function useChannel(path: string | null, open: boolean, userId?: string, live = false) {
  const [messages, setMessages] = useState<ChatMessage[]>()
  const [draft, setDraft] = useState('')
  const [chosen, setChosen] = useState<Mention[]>([])
  const [caret, setCaret] = useState(0)
  const [sending, setSending] = useState(false)
  const [warning, setWarning] = useState('')
  // Keep the lobby badge across a match and reloads. Never store message bodies.
  const marker = path === '/api/chat' && userId ? 'public-chat-read:' + userId : null
  const [lastRead, setLastRead] = useState<string | undefined>(() => {
    try {
      if (marker) return localStorage.getItem(marker) ?? undefined
    } catch {}
  })
  const [error, setError] = useState('')
  const revision = useRef(0)
  const writes = useRef(0)

  useEffect(() => {
    if (!path) return
    let timer: ReturnType<typeof setTimeout>
    let active = true
    const poll = async () => {
      clearTimeout(timer)
      const current = ++revision.current
      const initialWrites = writes.current
      if (document.hidden) return
      try {
        const data = await request<{ messages: ChatMessage[] }>(path)
        // An older snapshot must never remove a newly acknowledged message.
        if (!active || current !== revision.current || initialWrites !== writes.current) return
        setMessages(data.messages)
        setError('')
      } catch (err) {
        if (!active || current !== revision.current || initialWrites !== writes.current) return
        if (denied(err)) setMessages(undefined)
        setError(failed(err))
      } finally {
        if (active && !document.hidden && current === revision.current)
          timer = setTimeout(poll, live ? 1200 : open ? 2000 : 6000)
      }
    }
    void poll()
    document.addEventListener('visibilitychange', poll)
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [path, open, live])

  const newest = messages?.at(-1)
  const cursor = newest ? newest.createdAt + '/' + newest.id : ''
  useEffect(() => {
    if (!messages || lastRead === cursor || (!open && lastRead !== undefined)) return
    setLastRead(cursor)
    try {
      if (marker) localStorage.setItem(marker, cursor)
    } catch {}
  }, [messages, cursor, open, lastRead, marker])
  const unread =
    !open && messages && lastRead !== undefined
      ? messages.filter((m) => m.author.id !== userId && m.createdAt + '/' + m.id > lastRead)
      : []

  async function send(sticker?: Sticker) {
    const text = draft.trim()
    if (!path || (!text && !sticker) || sending) return false
    const found = chosen.length ? findMentions(text, chosen) : []
    const mentions = chosen.filter((m) => found.some((tag) => tag.mention.id === m.id))
    setSending(true)
    setWarning('')
    try {
      const result = await request<{ message: ChatMessage }>(
        path,
        sticker ? { sticker } : mentions.length ? { text, mentions } : { text },
      )
      writes.current++
      setError('')
      setMessages((prev = []) =>
        prev.some((m) => m.id === result.message.id) ? prev : [...prev, result.message].slice(-60),
      )
      if (!sticker) {
        setDraft('')
        setChosen([])
        setCaret(0)
      }
      return true
    } catch (err) {
      if (denied(err)) {
        writes.current++
        setMessages(undefined)
      }
      setWarning(failed(err))
      return false
    } finally {
      setSending(false)
    }
  }
  return {
    messages,
    error,
    unread,
    draft,
    setDraft,
    chosen,
    setChosen,
    caret,
    setCaret,
    warning,
    setWarning,
    sending,
    send,
  }
}

function Badge({ count, mentioned = false }: { count: number; mentioned?: boolean }) {
  if (!count) return null
  return (
    <b className="chat-badge" data-mentioned={mentioned} aria-hidden="true">
      {mentioned ? '@' : count > 9 ? '9+' : count}
    </b>
  )
}

function MessageText({ message }: { message: ChatMessage }) {
  const { text, mentions } = message
  const tags = mentions.length ? findMentions(text, mentions) : []
  let offset = 0
  const content = tags.map(({ start, end }) => {
    const before = text.slice(offset, start)
    offset = end
    return (
      <span key={start}>
        {before}
        <mark>{text.slice(start, end)}</mark>
      </span>
    )
  })
  return (
    <div className="chat-text" dir="auto">
      {content}
      {text.slice(offset)}
    </div>
  )
}

function Transcript({
  messages,
  error,
  user,
  mention,
}: {
  messages?: ChatMessage[]
  error: string
  user: User | null
  mention?: (player: ChatPlayer) => void
}) {
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [away, setAway] = useState(false)
  const latest = messages?.at(-1)
  function toBottom() {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
    follow.current = true
    setAway(false)
  }
  useLayoutEffect(() => {
    if (follow.current || latest?.author.id === user?.id) toBottom()
  }, [latest?.id])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      if (follow.current) toBottom()
    })
    observer.observe(log.current!)
    return () => observer.disconnect()
  }, [])

  const today = new Date().toDateString()
  return (
    <div className="chat-stream">
      <div
        className="chat-log"
        ref={log}
        role="log"
        aria-label="Сообщения"
        aria-relevant="additions"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          setAway(!follow.current)
        }}
      >
        {!messages?.length && (
          <div className="chat-empty">
            <ChatsCircleIcon size={45} weight="duotone" />
            {error ? 'Нет связи с чатом' : messages ? 'Сообщений пока нет' : 'Загружаем сообщения…'}
          </div>
        )}
        {messages?.map((message) => {
          const { author, createdAt } = message
          const own = author.id === user?.id
          const date = new Date(createdAt)
          const isTagged = tagged(message, user?.id)
          return (
            <div key={message.id} className="chat-message" data-own={own} data-mentioned={isTagged}>
              {!own && (
                <PlayerLink id={author.id} name={author.name}>
                  <Avatar player={author} className="chat-avatar" />
                </PlayerLink>
              )}
              <div className="chat-bubble">
                <div className="chat-byline">
                  {own ? (
                    <b>Вы</b>
                  ) : mention ? (
                    <button type="button" title="Упомянуть игрока" onClick={() => mention(author)}>
                      <bdi>{author.name}</bdi>
                    </button>
                  ) : (
                    <b>
                      <bdi>{author.name}</bdi>
                    </b>
                  )}
                  <time dateTime={createdAt}>
                    {date.toDateString() !== today && day.format(date) + ' '}
                    {clock.format(date)}
                  </time>
                </div>
                {message.sticker && Object.hasOwn(stickers, message.sticker) ? (
                  <GameSticker look={message.sticker} />
                ) : (
                  <MessageText message={message} />
                )}
              </div>
            </div>
          )
        })}
      </div>
      {away && (
        <button className="chat-latest" aria-label="К последним сообщениям" onClick={toBottom}>
          <ArrowDownIcon weight="bold" size={20} />
        </button>
      )}
    </div>
  )
}

function usePlayers(query: string | null) {
  const [result, setResult] = useState<{ query: string; players: ChatPlayer[]; message?: string }>()
  useEffect(() => {
    if (query === null) return
    let active = true
    const timer = setTimeout(async () => {
      try {
        const { players } = await request<{ players: ChatPlayer[] }>(
          '/api/chat/players?q=' + encodeURIComponent(query),
        )
        if (active) setResult({ query, players })
      } catch (err) {
        if (active) setResult({ query, players: [], message: failed(err) })
      }
    }, 160)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query])
  return query === result?.query ? result : undefined
}

function ChatPanel({
  user,
  room,
  open,
  toggle,
  login,
  serverOffsetMs,
  docked,
  dockTarget,
  stickerTarget,
  stage,
  rematchNotice,
  initialGlobal,
}: Props) {
  const title = room ? 'Чат партии' : 'Общий чат'
  const myTurn = room && (room.turn === room.hostColor) === (room.host.id === user?.id)
  const dock = docked && !room
  const [isPrivate, setPrivate] = useState(!!room && !initialGlobal)
  const lobby = useChannel('/api/chat', open && !isPrivate && (!dock || !!dockTarget), user?.id)
  const party = useChannel(
    room ? '/api/rooms/' + room.code + '/chat' : null,
    open && isPrivate,
    user?.id,
    room?.status === 'playing',
  )
  const channel = isPrivate ? party : lobby
  const { draft, chosen, caret, sending, warning, error } = channel
  const unread = lobby.unread.length + party.unread.length
  const mentioned = lobby.unread.some((m) => tagged(m, user?.id))
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [suggest, setSuggest] = useState(false)
  const [active, setActive] = useState(0)
  const list = useId()
  const start = draft.lastIndexOf('@', caret - 1)
  const fragment = draft.slice(start + 1, caret)
  const query =
    open &&
    user &&
    !isPrivate &&
    suggest &&
    start >= 0 &&
    start < caret &&
    (start === 0 || /[\s\p{P}]/u.test(draft[start - 1])) &&
    fragment.length <= 24 &&
    !/[\n@]/.test(fragment) &&
    !chosen.some((m) => fragment.startsWith(m.name + ' '))
      ? fragment
      : null
  const result = usePlayers(query)
  const players = result?.players ?? []

  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!open || !panel || !viewport) return
    const resize = () => {
      panel.style.setProperty('--chat-top', viewport.offsetTop + 'px')
      panel.style.setProperty('--chat-height', viewport.height + 'px')
    }
    resize()
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      viewport.removeEventListener('scroll', resize)
    }
  }, [open, panel])
  useLayoutEffect(() => {
    const input = field.current
    if (!open || !input) return
    input.style.height = 'auto'
    input.style.height = input.scrollHeight + 'px'
  }, [draft, open, panel, isPrivate, dockTarget])
  useLayoutEffect(() => {
    if (open) field.current?.setSelectionRange(caret, caret)
  }, [open, panel, isPrivate, dockTarget])
  useLayoutEffect(() => {
    if (players[active])
      document.getElementById(list + '-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [list, active, result])

  function edit(value: string, position: number) {
    channel.setDraft(value)
    channel.setCaret(position)
    setSuggest(true)
    setActive(0)
    channel.setWarning('')
  }

  function insert(player?: ChatPlayer, replace = false) {
    const input = field.current
    if (!input || sending) return
    const before = draft.slice(0, replace ? start : input.selectionStart)
    const after = draft.slice(input.selectionEnd)
    const prefix = before && !/\s$/.test(before) ? before + ' ' : before
    const next = prefix + '@' + (player ? player.name + ' ' : '')
    if ((next + after).length > 500) {
      channel.setWarning('В сообщении может быть до 500 символов.')
      return
    }
    // Equal display names can belong to different players. Preserve their order in the text.
    const spans = findMentions(draft, chosen)
    const selected = new Map<string, Mention>()
    for (const { end, mention } of spans) if (end <= before.length) selected.set(mention.id, mention)
    if (player) selected.set(player.id, { id: player.id, name: player.name })
    for (const { start, mention } of spans)
      if (start >= input.selectionEnd) selected.set(mention.id, mention)
    if (selected.size > 5) {
      channel.setWarning('Можно упомянуть до пяти игроков.')
      return
    }
    channel.setChosen([...selected.values()])
    edit(next + after, next.length)
    setSuggest(!player)
    input.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      if (field.current === input && input.value === next + after)
        input.setSelectionRange(next.length, next.length)
    })
  }

  function switchChannel(privateChat: boolean) {
    setSuggest(false)
    setPrivate(privateChat)
  }

  function submit() {
    setSuggest(false)
    void channel.send()
  }

  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return
    if (dock && e.key === 'Escape' && query !== null) {
      e.preventDefault()
      setSuggest(false)
    } else if (players.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + players.length) % players.length)
    } else if (!e.shiftKey && players[active] && (e.key === 'Tab' || e.key === 'Enter')) {
      e.preventDefault()
      insert(players[active], true)
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  }

  const trigger = (
    <button
      type="button"
      className="float chat-trigger"
      aria-label={title}
      title={title}
      aria-description={mentioned ? 'Вас упомянули' : unread ? 'Есть новые сообщения' : undefined}
      onClick={dock ? () => toggle(true) : undefined}
    >
      <ChatCircleDotsIcon weight="fill" />
      <span>Чат</span>
      <Badge count={unread} mentioned={mentioned} />
    </button>
  )

  const Title = dock ? 'h2' : Dialog.Title
  const Description = dock ? 'p' : Dialog.Description
  const content = (
    <>
      <div className="chat-heading">
        <Title>
          <ChatCircleDotsIcon weight="fill" />
          {title}
        </Title>
        {dock ? (
          <button
            type="button"
            className="close"
            aria-label="Свернуть чат"
            title="Свернуть чат"
            onClick={() => toggle(false)}
          >
            <MinusIcon weight="bold" />
          </button>
        ) : (
          <Dialog.Close className="close" aria-label="Закрыть">
            <XIcon weight="bold" />
          </Dialog.Close>
        )}
        {room && (
          <div className="segments chat-channels" role="group" aria-label="Канал чата">
            <button
              type="button"
              aria-pressed={!isPrivate}
              aria-label="Общий"
              aria-description={
                mentioned ? 'Вас упомянули' : lobby.unread.length ? 'Есть новые сообщения' : undefined
              }
              onClick={() => switchChannel(false)}
            >
              <ChatsCircleIcon weight="fill" />
              Общий
              <Badge count={lobby.unread.length} mentioned={mentioned} />
            </button>
            <button
              type="button"
              aria-pressed={isPrivate}
              aria-label="Приватный"
              aria-description={party.unread.length ? 'Есть новые сообщения' : undefined}
              onClick={() => switchChannel(true)}
            >
              <LockKeyIcon weight="fill" />
              Приватный
              <Badge count={party.unread.length} />
            </button>
          </div>
        )}
        <Description aria-live="polite">
          {isPrivate
            ? 'Этот чат виден только вам и сопернику.'
            : room
              ? 'Сообщения видны всем игрокам.'
              : 'Здесь общаются все игроки.'}
        </Description>
        {room?.status === 'playing' && (
          <div className="chat-turn">
            {myTurn ? 'Ваш ход' : 'Ход соперника'}
            {room.mode !== 'classic' && (
              <PlayerClock
                match={room}
                next={room.turn}
                color={room.turn}
                serverOffsetMs={serverOffsetMs}
              />
            )}
          </div>
        )}
        {room?.status === 'finished' && rematchNotice}
      </div>
      <Fragment key={isPrivate ? 'private' : 'public'}>
        <Transcript
          messages={channel.messages}
          error={error}
          user={user}
          mention={user && !isPrivate ? (player) => insert(player) : undefined}
        />
        <div className="chat-footer">
          {(warning || error) && (
            <div className="error" role="alert">
              {warning || error}
            </div>
          )}
          {user ? (
            <form
              className="chat-form"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setSuggest(false)
              }}
              onSubmit={(e) => {
                e.preventDefault()
                submit()
              }}
            >
              {query !== null && (
                <div className="chat-players" id={list} role="listbox" aria-label="Игроки">
                  {players.length === 0 && (
                    <div className="muted">
                      {!result ? 'Ищем игроков…' : result.message || 'Игроки не найдены'}
                    </div>
                  )}
                  {players.map((player, i) => (
                    <button
                      key={player.id}
                      id={list + '-' + i}
                      type="button"
                      role="option"
                      aria-selected={active === i}
                      aria-label={player.name}
                      tabIndex={-1}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => insert(player, true)}
                    >
                      <Avatar player={player} className="chat-avatar" />
                      <bdi>{player.name}</bdi>
                      <small>{player.rating} Эло</small>
                    </button>
                  ))}
                </div>
              )}
              {isPrivate && room && <StickerPicker chat channel={party} />}
              {!isPrivate && (
                <button
                  type="button"
                  className="chat-at"
                  aria-label="Упомянуть игрока"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insert()}
                >
                  <AtIcon weight="bold" size={22} />
                </button>
              )}
              <textarea
                ref={field}
                rows={1}
                aria-label="Сообщение"
                placeholder="Сообщение…"
                maxLength={500}
                enterKeyHint="send"
                autoComplete="off"
                readOnly={sending}
                aria-autocomplete={!isPrivate ? 'list' : undefined}
                aria-controls={query !== null ? list : undefined}
                aria-activedescendant={players[active] ? list + '-' + active : undefined}
                value={draft}
                onChange={(e) => edit(e.currentTarget.value, e.currentTarget.selectionStart)}
                onSelect={(e) => channel.setCaret(e.currentTarget.selectionStart)}
                onKeyDown={keyDown}
              />
              <button
                className="chat-send"
                disabled={!draft.trim() || sending}
                type="submit"
                aria-label="Отправить"
                onMouseDown={(e) => e.preventDefault()}
              >
                <PaperPlaneTiltIcon weight="fill" size={22} />
              </button>
            </form>
          ) : (
            <div className="chat-guest">
              <span>Войдите, чтобы писать в чат</span>
              <button
                className="primary"
                aria-label={dock ? 'Войти для отправки сообщений' : undefined}
                onClick={() => {
                  if (!dock) toggle(false)
                  login()
                }}
              >
                Войти
              </button>
            </div>
          )}
          {draft.length >= 440 && <div className="chat-count">{draft.length} / 500</div>}
        </div>
      </Fragment>
    </>
  )
  if (dock) {
    if (!open) return trigger
    if (!dockTarget) return null
    return createPortal(
      <aside className="chat-panel chat-docked panel" aria-label={title}>
        {content}
      </aside>,
      dockTarget,
    )
  }
  return (
    <>
      {room?.status === 'playing' && user && (
        <>
          {stickerTarget && !open && createPortal(<StickerPicker channel={party} />, stickerTarget)}
          {stage &&
            createPortal(
              <StickerFlash
                messages={party.messages}
                userId={user.id}
                open={open}
                serverOffsetMs={serverOffsetMs}
              />,
              stage,
            )}
        </>
      )}
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (next && room) switchChannel(true)
          toggle(next)
        }}
      >
        <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="chat-shade" />
          <Dialog.Content
            ref={setPanel}
            className="chat-panel"
            onOpenAutoFocus={(e) => {
              if (field.current && window.matchMedia('(pointer: fine)').matches) {
                e.preventDefault()
                field.current.focus()
              }
            }}
            onEscapeKeyDown={(e) => {
              if (query !== null) {
                e.preventDefault()
                setSuggest(false)
              }
            }}
          >
            {content}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}

export function Chat(props: Props) {
  // A room and its drafts, suggestions and in-flight writes belong to a single participant.
  return <ChatPanel key={JSON.stringify([props.user?.id, props.room?.code])} {...props} />
}
