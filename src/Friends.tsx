import { useEffect, useMemo, useState } from 'react'
import {
  ArrowRightIcon,
  CaretRightIcon,
  CheckIcon,
  GlobeHemisphereWestIcon,
  LockKeyIcon,
  MagnifyingGlassIcon,
  PaperPlaneTiltIcon,
  SwordIcon,
  UserMinusIcon,
  UserPlusIcon,
  UsersThreeIcon,
  XIcon,
} from '@phosphor-icons/react'
import type { LobbyRoom, Player } from '../shared/api'
import type { ChallengeSettings, FriendAction, Friends } from '../shared/friends'
import { control, limits, type TimeControl } from '../shared/clock'
import { request } from './api'
import { Avatar } from './Avatar'
import { PlayerLink } from './PlayerLink'
import { modeText } from './Modes'
import { RatingChoice, ratingText } from './RatingChoice'
import { pick, type Choice } from './game'
import { Chip } from './Setup'

export type Person = Pick<Player, 'id' | 'name' | 'avatar' | 'rating'>
type Tab = 'list' | 'requests' | 'search'
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Не удалось обновить список'
const feedback = {
  request: 'Заявка отправлена',
  accept: 'Теперь вы друзья',
  decline: 'Заявка отклонена',
  remove: 'Игрок удалён из друзей',
  cancel: 'Заявка отозвана',
}

