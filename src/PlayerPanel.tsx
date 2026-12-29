import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Player } from '../shared/api'
import {
  ArrowCounterClockwiseIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  ClockCounterClockwiseIcon,
  CubeIcon,
  GridNineIcon,
  HandSwipeRightIcon,
  LinkIcon,
  LockKeyIcon,
  MedalIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  TrophyIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import {
  historyPageSize,
  type GameHistory,
  type GamePosition,
  type GameSummary,
  type PlayerHistory,
  type TournamentHistory,
} from '../shared/history'
import { emptyBoard } from '../shared/game'
import { request } from './api'
import { PlayerLink, type PlayerPage } from './PlayerLink'
import { Avatar } from './Avatar'
import { FriendPresence } from './Friends'
import { Chip } from './Setup'
import { modeText } from './Modes'
import Board3D, { type Skin, type ChipModel } from './board/Board3D'
import { flip } from './game'
import './player-panel.css'

type Props = {
  actions?: (player: Player) => ReactNode
  friendOnline?: boolean
  profile: PlayerPage
  update: (next: Partial<PlayerPage>) => void
  viewerId?: string
  skin: Skin
  model: ChipModel
  browse?: (code: string) => void
  notify: (message: string) => void
}

const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })
const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
function when(stamp: string) {
  const d = new Date(stamp)
  return date.format(d) + ' · ' + time.format(d)
}
const results = { win: 'Победа', loss: 'Поражение', draw: 'Ничья' }
function cause(game: GameSummary) {
  switch (game.reason) {
    case 'line':
      return 'Четыре в ряд'
    case 'resign':
      return game.result === 'win' ? 'Соперник сдался' : 'Игрок сдался'
    case 'timeout':
      return 'Время истекло'
    case 'draw':
      return 'Все фишки на доске'
    default:
      return 'Партия завершена'
  }
}
function ratingResult({ rated, delta }: GameSummary) {
  return rated === false ? 'Без рейтинга' : (delta > 0 ? '+' : '') + delta + ' Elo'
}

function useArchive<T>(path: string) {
  const [response, save] = useState<{ path: string; data?: T; error?: string }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    request<T>(path, undefined, 'GET', signal)
      .then((data) => {
        if (!signal.aborted) save({ path, data })
      })
      .catch((error) => {
        if (!signal.aborted) save({ path, error: error.message })
      })
    return () => controller.abort()
  }, [path, attempt])
  const current = response?.path === path ? response : undefined
  return {
    data: current?.data,
    pending: current?.error ? (
      <div className="archive-empty" role="alert">
        <p>{current.error}</p>
        <button
          className="secondary"
          onClick={() => {
            save(undefined)
            retry((n) => n + 1)
          }}
        >
          Повторить
        </button>
      </div>
    ) : (
      <p role="status" className="muted">
        Загрузка…
      </p>
    ),
  }
}

function Share({ id, game, notify }: { id: string; game?: GameSummary; notify: Props['notify'] }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  if (game?.isPrivate)
    return (
      <span className="private-replay">
        <LockKeyIcon weight="fill" />
        Только для участников
      </span>
    )
  const text = game ? 'Ссылка на партию' : 'Ссылка на профиль'
  return (
    <button
      className="secondary archive-link"
      aria-label={copied ? 'Скопировано' : text}
      title={copied ? 'Скопировано' : text}
      onClick={async () => {
        try {
          const url = new URL('/', location.origin)
          url.searchParams.set('player', id)
          if (game) url.searchParams.set('game', game.code + '.' + game.round)
          await navigator.clipboard.writeText(url.href)
          setCopied(true)
        } catch {
          notify('Не удалось скопировать ссылку')
        }
      }}
    >
      {copied ? (
        <>
          <CheckIcon weight="bold" />
          Скопировано
        </>
      ) : (
        <>
          <LinkIcon weight="bold" />
          {text}
        </>
      )}
    </button>
  )
}

