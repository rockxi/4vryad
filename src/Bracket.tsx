import { useState, type CSSProperties } from 'react'
import { CheckCircleIcon, EyeIcon, StarFourIcon, TrophyIcon } from '@phosphor-icons/react'
import type { Tournament, TournamentMatch } from '../shared/api'
import { bracket, roundName } from '../shared/bracket'

export function Cup() {
  return (
    <div className="cup-art" aria-hidden="true">
      <StarFourIcon weight="fill" />
      <TrophyIcon weight="fill" />
      <StarFourIcon weight="fill" />
    </div>
  )
}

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
    ? bracket(Array.from({ length: t.size }, (_, i) => 'Участник ' + (i + 1)))
    : t.matches
  const rounds = Array.from({ length: stages }, (_, i) =>
    tree.filter((m) => m.stage === i + 1).sort((x, y) => x.slot - y.slot),
  )
  const [selected, select] = useState<number>()
  const current = rounds.findIndex((matches) => matches.some((m) => m.status === 'playing'))
  const visible = selected ?? (preview ? 0 : current === -1 ? stages - 1 : current)
  const people = new Map(t.entries.map((e) => [e.id, e]))
  const player = (id: string | null) => (id && people.get(id)) || null
  function line(m: TournamentMatch, id: string | null, side: number) {
    const p = player(id)
    const won = !!p && m.winner === id
    const mine = !!p && p.userId === userId
    const prior = rounds[m.stage - 2]?.[m.slot * 2 + side]
    const placeholder =
      preview && id
        ? id
        : preview && prior?.stage === 1 && !prior.b
          ? prior.a
          : m.status === 'bye' || m.stage === 1 || prior?.status === 'bye'
            ? 'Без соперника'
            : 'Победитель пары ' + (m.slot * 2 + side + 1)
    const withdrawn = p?.out && (m.status === 'pending' || m.status === 'bye')
    return (
      <div
        className={
          'bracket-person' + (won ? ' won' : '') + (mine ? ' mine' : '') + (!p ? ' undecided' : '')
        }
      >
        <span title={p?.name}>{p?.name || placeholder}</span>
        {mine && <small>Вы</small>}
        {won ? (
          <CheckCircleIcon aria-label="Победа" weight="fill" />
        ) : (
          p && <small>{withdrawn ? 'Выбыл' : p.rating}</small>
        )}
      </div>
    )
  }
  if (liveOnly)
    return (
      <section className="live-pairs" aria-label="Текущие встречи">
        {tree
          .filter((m) => m.status === 'playing')
          .map((m) => (
            <button key={m.room} disabled={busy} onClick={() => watch(m.room!)}>
              <small>
                {roundName(stages, m.stage)} · № {m.slot + 1}
              </small>
              <b>
                {player(m.a)?.name} — {player(m.b)?.name}
              </b>
              <span>
                <EyeIcon weight="fill" />
                Смотреть
              </span>
            </button>
          ))}
      </section>
    )
  return (
    <section aria-label="Турнирная сетка" className="cup-bracket">
      <div className="stage-pick" role="group" aria-label="Раунд">
        {rounds.map((matches, i) => (
          <button key={i} onClick={() => select(i)} aria-pressed={visible === i}>
            {roundName(stages, i + 1)}
            {matches.some((m) => m.status === 'playing') && (
              <i className="live-dot" aria-label="Идёт игра" />
            )}
          </button>
        ))}
      </div>
      <div className="bracket" data-rounds={stages} style={{ '--rounds': stages } as CSSProperties}>
        {rounds.map((matches, i) => (
          <div key={i} className={'bracket-round' + (visible === i ? ' selected' : '')}>
            <h3>{roundName(stages, i + 1)}</h3>
            <div className="bracket-column">
              {matches.map((m) => {
                const live = m.status === 'playing' && m.room
                const pair = player(m.a)?.name + ' — ' + player(m.b)?.name
                const label =
                  m.status === 'bye' || (preview && m.stage === 1 && !m.b)
                    ? 'Без игры'
                    : m.status === 'finished'
                      ? 'Завершено'
                      : preview
                        ? 'До жеребьёвки'
                        : 'Ждём игроков'
                return (
                  <div className="bracket-item" key={m.slot}>
                    <div className={'bracket-card' + (live ? ' live' : '')}>
                      <div className="bracket-info">
                        <span>
                          {i === stages - 1 ? <TrophyIcon weight="fill" /> : '№ ' + (m.slot + 1)}
                        </span>
                        {live ? (
                          <button
                            aria-label={'Смотреть ' + pair}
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
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