// Only show the current account's list, even across a Telegram account switch.
export function useFriends(id: string | undefined, focused: boolean, notify: (text: string) => void) {
  const [state, save] = useState<{ id: string; data?: Friends; error?: string }>()
  const [revision, refresh] = useState(0)
  const [pending, setPending] = useState(false)
  const [tab, setTab] = useState<Tab>('list')
  const [query, setQuery] = useState('')
  const data = state?.id === id ? state?.data : undefined
  const error = state?.id === id ? state?.error : undefined
  // Only accepted friends have a presence. Never infer it from public search results.
  const presence = useMemo(() => new Map(data?.friends.map((p) => [p.id, p.online])), [data])
  useEffect(() => {
    setTab('list')
    setQuery('')
  }, [id])
  useEffect(() => {
    if (!id) {
      save(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let timer: number,
      loading = false
    async function poll() {
      if (loading || signal.aborted || !id) return
      loading = true
      clearTimeout(timer)
      try {
        const data = await request<Friends>('/api/friends', undefined, 'GET', signal)
        if (!signal.aborted && Array.isArray(data?.challenges)) save({ id, data })
      } catch (error) {
        if (!signal.aborted)
          save((old) => ({ id, data: old?.id === id ? old.data : undefined, error: message(error) }))
      } finally {
        loading = false
        if (!signal.aborted)
          timer = window.setTimeout(poll, document.hidden ? 30000 : focused ? 2200 : 5000)
      }
    }
    const resume = () => {
      if (!document.hidden) void poll()
    }
    const disconnected = () =>
      save((old) => (old?.id === id ? { ...old, error: 'Нет связи с сервером.' } : old))
    window.addEventListener('offline', disconnected)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
      window.removeEventListener('offline', disconnected)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [id, focused, revision])
  async function mutate(path: string, body: object, success: string) {
    if (pending) return
    setPending(true)
    try {
      await request(path, body)
      notify(success)
    } catch (error) {
      notify(message(error))
    } finally {
      setPending(false)
      refresh((v) => v + 1)
    }
  }
  function change(person: Person, action: FriendAction) {
    return mutate('/api/friends/' + person.id, { action }, feedback[action])
  }
  return {
    data,
    tab,
    setTab,
    query,
    setQuery,
    change,
    pending,
    count: data ? data.incoming.length + data.challenges.length : 0,
    error,
    online: (playerId: string) => (error ? undefined : presence.get(playerId)),
    refresh: () => refresh((v) => v + 1),
    decline: (code: string) => mutate('/api/challenges/' + code + '/decline', {}, 'Вызов отклонён'),
  }
}

type Contacts = ReturnType<typeof useFriends>
type Interactions = {
  contacts: Contacts
  challenge: (person: Person) => void
  unavailable: string
  requests: () => void
}
export function FriendPresence({ online }: { online?: boolean }) {
  if (typeof online !== 'boolean') return null
  return (
    <span className="friend-presence" data-online={online}>
      {online ? 'В сети' : 'Не в сети'}
    </span>
  )
}

function summary(person: Person, online?: boolean) {
  return (
    <>
      <Avatar player={person} className="friend-avatar" />
      <span>
        <bdi>{person.name}</bdi>
        <small>
          {person.rating} Эло
          <FriendPresence online={online} />
        </small>
      </span>
    </>
  )
}
function matches(items: Person[], id: string) {
  return items.some((p) => p.id === id)
}

export function FriendActions({
  person,
  contacts,
  challenge,
  unavailable,
  requests,
  compact = false,
}: Interactions & { person: Person; compact?: boolean }) {
  const [confirm, ask] = useState(false)
  const { data, pending, change } = contacts
  if (!data)
    return contacts.error ? (
      <button className="plain" onClick={contacts.refresh}>
        Повторить загрузку друзей
      </button>
    ) : null
  const incoming = matches(data.incoming, person.id)
  const outgoing = matches(data.outgoing, person.id)
  const friend = matches(data.friends, person.id)
  const invited = data.challenges.some((r) => r.host.id === person.id)
  const act = (action: FriendAction) => {
    ask(false)
    void change(person, action)
  }
  return (
    <div className={'friend-actions' + (compact ? ' compact' : '')}>
      {confirm && friend ? (
        <>
          <span>Удалить из друзей?</span>
          <button className="friend-muted" onClick={() => ask(false)}>
            Нет
          </button>
          <button className="friend-remove" disabled={pending} onClick={() => act('remove')}>
            Удалить
          </button>
        </>
      ) : (
        <>
          {incoming ? (
            <>
              <button className="friend-cta" disabled={pending} onClick={() => act('accept')}>
                <CheckIcon weight="bold" />
                Принять
              </button>
              <button className="friend-muted" disabled={pending} onClick={() => act('decline')}>
                Отклонить
              </button>
            </>
          ) : (
            <>
              {friend ? (
                <button
                  className="friend-muted"
                  title="Удалить из друзей"
                  aria-label="Удалить из друзей"
                  onClick={() => ask(true)}
                >
                  <UserMinusIcon weight="bold" />
                  {!compact && 'В друзьях'}
                </button>
              ) : outgoing ? (
                <button className="friend-muted" disabled={pending} onClick={() => act('cancel')}>
                  <XIcon weight="bold" />
                  Отозвать заявку
                </button>
              ) : (
                <button className="friend-muted" disabled={pending} onClick={() => act('request')}>
                  <UserPlusIcon weight="bold" />В друзья
                </button>
              )}
            </>
          )}
          {(!compact || !incoming) &&
            (invited ? (
              <button className="friend-cta" onClick={requests}>
                К вызову <ArrowRightIcon weight="bold" />
              </button>
            ) : (
              <button
                className="friend-cta"
                disabled={!!unavailable}
                title={unavailable || 'Вызвать на бой'}
                aria-label="Вызвать на бой"
                onClick={() => challenge(person)}
              >
                <SwordIcon weight="fill" />
                {compact && !friend ? 'В бой' : 'Вызвать на бой'}
              </button>
            ))}
        </>
      )}
    </div>
  )
}

function useSearch(q: string | null, self: string) {
  const [result, set] = useState<{ q: string; players?: Person[]; error?: string }>()
  useEffect(() => {
    if (q === null) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(async () => {
      try {
        const { players } = await request<{ players: Person[] }>(
          '/api/chat/players?q=' + encodeURIComponent(q),
          undefined,
          'GET',
          signal,
        )
        if (!signal.aborted) set({ q, players: players.filter((p) => p.id !== self) })
      } catch (error) {
        if (!signal.aborted) set({ q, error: message(error) })
      }
    }, 190)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [q, self])
  return result?.q === q ? result : undefined
}

function ChallengeCard({
  invite,
  online,
  accept,
  decline,
  disabled,
}: {
  invite: LobbyRoom
  online?: boolean
  accept: () => void
  decline: () => void
  disabled: boolean
}) {
  return (
    <article className="duel-invite">
      <div className="friend-row">
        <PlayerLink id={invite.host.id} name={invite.host.name} className="friend-person">
          {summary(invite.host, online)}
        </PlayerLink>
        <b className="duel-tag">{ratingText(invite.rated)}</b>
      </div>
      <div className="duel-terms">
        <strong>{modeText(invite)}</strong>
        <span>
          {invite.isPrivate ? 'Закрытая комната' : 'Открытая комната · место может занять другой игрок'}
        </span>
        <span>Вы играете {invite.hostColor === 'white' ? 'чёрными' : 'белыми'}</span>
        {invite.expiresAt && (
          <span>
            Ответ до{' '}
            {new Date(invite.expiresAt).toLocaleTimeString('ru-RU', {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        )}
      </div>
      <div className="friend-actions">
        <button className="friend-muted" onClick={decline}>
          Отклонить вызов
        </button>
        <button className="friend-cta" disabled={disabled} onClick={accept}>
          <SwordIcon weight="fill" />
          Принять вызов
        </button>
      </div>
    </article>
  )
}

export function FriendsPanel(props: Interactions & { self: string; accept: (code: string) => void }) {
  const { contacts: c, unavailable } = props
  const { tab, data, query, setQuery } = c
  const search = useSearch(tab === 'search' ? query.trim() : null, props.self)
  const list = (players: Person[]) =>
    players.map((person) => (
      <div className="friend-row contact" key={person.id}>
        <PlayerLink id={person.id} name={person.name} className="friend-person">
          {summary(person, c.online(person.id))}
        </PlayerLink>
        <FriendActions {...props} person={person} compact />
      </div>
    ))
  return (
    <div className="friend-panel">
      <div className="segments friend-tabs" role="group" aria-label="Разделы друзей">
        {(
          [
            ['list', 'Друзья', data?.friends.length],
            ['requests', 'Заявки', c.count],
            ['search', 'Найти', 0],
          ] as const
        ).map(([key, label, count]) => (
          <button aria-pressed={tab === key} aria-label={label} key={key} onClick={() => c.setTab(key)}>
            {label}
            {!!count && <small>{count}</small>}
          </button>
        ))}
      </div>
      {unavailable && <p className="muted friend-explain">{unavailable}</p>}
      {c.error && (
        <div role="alert" className="friend-error">
          {c.error}{' '}
          <button className="plain" onClick={c.refresh}>
            Повторить
          </button>
        </div>
      )}
      {!data ? (
        !c.error && <p className="muted">Загрузка…</p>
      ) : tab === 'list' ? (
        data.friends.length ? (
          <div className="friend-list">{list(data.friends)}</div>
        ) : (
          <div className="friend-empty">
            <UsersThreeIcon weight="duotone" />
            <h3>С кем сыграем?</h3>
            <p>Найдите игрока по имени или откройте его профиль в рейтинге и нажмите «В друзья».</p>
            <button className="secondary" onClick={() => c.setTab('search')}>
              <MagnifyingGlassIcon weight="bold" />
              Найти игрока
            </button>
          </div>
        )
      ) : tab === 'requests' ? (
        <div className="friend-list">
          {!!data.challenges.length && (
            <>
              <h3>Вызовы на бой</h3>
              {data.challenges.map((r) => (
                <ChallengeCard
                  key={r.code}
                  invite={r}
                  online={c.online(r.host.id)}
                  disabled={!!unavailable || c.pending}
                  accept={() => props.accept(r.code)}
                  decline={() => void c.decline(r.code)}
                />
              ))}
            </>
          )}
          {!!data.incoming.length && (
            <>
              <h3>Входящие заявки</h3>
              {list(data.incoming)}
            </>
          )}
          {!!data.outgoing.length && (
            <>
              <h3>Отправленные заявки</h3>
              {list(data.outgoing)}
            </>
          )}
          {!c.count && !data.outgoing.length && (
            <div className="friend-empty">
              <PaperPlaneTiltIcon weight="duotone" />
              <h3>Заявок пока нет</h3>
              <p>Здесь появятся приглашения в друзья и вызовы на бой.</p>
            </div>
          )}
        </div>
      ) : (
        <>
          <label className="friend-search">
            <MagnifyingGlassIcon weight="bold" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder="Имя игрока"
              aria-label="Найти игрока"
              maxLength={24}
              autoComplete="off"
            />
          </label>
          <div className="friend-list">
            {search?.error ? (
              <p role="alert">{search.error}</p>
            ) : !search?.players ? (
              <p className="muted">Ищем игроков…</p>
            ) : search.players.length ? (
              list(search.players)
            ) : (
              <p className="muted">Никого не нашли. Попробуйте другое имя.</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export function ChallengeForm({
  opponent,
  time,
  busy,
  send,
}: {
  opponent: Person
  time: TimeControl
  busy: boolean
  send: (settings: ChallengeSettings) => void
}) {
  const [tc, change] = useState(time)
  const [color, choose] = useState<Choice>('random')
  const [rated, setRated] = useState(false)
  const [isPrivate, setPrivate] = useState(true)
  return (
    <div className="duel-form">
      <div className="friend-person duel-opponent">{summary(opponent)}</div>
      <section>
        <h3>Ваш цвет</h3>
        <div className="segments">
          {(['white', 'random', 'black'] as const).map((v) => (
            <button type="button" key={v} aria-pressed={v === color} onClick={() => choose(v)}>
              <Chip color={v} />
              {v === 'white' ? 'Белые' : v === 'black' ? 'Чёрные' : 'Любой'}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3>Режим игры</h3>
        <div className="segments">
          {(['classic', 'blitz', 'timed'] as const).map((v) => (
            <button
              key={v}
              aria-pressed={tc.mode === v}
              onClick={() => change(v === time.mode ? time : control(v))}
            >
              {v === 'classic' ? 'Классика' : v === 'timed' ? 'На ход' : 'Блиц'}
            </button>
          ))}
        </div>
        {tc.mode !== 'classic' && (
          <div
            className="duel-seconds"
            role="group"
            aria-label={tc.mode === 'blitz' ? 'На игрока' : 'На каждый ход'}
          >
            {limits[tc.mode].map((n) => (
              <button
                key={n}
                aria-pressed={tc.seconds === n}
                onClick={() => change(control(tc.mode, n))}
              >
                {tc.mode === 'blitz' ? n / 60 + ' мин' : n + ' сек'}
              </button>
            ))}
          </div>
        )}
      </section>
      <section>
        <h3>Комната</h3>
        <div className="segments duel-access">
          <button aria-pressed={!isPrivate} onClick={() => setPrivate(false)}>
            <GlobeHemisphereWestIcon weight="fill" />
            Открытая
          </button>
          <button aria-pressed={isPrivate} onClick={() => setPrivate(true)}>
            <LockKeyIcon weight="fill" />
            Закрытая
          </button>
        </div>
        <small className="muted">
          {isPrivate
            ? 'Место только для приглашённого. Без зрителей.'
            : 'Любой игрок может занять место. Партию и повтор увидят все.'}
        </small>
      </section>
      <RatingChoice rated={rated} setRated={setRated} />
      <p className="muted">
        На ответ есть 5 минут. {rated ? 'Результат повлияет на Эло.' : 'Эло не изменится.'}
      </p>
      <button
        className="primary"
        disabled={busy}
        onClick={() => send({ ...tc, hostColor: pick(color), rated, isPrivate })}
      >
        <PaperPlaneTiltIcon weight="fill" />
        {busy ? 'Отправляем…' : 'Отправить вызов'}
      </button>
    </div>
  )
}

export function FriendNotice({
  contacts,
  show,
  visible,
}: {
  contacts: Contacts
  show: () => void
  visible: boolean
}) {
  const challenge = contacts.data?.challenges[0]
  const person = challenge?.host ?? contacts.data?.incoming[0]
  const key = challenge?.code || person?.id
  const [hidden, hide] = useState<string>()
  useEffect(() => {
    if (!key) return
    const timer = window.setTimeout(() => hide(key), 9000)
    return () => clearTimeout(timer)
  }, [key])
  if (!visible || !person || !key || key === hidden) return null
  return (
    <div className="friend-alert" role="status">
      <button
        onClick={() => {
          hide(key)
          show()
        }}
      >
        <Avatar player={person} className="friend-avatar" />
        <span>
          <bdi>{person.name}</bdi> {challenge ? 'вызывает на бой' : 'хочет добавить вас в друзья'}
        </span>
        <CaretRightIcon weight="bold" />
      </button>
      <button onClick={() => hide(key)} aria-label="Скрыть уведомление">
        <XIcon weight="bold" />
      </button>
    </div>
  )
}