function Card({
  player: p,
  notify,
  actions,
  friendOnline,
}: {
  player: PlayerHistory['player']
  notify: Props['notify']
  actions: Props['actions']
  friendOnline?: boolean
}) {
  const total = p.wins + p.losses + p.draws
  const parts = [
    ['Победы', p.wins],
    ['Ничьи', p.draws],
    ['Поражения', p.losses],
  ] as const
  return (
    <section className="player-card">
      <div className="identity">
        <Avatar player={p} className="portrait" />
        <div>
          <h3>{p.name}</h3>
          <FriendPresence online={friendOnline} />
          <small className="muted">В игре с {date.format(new Date(p.createdAt))}</small>
        </div>
      </div>
      <div className="score-pair">
        <div>
          <strong>{p.rating}</strong>Эло
        </div>
        <div>
          <strong>№ {p.rank}</strong>В рейтинге
        </div>
      </div>
      <div className="form-summary">
        <div className="record-head">
          <b>Партий · {total}</b>
          <span>{total ? Math.round((p.wins / total) * 100) + '% побед' : 'Нет игр'}</span>
        </div>
        <div className="result-bar" aria-hidden="true">
          {parts.map(([key, n]) => (
            <i key={key} style={{ flex: n }} />
          ))}
        </div>
        <div className="record-numbers">
          {parts.map(([label, n]) => (
            <div key={label}>
              <strong>{n}</strong>
              {label}
            </div>
          ))}
        </div>
      </div>
      {actions?.(p)}
      <Share id={p.id} notify={notify} />
    </section>
  )
}

function GameRow({ game: g, select }: { game: GameSummary; select: () => void }) {
  return (
    <button
      className="archive-entry"
      data-game={g.code + '.' + g.round}
      data-result={g.result}
      onClick={select}
      aria-label={
        'Посмотреть партию с ' +
        g.opponent.name +
        ', ' +
        results[g.result] +
        (g.rated === false ? ', Без рейтинга' : '') +
        ', ' +
        when(g.finishedAt || g.createdAt)
      }
    >
      <span className="archive-icon">
        <Chip color={g.color} />
      </span>
      <span className="archive-description">
        <b>
          {g.isPrivate && <LockKeyIcon weight="fill" aria-label="Закрытая партия" />}
          <bdi>{g.opponent.name}</bdi>
        </b>
        <small>{when(g.finishedAt || g.createdAt)}</small>
        <small>
          {g.tournament ? (
            <>
              <TrophyIcon weight="fill" /> {g.tournament.name}
            </>
          ) : (
            modeText(g)
          )}
          {g.round > 1 ? ' · № ' + g.round : ''}
        </small>
      </span>
      <span className="archive-score">
        <b>{results[g.result]}</b>
        <small>{ratingResult(g)}</small>
      </span>
      <CaretRightIcon weight="bold" />
    </button>
  )
}

function CupRow({ t, browse }: { t: TournamentHistory; browse: Props['browse'] }) {
  const label =
    t.status === 'cancelled'
      ? 'Отменён'
      : t.place
        ? t.place + '-е место'
        : t.out
          ? 'Участие завершено'
          : t.status === 'waiting'
            ? 'Набор'
            : t.status === 'finished'
              ? 'Завершён'
              : 'Идёт'
  return (
    <button
      className="archive-entry archive-cup"
      data-place={t.place}
      disabled={!browse}
      onClick={() => browse?.(t.code)}
    >
      <span className="archive-icon">
        {t.place && t.place <= 3 ? <MedalIcon weight="fill" /> : <TrophyIcon weight="fill" />}
      </span>
      <span className="archive-description">
        <b>{t.name}</b>
        <small>
          {date.format(new Date(t.createdAt))} · <UsersIcon weight="fill" /> {t.size}
        </small>
        <small>
          {t.format === 'places' ? 'За все места' : 'На выбывание'}
          {t.organizer ? ' · Организатор' : ''}
          {t.rated === false && ' · Без рейтинга'}
        </small>
      </span>
      <span className="archive-score">
        <b>{label}</b>
      </span>
      {browse && <CaretRightIcon weight="bold" />}
    </button>
  )
}

