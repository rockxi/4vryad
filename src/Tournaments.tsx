import { useEffect, useState } from 'react'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CaretRightIcon,
  CheckIcon,
  CopyIcon,
  CrownIcon,
  EyeIcon,
  LightningIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  MinusIcon,
  PlusIcon,
  SignOutIcon,
  TimerIcon,
  TreeStructureIcon,
  TrophyIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import type { Api, Tournament, TournamentFormat, TournamentSummary, User } from '../shared/api'
import { limits } from '../shared/clock'
import { request } from './api'
import { modeText } from './Modes'
import { RatingChoice, ratingText } from './RatingChoice'
import { miniApp } from './telegram'
import { entrant, participant } from './useTournament'
import { Bracket, Cup } from './Bracket'
import { PlayerLink } from './PlayerLink'
import { Avatar } from './Avatar'
import './tournaments.css'

type Props = {
  user: User | null
  code: string
  active: string | null
  data?: Tournament
  error: string
  busy: boolean
  navigate: (code: string | null) => void
  update: (t: Tournament) => void
  watch: (code: string) => void
  login: () => void
  notify: (text: string) => void
}
const formats = { places: 'За все места', classic: 'На выбывание' }
type Creation = {
  rated: boolean
  name: string
  size: number
  format: TournamentFormat
  mode: 'blitz' | 'timed'
  seconds: number
}

function Create({
  submit,
  busy,
  user,
}: {
  submit: (draft: Creation) => void
  busy: boolean
  user: User | null
}) {
  const [size, setSize] = useState(4)
  const [rated, setRated] = useState(true)
  const [format, setFormat] = useState<TournamentFormat>('places')
  const [name, setName] = useState('')
  const [mode, setMode] = useState<'blitz' | 'timed'>('blitz')
  const [seconds, setSeconds] = useState(180)
  const fallback = user ? 'Кубок · ' + user.name : 'Кубок друзей'
  const rounds = Math.ceil(Math.log2(size))
  const byes = 2 ** rounds - size
  return (
    <form
      className="panel cup-create"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim() && [...name.trim()].length < 2) return
        submit({ name: name.trim() || fallback, size, format, mode, seconds, rated })
      }}
    >
      <h2>Новый турнир</h2>
      <label>
        Название турнира
        <input
          placeholder={fallback}
          value={name}
          minLength={2}
          maxLength={48}
          onChange={(e) => {
            const next = e.target.value
            e.target.setCustomValidity(
              next.trim() && [...next.trim()].length < 2 ? 'Введите не менее двух символов' : '',
            )
            setName(next)
          }}
        />
      </label>
      <div className="field">
        <div className="row">
          <b>Игроки</b>
          <small className="muted">От 3 до 16, включая вас</small>
        </div>
        <div className="size-controls">
          <div className="size-step">
            <button
              type="button"
              aria-label="На одного меньше"
              disabled={size === 3}
              onClick={() => setSize(size - 1)}
            >
              <MinusIcon weight="bold" />
            </button>
            <output aria-label="Количество игроков">{size}</output>
            <button
              type="button"
              aria-label="На одного больше"
              disabled={size === 16}
              onClick={() => setSize(size + 1)}
            >
              <PlusIcon weight="bold" />
            </button>
          </div>
          {[4, 8, 16].map((n) => (
            <button type="button" key={n} onClick={() => setSize(n)} aria-pressed={n === size}>
              {n}
            </button>
          ))}
        </div>
        {!!byes && (
          <small className="muted" aria-live="polite">
            Начнут со второго раунда по жребию — {byes} из {size}.
          </small>
        )}
      </div>
      <div className="field">
        <div className="segments cup-format" role="group" aria-label="Формат турнира">
          {(['places', 'classic'] as const).map((key) => (
            <button key={key} type="button" aria-pressed={format === key} onClick={() => setFormat(key)}>
              {formats[key]}
            </button>
          ))}
        </div>
        <small className="muted" aria-live="polite">
          {format === 'places'
            ? 'Проигравшие борются за другие места.'
            : 'После поражения игрок выбывает.'}
        </small>
      </div>
      <div className="field">
        <b>Время на {mode === 'blitz' ? 'партию' : 'ход'}</b>
        <div className="segments" role="group" aria-label="Контроль времени">
          {(['blitz', 'timed'] as const).map((m) => (
            <button
              type="button"
              key={m}
              aria-pressed={m === mode}
              onClick={() => {
                if (mode !== m) {
                  setMode(m)
                  setSeconds(limits[m][1])
                }
              }}
            >
              {m === 'blitz' ? (
                <>
                  <LightningIcon weight="fill" />
                  Блиц
                </>
              ) : (
                <>
                  <TimerIcon weight="bold" />
                  На ход
                </>
              )}
            </button>
          ))}
        </div>
        <div className="cup-times" role="group" aria-label="Время">
          {limits[mode].map((s) => (
            <button key={s} type="button" aria-pressed={s === seconds} onClick={() => setSeconds(s)}>
              {mode === 'blitz' ? s / 60 + ' мин' : s + ' сек'}
            </button>
          ))}
        </div>
      </div>
      <RatingChoice rated={rated} setRated={setRated} />
      <small className="muted">Открытый турнир. Старт при полном наборе.</small>
      <button className="start" disabled={busy}>
        <PlusIcon weight="bold" />
        Создать турнир
      </button>
    </form>
  )
}

