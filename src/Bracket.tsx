import { useState, type CSSProperties } from 'react'
import { CheckCircleIcon, EyeIcon, MedalIcon, StarFourIcon, TrophyIcon } from '@phosphor-icons/react'
import type { Tournament, TournamentMatch } from '../shared/api'
import { bracket, matchName, roundName } from '../shared/bracket'
import { PlayerLink } from './PlayerLink'
import { Avatar } from './Avatar'

export function Cup() {
  return (
    <div className="cup-art" aria-hidden="true">
      <StarFourIcon weight="fill" />
      <TrophyIcon weight="fill" />
      <StarFourIcon weight="fill" />
    </div>
  )
}

function Results({ tournament: t, userId }: { tournament: Tournament; userId?: string }) {
  const ranked = [...t.entries].sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity))
  const finalists = ranked.filter((p) => p.place && p.place <= 3)
  const own = ranked.find((p) => p.userId === userId)
  return (
    <section className="cup-results">
      {finalists.length === 3 && (
        <div className="cup-podium" role="group" aria-label="Пьедестал">
          {finalists.map((p) => (
            <div key={p.id} data-medal={p.place}>
              {p.place === 1 ? <TrophyIcon weight="fill" /> : <MedalIcon weight="fill" />}
              <small>{p.place === 1 ? 'Золото' : p.place === 2 ? 'Серебро' : 'Бронза'}</small>
              <h3>
                <PlayerLink id={p.userId} name={p.name} />
              </h3>
            </div>
          ))}
        </div>
      )}
      <div className="cup-results-title">
        <h3>{t.status === 'finished' ? 'Итоги турнира' : 'Текущие результаты'}</h3>
        {t.status === 'finished' && own?.place && (
          <b>
            Ваше место — {own.place} из {t.size}
          </b>
        )}
      </div>
      <table aria-label="Места участников">
        <thead>
          <tr>
            <th scope="col">Место</th>
            <th scope="col">Игрок</th>
            <th scope="col">Elo</th>
          </tr>
        </thead>
        <tbody>
          {ranked.map((p) => (
            <tr key={p.id} className={p.userId === userId ? 'mine' : ''}>
              <td>{p.place ?? '—'}</td>
              <td>
                <div>
                  {p.avatar && <Avatar player={p} className="list-avatar" />}
                  <PlayerLink id={p.userId} name={p.name} />
                  {p.userId === userId && <small>Вы</small>}
                </div>
              </td>
              <td>{p.rating || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {t.status === 'playing' && (
        <p className="muted">Место появится, когда участник завершит свои партии.</p>
      )}
    </section>
  )
}

const main = (m: TournamentMatch) => !m.kind || m.kind === 'main'
const live = (m: TournamentMatch) => m.status === 'playing'
type Pane = 'gold' | 'places' | 'results'

export function Bracket({
  tournament: t,
  userId,
  watch,
  busy,
  liveOnly,
}: {
  tournament: Tournament
  userId?: string
  watch: (code: string) => void
  busy: boolean
  liveOnly?: boolean
}) {
  const stages = Math.ceil(Math.log2(t.size))
  const preview = t.status === 'waiting'
  const tree = preview
    ? bracket(
        Array.from({ length: t.size }, (_, i) => 'Участник ' + (i + 1)),
        t.format,
      )
    : t.matches
  const gold = tree.filter(main)
  const playoffs = tree.filter((m) => !main(m))
  const [view, choose] = useState<Pane>()
  const pane = !playoffs.length
    ? 'gold'
    : (view ?? (t.status === 'finished' ? 'results' : preview || gold.some(live) ? 'gold' : 'places'))
  const rounds = Array.from({ length: stages }, (_, i) =>
    gold.filter((m) => m.stage === i + 1).sort((x, y) => x.slot - y.slot),
  )
  const [selected, select] = useState<number>()
  const current = rounds.findIndex((matches) => matches.some(live))
  const visible = selected ?? (preview ? 0 : current === -1 ? stages - 1 : current)
  const people = new Map(t.entries.map((e) => [e.id, e]))
  const player = (id: string | null) => (id && people.get(id)) || null
  // All numbers refer to the same draw, including across the gold and placement brackets.
  const number = (m: TournamentMatch) => tree.indexOf(m) + 1

  function seat(m: TournamentMatch, id: string | null, side: 0 | 1) {
    if (preview && id) return id
    const source = m.sources?.[side]
    if (!main(m)) {
      if (!source) return 'Без соперника'
      if (tree[source.index].kind === 'main' && tree[source.index].stage === stages)
        return 'Из финала за золото'
      return (source.outcome === 'loser' ? 'Проигравший №' : 'Победитель №') + (source.index + 1)
    }
    const prior = rounds[m.stage - 2]?.[m.slot * 2 + side]
    if (preview && prior?.stage === 1 && !prior.b) return prior.a
    return m.status === 'bye' || !prior || prior.status === 'bye'
      ? 'Без соперника'
      : 'Победитель №' + number(prior)
  }
  function line(m: TournamentMatch, id: string | null, side: 0 | 1) {
    const p = player(id)
    const won = !!p && m.winner === id
    const mine = !!p && p.userId === userId
    const withdrawn = p?.out && !p.place && (m.status === 'pending' || m.status === 'bye')
    return (
      <div
        className={
          'bracket-person' + (won ? ' won' : '') + (mine ? ' mine' : '') + (!p ? ' undecided' : '')
        }
      >
        {p?.avatar && <Avatar player={p} className="bracket-avatar" />}
        <span>{p ? <PlayerLink id={p.userId} name={p.name} /> : seat(m, id, side)}</span>
        {mine && <small>Вы</small>}
        {won ? (
          <CheckCircleIcon aria-label="Победа" weight="fill" />
        ) : (
          p && <small>{withdrawn ? 'Выбыл' : p.rating}</small>
        )}
      </div>
    )
  }
  function card(m: TournamentMatch) {
    const isLive = live(m) && !!m.room
    const free = m.status === 'bye' || (preview && m.stage === 1 && !m.b && !m.sources?.[1])
    const label = free
      ? 'Без игры'
      : m.status === 'finished'
        ? 'Завершено'
        : preview
          ? 'До жеребьёвки'
          : 'Ждём игроков'
    return (
      <div className={'bracket-card' + (isLive ? ' live' : '')}>
        <div className="bracket-info">
          <span>
            {main(m) && m.stage === stages && <TrophyIcon weight="fill" />}№ {number(m)}
          </span>
          {isLive ? (
            <button
              aria-label={'Смотреть ' + player(m.a)?.name + ' — ' + player(m.b)?.name}
              disabled={busy}
              onClick={() => watch(m.room!)}
            >
              <EyeIcon weight="fill" />
              Смотреть
            </button>
          ) : (
            <small>{label}</small>
          )}
        </div>
        {line(m, m.a, 0)}
        {line(m, m.b, 1)}
      </div>
    )
  }

  function placementGroup(group: number, title: string, description: string) {
    const matches = playoffs.filter((m) => (m.group ?? 2) === group)
    if (!matches.length) return null
    const stagesInGroup = [...new Set(matches.map((m) => m.stage))].sort((a, b) => a - b)
    return (
      <section className="playoff-group" aria-label={title}>
        <h3>
          {title}
          {matches.some(live) && <i className="live-dot" aria-label="Идёт игра" />}
        </h3>
        <p className="muted">{description}</p>
        <div className="playoff-rounds">
          {stagesInGroup.map((stage) => (
            <div key={stage}>
              {matches
                .filter((m) => m.stage === stage)
                .sort((a, b) => a.places![0] - b.places![0] || a.slot - b.slot)
                .map((m) => (
                  <div className="playoff-pair" key={number(m)}>
                    <b>{matchName(stages, m)}</b>
                    {card(m)}
                  </div>
                ))}
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (liveOnly)
    return (
      <section className="live-pairs" aria-label="Текущие встречи">
        {tree.filter(live).map((m) => (
          <div key={m.room}>
            <b>{matchName(stages, m)}</b>
            {card(m)}
          </div>
        ))}
      </section>
    )
  return (
    <section aria-label="Турнирная сетка" className="cup-bracket">
      {!!playoffs.length && (
        <div className="segments cup-views" role="group" aria-label="Раздел турнира">
          <button aria-pressed={pane === 'gold'} onClick={() => choose('gold')}>
            За золото{gold.some(live) && <i className="live-dot" aria-label="Идёт игра" />}
          </button>
          <button aria-pressed={pane === 'places'} onClick={() => choose('places')}>
            За места{playoffs.some(live) && <i className="live-dot" aria-label="Идёт игра" />}
          </button>
          {!preview && (
            <button aria-pressed={pane === 'results'} onClick={() => choose('results')}>
              Таблица
            </button>
          )}
        </div>
      )}
      {pane === 'results' ? (
        <Results tournament={t} userId={userId} />
      ) : pane === 'places' ? (
        <>
          {placementGroup(
            2,
            'Серебро и бронза',
            t.size === 3
              ? 'Проигравшие в полуфинале и финале разыграют второе и третье места.'
              : 'Проигравшие в полуфиналах играют за выход на пьедестал. Проигравший занимает 4-е место. Победитель встретится с финалистом в партии за серебро.',
          )}
          {placementGroup(
            5,
            'Места с 5-го по ' + Math.min(8, t.size) + '-е',
            'Здесь играют проигравшие в четвертьфиналах.',
          )}
          {placementGroup(9, 'Места с 9-го по ' + t.size + '-е', 'Здесь играют проигравшие в ⅛ финала.')}
          {(t.size === 5 || t.size === 9) && (
            <p className="muted">{t.size}-е место займёт проигравший в первом раунде.</p>
          )}
        </>
      ) : (
        <>
          <div className="stage-pick" role="group" aria-label="Раунд">
            {rounds.map((matches, i) => (
              <button key={i} onClick={() => select(i)} aria-pressed={visible === i}>
                {roundName(stages, i + 1)}
                {matches.some(live) && <i className="live-dot" aria-label="Идёт игра" />}
              </button>
            ))}
          </div>
          <div className="bracket" data-rounds={stages} style={{ '--rounds': stages } as CSSProperties}>
            {rounds.map((matches, i) => (
              <div key={i} className={'bracket-round' + (visible === i ? ' selected' : '')}>
                <h3>{roundName(stages, i + 1)}</h3>
                <div className="bracket-column">
                  {matches.map((m) => (
                    <div className="bracket-item" key={m.slot}>
                      {card(m)}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