function Archive({ profile, viewerId, update, browse, notify, actions, friendOnline }: Props) {
  const { id, tab, page } = profile
  const path = '/api/players/' + id + '?' + tab + '=' + page
  const { data, pending } = useArchive<PlayerHistory>(path)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!data || !profile.selected) return
    const row = list.current?.querySelector<HTMLButtonElement>('[data-game="' + profile.selected + '"]')
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [data, profile.selected])
  if (!data) return pending
  const games = tab === 'games'
  const total = games ? data.gamesTotal : data.tournamentsTotal
  const pages = Math.ceil(total / historyPageSize)
  return (
    <div className="archive-layout">
      <Card player={data.player} notify={notify} actions={actions} friendOnline={friendOnline} />
      <section className="archive">
        <div className="segments archive-tabs" role="group" aria-label="История игрока">
          <button
            aria-pressed={games}
            onClick={() => update({ tab: 'games', page: 0, selected: undefined })}
          >
            Партии <small>{data.gamesTotal}</small>
          </button>
          <button
            aria-pressed={!games}
            onClick={() => update({ tab: 'tournaments', page: 0, selected: undefined })}
          >
            Турниры <small>{data.tournamentsTotal}</small>
          </button>
        </div>
        {games ? (
          <small className="muted">
            {viewerId === id
              ? 'Закрытые партии видны только вам и сопернику.'
              : 'Видны открытые партии и ваши совместные игры.'}
          </small>
        ) : (
          <small className="muted">
            {browse ? 'Выберите турнир, чтобы открыть сетку.' : 'Сетка доступна после выхода из партии.'}
          </small>
        )}
        {!total ? (
          <div className="archive-empty">
            {games ? <ClockCounterClockwiseIcon weight="duotone" /> : <TrophyIcon weight="duotone" />}
            <h3>{games ? 'Пока нет доступных партий' : 'Турниров пока нет'}</h3>
            <p className="muted">
              {games
                ? 'Здесь появятся завершённые сетевые партии.'
                : 'Здесь появятся турниры с участием игрока.'}
            </p>
          </div>
        ) : (
          <div className="archive-list" ref={list}>
            {games
              ? data.games.map((g) => (
                  <GameRow
                    key={g.code + g.round}
                    game={g}
                    select={() =>
                      update({ replay: { code: g.code, round: g.round, isPrivate: g.isPrivate } })
                    }
                  />
                ))
              : data.tournaments.map((t) => <CupRow key={t.code} t={t} browse={browse} />)}
          </div>
        )}
        {pages > 1 && (
          <div className="archive-pagination">
            <button
              className="secondary"
              disabled={!page}
              aria-label="Предыдущая страница"
              onClick={() => update({ page: page - 1, selected: undefined })}
            >
              <CaretLeftIcon weight="bold" />
            </button>
            <span>
              {page + 1} из {pages}
            </span>
            <button
              className="secondary"
              disabled={page + 1 >= pages}
              aria-label="Следующая страница"
              onClick={() => update({ page: page + 1, selected: undefined })}
            >
              <CaretRightIcon weight="bold" />
            </button>
          </div>
        )}
      </section>
    </div>
  )
}

// The log is complete for new games. On older boards only the last top chip
// can be taken back unambiguously. Never guess the preceding move order.
function position(g: GamePosition, step: number) {
  if (step === g.moves) return { board: g.board, line: g.line, lastCell: g.lastCell }
  const board = emptyBoard()
  if (g.moveLog && g.moveLog.length === g.moves) {
    for (let i = 0; i < step; i++) board[g.moveLog[i]].push(i % 2 ? 'black' : 'white')
    return { board, line: [], lastCell: g.moveLog[step - 1] ?? null }
  }
  return {
    board: g.board.map((stack, i) => (i === g.lastCell ? stack.slice(0, -1) : stack)),
    line: [],
    lastCell: null,
  }
}