const filters = [
  ['waiting', 'Набор', 'Пока нет открытых мест', 'Создайте свой турнир и пригласите друзей по ссылке.'],
  [
    'playing',
    'Идут',
    'Сейчас никто не играет',
    'Когда начнётся турнир, здесь можно будет следить за партиями.',
  ],
  [
    'finished',
    'Итоги',
    'Здесь будут победители',
    'После финала откройте сетку и посмотрите путь победителя.',
  ],
] as const

function Directory({ navigate, active }: Pick<Props, 'navigate' | 'active'>) {
  const [filter, setFilter] = useState(0)
  const [items, setItems] = useState<TournamentSummary[]>()
  const [failed, setFailed] = useState(false)
  const [search, setSearch] = useState('')
  useEffect(() => {
    let ended = false,
      timer: number
    async function list() {
      try {
        const result = await request<Api['GET /api/tournaments']>('/api/tournaments')
        if (!ended) {
          setItems(result.tournaments)
          setFailed(false)
        }
      } catch {
        if (!ended) setFailed(true)
      }
      if (!ended) timer = window.setTimeout(list, document.hidden ? 15000 : 4500)
    }
    void list()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [])
  const [status, , title, explanation] = filters[filter]
  const visible = items?.filter((t) => t.status === status)
  return (
    <section className="panel cup-list">
      <div className="cup-list-head">
        <h1>Турниры</h1>
        <form
          className="find-cup"
          onSubmit={(e) => {
            e.preventDefault()
            if (search.length === 6) navigate(search)
          }}
        >
          <input
            aria-label="Код турнира"
            placeholder="Код турнира"
            autoComplete="off"
            maxLength={6}
            value={search}
            onChange={(e) => setSearch(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
          />
          <button aria-label="Найти по коду" disabled={search.length !== 6} title="Найти по коду">
            <MagnifyingGlassIcon weight="bold" />
          </button>
        </form>
      </div>
      <div className="segments cup-tabs" role="group" aria-label="Статус турнира">
        {filters.map(([state, text], i) => {
          const count = items?.filter((t) => t.status === state).length
          return (
            <button key={state} aria-pressed={filter === i} onClick={() => setFilter(i)}>
              {text}
              {!!count && i !== 2 && <small>{count}</small>}
            </button>
          )
        })}
      </div>
      {failed && <p className="error">Не удалось обновить список. Пробуем ещё раз…</p>}
      {!items && !failed && <p role="status">Загружаем турниры…</p>}
      {visible?.length === 0 && (
        <div className="cup-empty">
          <Cup />
          <h3>{title}</h3>
          <p className="muted">{explanation}</p>
        </div>
      )}
      {!!visible?.length && (
        <div className="cup-rows">
          {visible.map((t) => (
            <button key={t.code} className="cup-item" onClick={() => navigate(t.code)}>
              <span className="cup-symbol">
                {t.status === 'finished' ? (
                  <TrophyIcon weight="fill" />
                ) : t.status === 'playing' ? (
                  <EyeIcon weight="fill" />
                ) : (
                  <UsersIcon weight="fill" />
                )}
              </span>
              <span className="cup-item-label">
                <b>{t.name}</b>
                <small>
                  {formats[t.format]} · {ratingText(t.rated)} ·{' '}
                  {t.champion ? 'Победитель · ' + t.champion : modeText(t)}
                </small>
              </span>
              <span className="cup-count">
                {active === t.code
                  ? 'Мой турнир'
                  : t.status === 'waiting'
                    ? t.count + ' / ' + t.size
                    : t.status === 'playing'
                      ? 'Смотреть'
                      : 'Сетка'}
              </span>
              <CaretRightIcon weight="bold" />
            </button>
          ))}
        </div>
      )}
      <div className="cup-info">
        <TreeStructureIcon weight="bold" />
        <span>
          При ничьей игроки меняются цветами и играют ещё раз. За любой партией можно наблюдать.
        </span>
      </div>
    </section>
  )
}

function Invite({ code, notify }: { code: string; notify: Props['notify'] }) {
  const [copied, setCopied] = useState('')
  const link = miniApp
    ? 'https://t.me/vryad4_bot?start=cup_' + code
    : location.origin + '/?tournament=' + code
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(value)
      setTimeout(() => setCopied(''), 2100)
    } catch {
      notify('Не удалось скопировать. Передайте код ' + code + ' вручную.')
    }
  }
  return (
    <div className="cup-invite">
      <button className="secondary" onClick={() => copy(code)} aria-label={'Скопировать код ' + code}>
        {code}
        {copied === code ? <CheckIcon weight="bold" /> : <CopyIcon weight="bold" />}
      </button>
      <button className="secondary" onClick={() => copy(link)}>
        {copied === link ? (
          <>
            <CheckIcon weight="bold" />
            Скопировано
          </>
        ) : (
          <>
            <LinkIcon weight="bold" />
            Ссылка
          </>
        )}
      </button>
    </div>
  )
}

function Signups({ t, user }: { t: Tournament; user: User | null }) {
  return (
    <section className="cup-signups">
      <div className="row">
        <h2>Участники</h2>
        <b>
          {t.count} из {t.size}
        </b>
      </div>
      <div className="cup-meter">
        {Array.from({ length: t.size }, (_, i) => (
          <i key={i} className={i < t.count ? 'filled' : ''} />
        ))}
      </div>
      <div className="entry-grid">
        {Array.from({ length: t.size }, (_, i) => {
          const p = t.entries[i]
          return (
            <div
              key={i}
              className={'cup-seat' + (!p ? ' vacancy' : p.userId === user?.id ? ' mine' : '')}
            >
              <span>{p ? <Avatar player={p} className="seat-avatar" /> : i + 1}</span>
              <b title={p?.name}>
                {p ? <PlayerLink id={p.userId} name={p.name} /> : 'Свободно'}
                {p && p.userId === user?.id && ' (вы)'}
              </b>
              {p &&
                (p.userId && p.userId === t.ownerId ? (
                  <CrownIcon weight="fill" aria-label="Организатор" />
                ) : (
                  <small>{p.rating} Elo</small>
                ))}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Competition({
  t,
  user,
  active,
  watch,
  busy,
  notify,
  act,
  navigate,
}: Props & { t: Tournament; act: (action: string) => void }) {
  const [confirm, ask] = useState(false)
  const [liveOnly, setLiveOnly] = useState(false)
  const live = t.matches.filter((m) => m.status === 'playing').length
  const entry = participant(t, user?.id)
  const mine = entrant(t, user?.id)
  const places = t.format === 'places'
  const waiting = t.status === 'waiting'
  const cancel = waiting && !!mine && user?.id === t.ownerId
  const remaining = t.size - t.count
  const withdrawal = cancel ? 'Отменить турнир' : 'Покинуть турнир'
  const hours = new Date(Date.parse(t.createdAt) + 3600000).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  })
  useEffect(() => ask(false), [t.status, user?.id])
  return (
    <section className="panel cup-detail">
      <div className="cup-title">
        <div>
          <h1>{t.name}</h1>
          <p className="muted">
            {formats[t.format]} · {modeText(t)} · {t.size}{' '}
            {t.size === 3 || t.size === 4 ? 'игрока' : 'игроков'} · {ratingText(t.rated)}
          </p>
        </div>
        {t.status !== 'cancelled' && <Invite code={t.code} notify={notify} />}
      </div>
      {t.status === 'cancelled' ? (
        <div className="cup-empty">
          <Cup />
          <h2>Турнир отменён</h2>
          <p className="muted">Можно вернуться к списку и найти другую игру.</p>
        </div>
      ) : (
        <>
          {t.status === 'finished' ? (
            !places && (
              <div className="champion">
                <Cup />
                <div>
                  <small>Победитель турнира</small>
                  <h2>{t.champion}</h2>
                </div>
              </div>
            )
          ) : (
            <div className="cup-callout">
              <div aria-live="polite">
                <h3>
                  {waiting
                    ? mine
                      ? 'Вы в списке участников'
                      : 'Идёт набор'
                    : mine
                      ? 'Ждём вашего соперника'
                      : places && entry?.place
                        ? 'Ваше место — ' + entry.place + ' из ' + t.size
                        : entry
                          ? 'Вы завершили участие'
                          : 'Турнир идёт'}
                </h3>
                <p>
                  {waiting
                    ? 'Набор до ' +
                      hours +
                      '. ' +
                      (remaining === 1
                        ? 'Как только займут последнее место, начнётся игра.'
                        : 'Жеребьёвка и старт сразу после заполнения мест.')
                    : mine
                      ? 'Смотрите другие встречи. Ваша партия откроется автоматически.'
                      : t.champion
                        ? 'Победитель — ' + t.champion + '. Остальные места ещё разыгрываются.'
                        : 'Выберите пару, чтобы смотреть игру.'}
                </p>
              </div>
              {!!live && (
                <button
                  className="secondary live-toggle"
                  aria-pressed={liveOnly}
                  onClick={() => setLiveOnly(!liveOnly)}
                >
                  {liveOnly ? (
                    <>
                      <TreeStructureIcon weight="bold" />
                      Вся сетка
                    </>
                  ) : (
                    <>
                      <i className="live-dot" />
                      Идут сейчас · {live}
                    </>
                  )}
                </button>
              )}
              {waiting &&
                !mine &&
                (active ? (
                  <button className="secondary" onClick={() => navigate(active)}>
                    Мой турнир
                  </button>
                ) : (
                  <button className="primary" disabled={busy} onClick={() => act('join')}>
                    {user ? 'Присоединиться' : 'Войти для участия'}
                  </button>
                ))}
            </div>
          )}
          {waiting ? (
            <>
              <Signups t={t} user={user} />
              <details className="cup-preview">
                <summary>Схема турнира</summary>
                <p className="muted">
                  Жеребьёвка определит пары.{' '}
                  {!Number.isInteger(Math.log2(t.size)) && 'Часть игроков начнёт со второго раунда. '}
                  {places
                    ? 'Победитель финала получает золото. За серебро и остальные места пройдут отдельные встречи.'
                    : 'Проигравший выбывает из турнира.'}
                </p>
                <Bracket tournament={t} watch={watch} busy />
              </details>
            </>
          ) : (
            <Bracket
              key={t.status}
              tournament={t}
              userId={user?.id}
              watch={watch}
              busy={busy}
              liveOnly={liveOnly && !!live}
            />
          )}
          {mine &&
            (confirm ? (
              <div className="cup-confirm">
                <p>
                  {cancel
                    ? 'Все участники потеряют место, а набор закроется.'
                    : waiting
                      ? 'Ваше место сможет занять другой игрок.'
                      : 'Вы выбываете из турнира. Вернуться в сетку уже не получится.'}
                </p>
                <button className="secondary" onClick={() => ask(false)}>
                  Остаться
                </button>
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() => act(cancel ? 'cancel' : 'leave')}
                >
                  {withdrawal}
                </button>
              </div>
            ) : (
              <button className="plain cup-leave" disabled={busy} onClick={() => ask(true)}>
                <SignOutIcon weight="bold" />
                {withdrawal}
              </button>
            ))}
        </>
      )}
    </section>
  )
}

export function Tournaments(p: Props) {
  const [creating, showCreate] = useState(false)
  const [pending, setPending] = useState(false)
  const busy = p.busy || pending
  const detail = !!p.code
  useEffect(() => {
    if (detail) showCreate(false)
  }, [detail])
  async function act(action: string, draft?: Creation) {
    if (busy) return
    if (!p.user) {
      p.login()
      return
    }
    setPending(true)
    try {
      const { tournament } = await request<{ tournament: Tournament }>(
        '/api/tournaments' + (action ? '/' + p.code + '/' + action : ''),
        draft ?? {},
      )
      p.update(tournament)
      if (!action || action === 'join') p.navigate(tournament.code)
      if (action === 'leave') p.notify('Вы покинули турнир')
    } catch (error) {
      p.notify(error instanceof Error ? error.message : 'Не удалось выполнить запрос')
    } finally {
      setPending(false)
    }
  }
  return (
    <main className="tournaments">
      <div className="cup-nav">
        <button className="float" disabled={busy} onClick={() => p.navigate(detail ? '' : null)}>
          <ArrowLeftIcon weight="bold" />
          {detail ? 'Все турниры' : 'К игре'}
        </button>
        {!detail && !p.active && (
          <button
            className="float cup-switch"
            aria-pressed={creating}
            onClick={() => showCreate(!creating)}
          >
            {creating ? (
              <>
                <UsersIcon weight="fill" />
                Найти
              </>
            ) : (
              <>
                <PlusIcon weight="bold" />
                Создать
              </>
            )}
          </button>
        )}
      </div>
      {detail ? (
        <>
          {p.error && (
            <div className="panel error" role="alert">
              {p.error}
            </div>
          )}
          {!p.data && !p.error && (
            <div className="panel" role="status">
              Открываем турнир…
            </div>
          )}
          {p.data && <Competition key={p.data.code} {...p} busy={busy} t={p.data} act={act} />}
        </>
      ) : (
        <div className={'cup-grid' + (creating && !p.active ? ' creating' : '')}>
          {p.active ? (
            <button className="panel cup-resume" onClick={() => p.navigate(p.active)}>
              <TrophyIcon weight="fill" />
              Мой турнир
              <ArrowRightIcon weight="bold" />
            </button>
          ) : (
            <Create user={p.user} busy={busy} submit={(draft) => act('', draft)} />
          )}
          <Directory navigate={p.navigate} active={p.active} />
        </div>
      )}
    </main>
  )
}