function Replay({ data: { player, game: g }, model, skin, notify }: Props & { data: GameHistory }) {
  const [step, seek] = useState(g.moves)
  const [playing, play] = useState(false)
  const [view, rotate] = useState<{ id: number; type: 'top' | 'reset' }>({ id: 0, type: 'reset' })
  const full = g.moveLog?.length === g.moves
  const first = full ? 0 : g.lastCell === null ? g.moves : Math.max(0, g.moves - 1)
  const last = step === g.moves
  const replayable = first < g.moves
  const { board, line, lastCell } = position(g, step)
  const title = last
    ? cause(g)
    : !step
      ? 'Начальная позиция'
      : step === g.moves - 1
        ? 'Перед последним ходом'
        : 'Ход ' + step
  const moved = step % 2 ? 'Белые' : 'Чёрные'
  useEffect(() => {
    if (!playing) return
    if (last) {
      play(false)
      return
    }
    const timer = window.setTimeout(() => seek(step + 1), 780)
    return () => window.clearTimeout(timer)
  }, [step, playing, last])
  function jump(to: number) {
    play(false)
    seek(to)
  }
  return (
    <div className="replay-layout" data-result={g.result}>
      <div className="replay-info">
        <div className="replay-result">
          <b>
            {results[g.result]} · {ratingResult(g)}
          </b>
          <small>{when(g.finishedAt || g.createdAt)}</small>
        </div>
        <div className="replay-pair">
          {[
            { ...player, color: g.color },
            { ...g.opponent, color: flip(g.color) },
          ].map(({ id, name, color }) => (
            <div key={color} className={g.winner === color ? 'replay-winner' : ''}>
              <Chip color={color} />
              <PlayerLink id={id} name={name} />
              {g.winner === color && <TrophyIcon weight="fill" aria-label="Победитель" />}
            </div>
          ))}
        </div>
        <div className="replay-mode">
          {g.tournament && <b>{g.tournament.name}</b>}
          <small>{modeText(g)}</small>
          {g.round > 1 && <small>Партия № {g.round} в комнате</small>}
        </div>
        <Share id={player.id} game={g} notify={notify} />
      </div>
      <section className="replay-stage" aria-label="Повтор партии">
        <div className="replay-top">
          <strong>{title}</strong>
          <div>
            <button
              aria-label={view.type === 'top' ? 'Вид в 3D' : 'Вид сверху'}
              onClick={() => rotate({ id: view.id + 1, type: view.type === 'top' ? 'reset' : 'top' })}
            >
              {view.type === 'top' ? <CubeIcon weight="bold" /> : <GridNineIcon weight="bold" />}
            </button>
            <button
              aria-label="Сбросить ракурс"
              onClick={() => rotate({ id: view.id + 1, type: 'reset' })}
            >
              <ArrowCounterClockwiseIcon weight="bold" />
            </button>
          </div>
        </div>
        <div className="replay-board">
          <Board3D
            model={model}
            skin={skin}
            color={g.color}
            mode={4}
            view={view}
            board={board}
            line={line}
            lastCell={lastCell}
          />
        </div>
        <div className="replay-caption">
          <span>
            {lastCell !== null && step ? (
              moved +
              ' · ' +
              String.fromCharCode(65 + (lastCell % 5)) +
              (Math.floor(lastCell / 5) + 1) +
              ' · уровень ' +
              board[lastCell].length
            ) : (
              <>
                <HandSwipeRightIcon /> Вращайте поле
              </>
            )}
          </span>
          <b>{g.moves ? 'Ход ' + step + ' из ' + g.moves : 'Без ходов'}</b>
        </div>
        {replayable && (
          <>
            <input
              type="range"
              min={first}
              max={g.moves}
              value={step}
              onChange={(e) => jump(Number(e.currentTarget.value))}
              aria-label="Номер хода"
            />
            <div className="replay-controls">
              <button
                aria-label="Предыдущий ход"
                disabled={step <= first}
                onClick={() => jump(step - 1)}
              >
                <SkipBackIcon weight="fill" />
              </button>
              <button
                className="replay-play"
                aria-label={
                  playing
                    ? 'Пауза'
                    : !last
                      ? 'Продолжить повтор'
                      : full
                        ? 'Смотреть с начала'
                        : 'Повторить последний ход'
                }
                onClick={() => {
                  if (last) seek(first)
                  play(!playing)
                }}
              >
                {playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
              </button>
              <button aria-label="Следующий ход" disabled={last} onClick={() => jump(step + 1)}>
                <SkipForwardIcon weight="fill" />
              </button>
              <button
                className="last-step"
                onClick={() => {
                  seek(g.moves - 1)
                  play(true)
                }}
              >
                <ClockCounterClockwiseIcon weight="bold" />
                Последний ход
              </button>
            </div>
            {!full && <small className="muted">Для этой партии сохранился только последний ход.</small>}
          </>
        )}
      </section>
    </div>
  )
}

function Game(props: Props) {
  const { id, replay } = props.profile
  const { data, pending } = useArchive<GameHistory>(
    '/api/players/' + id + '/games/' + replay!.code + '/' + replay!.round,
  )
  useEffect(() => {
    if (data && replay && replay.isPrivate !== data.game.isPrivate) {
      props.update({ replay: { ...replay, isPrivate: data.game.isPrivate } })
    }
  }, [data, replay, props.update])
  return data ? <Replay {...props} data={data} /> : pending
}

export default function PlayerPanel(props: Props) {
  return props.profile.replay ? <Game {...props} /> : <Archive {...props} />
}
