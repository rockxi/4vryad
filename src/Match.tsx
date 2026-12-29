import { useEffect, useState } from 'react'
import {
  FlagIcon,
  EyeIcon,
  SignOutIcon,
  ArrowClockwiseIcon,
  TrophyIcon,
  RobotIcon,
  CheckCircleIcon,
  TreeStructureIcon,
} from '@phosphor-icons/react'
import type { Color } from '../shared/game'
import type { RematchAction, Room } from '../shared/api'
import { flip, levels, type LocalGame } from './game'
import { Chip } from './Setup'
import { ShareWatch } from './Watch'
import { PlayerLink } from './PlayerLink'
import { Avatar } from './Avatar'
import { ModeLabel, OfferClock, PlayerClock } from './Clocks'

type Props = {
  watching: boolean
  stage?: string
  place?: number | null
  notify: (text: string) => void
  room: Room | null
  local: LocalGame | null
  myColor: Color
  next: Color
  moves: number
  serverOffsetMs?: number
  busy: boolean
  quit: () => void
  reset: () => void
  replay: () => void
  rematch: (action: RematchAction) => void
}

function FirstMove({ start, offset = 0 }: { start: number; offset?: number }) {
  const [, tick] = useState(0)
  const left = Math.ceil((start - Date.now() - offset) / 1000)
  useEffect(() => {
    if (left <= 0) return
    const handle = setTimeout(() => tick((n) => n + 1), 1000)
    return () => clearTimeout(handle)
  }, [left, start, offset])
  return left > 0 ? <> · Часы через {left} с</> : null
}

function matchTip(match: Room | LocalGame, myColor: Color, myTurn: boolean) {
  switch (match.reason) {
    case 'moderation':
    case 'cancel':
      return 'Партия остановлена администратором.'
    case 'timeout':
      if (match.winner !== myColor) return 'У вас закончилось время.'
      return 'level' in match ? 'У бота закончилось время.' : 'У соперника закончилось время.'
    case 'resign':
      return match.winner === myColor ? 'Соперник сдался.' : 'Вы сдались.'
    case 'draw':
      return 'Все 64 фишки на поле.'
    case 'line':
      return 'Четыре в ряд! Вращайте поле, чтобы рассмотреть линию.'
    default:
      return myTurn
        ? 'Нажмите на свободную ячейку или стопку, чтобы поставить фишку.'
        : 'Вращайте поле, чтобы рассмотреть стопки со всех сторон.'
  }
}

function spectatorStatus(next: Color, winner: Room['winner']) {
  if (winner === 'draw') return 'Ничья'
  if (winner) return winner === 'white' ? 'Белые победили' : 'Чёрные победили'
  return next === 'white' ? 'Ход белых' : 'Ход чёрных'
}

function spectatorTip(room: Room) {
  const loser = room.winner === 'white' ? 'чёрных' : 'белых'
  if (room.reason === 'timeout') return 'У ' + loser + ' закончилось время.'
  if (room.reason === 'resign') return room.winner === 'white' ? 'Чёрные сдались.' : 'Белые сдались.'
  if (room.winner) return matchTip(room, 'white', false)
  return 'Вращайте поле или переключитесь на вид сверху. Ваш ракурс виден только вам.'
}

export function Match({
  watching,
  stage,
  place,
  notify,
  room,
  local,
  myColor,
  next,
  moves,
  serverOffsetMs,
  busy,
  quit,
  reset,
  replay,
  rematch,
}: Props) {
  const match = room ?? local
  if (!match) return null
  const clocked = match.mode !== 'classic'
  const winner = match.winner
  const cancelled = room?.status === 'cancelled'
  const done = !!winner || cancelled
  const score = room ? (myColor === room.hostColor ? 1 : -1) * room.hostDelta : 0
  const mine = next === myColor
  const canRematch = !watching && room?.status === 'finished' && room.canRematch !== false
  const offer = canRematch ? room.rematch : null
  const outgoing = offer && offer.by === (room?.hostColor === myColor ? room.host.id : room?.guest?.id)
  const status = cancelled
    ? 'Игра отменена'
    : watching
      ? spectatorStatus(next, winner)
      : winner === 'draw'
        ? 'Ничья'
        : winner
          ? winner === myColor
            ? 'Вы победили!'
            : 'Вы проиграли'
          : mine
            ? busy
              ? 'Отправляем ход…'
              : 'Ваш ход'
            : local
              ? 'Бот думает…'
              : 'Ход соперника'
  return (
    <section className={'panel match' + (done ? ' finished' : '') + (clocked ? ' clocked' : '')}>
      <div>
        {watching && (
          <div className="spectator-label">
            <EyeIcon weight="fill" />
            Режим наблюдателя
          </div>
        )}
        <div className="status" aria-live="polite" data-unrated={room?.rated === false}>
          <h1>
            {!watching && winner === myColor && <TrophyIcon weight="fill" />}
            {status}
          </h1>
          <small>
            {!done
              ? 'Ход ' + (moves + 1)
              : cancelled || room?.rated === false
                ? 'Без рейтинга'
                : room && !watching
                  ? (score > 0 ? '+' : '') + score + ' Elo'
                  : 'Ходов ' + moves}
          </small>
        </div>
        <ModeLabel mode={match.mode} seconds={match.seconds} />
        {!done && room?.rated === false && <span className="unrated-label">Без рейтинга</span>}
        {room?.tournament && (
          <span className="cup-round-label">
            {stage || 'Турнир'}
            {!watching && done && place && ' · Ваше место — ' + place}
            {!watching && !done && (myColor === 'white' ? ' · Вы белыми' : ' · Вы чёрными')}
            {!done && !moves && room.clock.startedAt !== null && (
              <FirstMove start={room.clock.startedAt} offset={serverOffsetMs} />
            )}
          </span>
        )}
      </div>
      <div className="players">
        {[myColor, flip(myColor)].map((color) => {
          const player = room ? (room.hostColor === color ? room.host : room.guest) : null
          const bot = local && color !== myColor
          const remaining = 32 - (color === 'white' ? Math.ceil(moves / 2) : Math.floor(moves / 2))
          return (
            <div
              key={color}
              className={'player' + ((!done && next === color) || winner === color ? ' active' : '')}
            >
              {player?.avatar ? (
                <span className="match-portrait">
                  <Avatar player={player} />
                  <Chip color={color} />
                </span>
              ) : (
                <Chip color={color} />
              )}
              <div className="details">
                <b>
                  {bot && <RobotIcon weight="fill" />}
                  {!watching && color === myColor
                    ? 'Вы'
                    : bot
                      ? 'Бот'
                      : player && <PlayerLink id={player.id} name={player.name} />}
                </b>
                <small>
                  {player
                    ? player.rating + ' Elo'
                    : bot
                      ? levels[local.level - 1]
                      : color === 'white'
                        ? 'Белые'
                        : 'Чёрные'}
                </small>
              </div>
              <span className="number" title="Осталось фишек">
                {remaining}
              </span>
              {clocked && (
                <PlayerClock match={match} next={next} color={color} serverOffsetMs={serverOffsetMs} />
              )}
            </div>
          )
        })}
      </div>
      {offer ? (
        <div className="rematch-status">
          <span role="status">{outgoing ? 'Ждём ответа соперника' : 'Соперник предлагает реванш'}</span>
          <OfferClock expiresAt={offer.expiresAt} offset={serverOffsetMs} />
          <small>В новой партии вы играете {myColor === 'white' ? 'чёрными' : 'белыми'}.</small>
        </div>
      ) : (
        <p className="muted tip">
          {watching && room ? spectatorTip(room) : matchTip(match, myColor, mine)}
        </p>
      )}
      <div className={'match-actions' + (canRematch ? ' rematch-actions' : '')}>
        {room?.tournament && (watching || done) ? (
          <button className={watching ? 'secondary stop-watch' : 'primary'} onClick={reset}>
            <TreeStructureIcon weight="bold" />К сетке турнира
          </button>
        ) : watching ? (
          <button className="secondary stop-watch" onClick={reset}>
            <SignOutIcon weight="bold" /> Выйти из просмотра
          </button>
        ) : canRematch ? (
          offer && !outgoing ? (
            <>
              <button className="primary" disabled={busy} onClick={() => rematch('accept')}>
                Принять реванш
              </button>
              <button className="secondary" disabled={busy} onClick={() => rematch('decline')}>
                Отклонить
              </button>
            </>
          ) : (
            <>
              {outgoing ? (
                <button className="secondary" disabled={busy} onClick={() => rematch('cancel')}>
                  Отозвать предложение
                </button>
              ) : (
                <button className="primary" disabled={busy} onClick={() => rematch('offer')}>
                  <ArrowClockwiseIcon weight="bold" /> Предложить реванш
                </button>
              )}
              <button className="plain" disabled={busy} onClick={reset}>
                Новая игра
              </button>
            </>
          )
        ) : done ? (
          <>
            <button className="primary" onClick={reset}>
              Новая игра
            </button>
            {local && (
              <button className="secondary" onClick={replay}>
                <ArrowClockwiseIcon weight="bold" />
                Ещё раз
              </button>
            )}
          </>
        ) : (
          <button className="secondary" onClick={quit} disabled={busy}>
            <FlagIcon weight="fill" />
            {room ? 'Сдаться' : 'Завершить'}
          </button>
        )}
        {room && !room.isPrivate && !done && <ShareWatch code={room.code} notify={notify} />}
      </div>
    </section>
  )
}

const guide = [
  [
    'Соберите четвёрку',
    'Четыре фишки вашего цвета должны стоять подряд на одной прямой. Линия может пройти вдоль поля, вверх по стопке или по диагонали.',
  ],
  [
    'Поставьте фишку',
    'Белые ходят первыми. Нажмите на любую из 25 ячеек или поставьте фишку поверх своей или чужой. В стопке помещается до пяти фишек.',
  ],
  [
    'Осмотрите поле',
    'Потяните поле пальцем или мышью. Кнопка с сеткой покажет вид сверху, круговая стрелка вернёт начальный ракурс. Цвета колец помогают ориентироваться.',
  ],
  [
    'Выберите соперника',
    'С ботом можно играть без регистрации. Для игры вдвоём войдите в аккаунт и откройте «Онлайн». Выберите «На рейтинг» или «Без рейтинга», создайте комнату и пришлите другу ссылку. Если у вас уже есть код, нажмите «Найти комнату».',
  ],
  [
    'Выберите время',
    'В классической партии часов нет. В блице у каждого игрока свой запас времени на всю партию. В режиме «Ограничение по времени» отсчёт начинается заново на каждом ходу.',
  ],
  [
    'Пригласите друга',
    'Откройте «Друзья» → «Найти» или выберите имя в рейтинге. Нажмите «В друзья» для отправки заявки или «Вызвать на бой» для личного приглашения. На ответ есть пять минут. В закрытой комнате место закреплено за приглашённым игроком, в открытой его может занять любой.',
  ],
  [
    'Смотрите открытые партии',
    'В разделе «Онлайн» нажмите «Смотреть» и выберите двух игроков. Регистрация не нужна. Значок ссылки в открытой партии позволяет пригласить зрителей. К комнатам по коду наблюдатели подключиться не могут.',
  ],
  [
    'Участвуйте в турнирах',
    'В турнире на выбывание одно поражение завершает участие. В формате «За все места» проигравшие продолжают борьбу в своей части сетки. После поражения в полуфинале ещё можно выиграть серебро. Между встречами можно смотреть другие игры. Ваша следующая партия откроется сама.',
  ],
  [
    'Посмотрите партию в 3D',
    'В своём профиле выберите «История партий и турниров». Профиль другого игрока откроется по имени в рейтинге или по аватарке в чате. Выберите партию, чтобы осмотреть финальную позицию и повторить последний ход. Закрытые партии доступны только участникам.',
  ],
  [
    'Общайтесь в чате',
    'На главной доступен общий чат. Войдите, чтобы написать сообщение. Наберите @ и выберите игрока из подсказок. В партии доступны общий и приватный чаты. Нажмите на смайлик у поля или в приватном чате, чтобы отправить стикер сопернику. Часы продолжают идти.',
  ],
]
export function Guide({ close }: { close: () => void }) {
  return (
    <div className="guide stack">
      {guide.map(([title, text], i) => (
        <div key={title}>
          <h3>
            <span>{i + 1}</span>
            {title}
          </h3>
          <p>{text}</p>
          {!i && (
            <div className="examples">
              {['По полю', 'В стопке', 'По диагонали', 'В пространстве'].map((name, n) => (
                <div key={name}>
                  <div className={'example n' + n} aria-hidden="true">
                    {[0, 1, 2, 3].map((j) => (
                      <div key={j}>
                        {n === 3 && Array.from({ length: j }, (_, k) => <i key={k} />)}
                        <i className="blue-chip" />
                      </div>
                    ))}
                  </div>
                  <small>{name}</small>
                </div>
              ))}
            </div>
          )}
          {i === 1 && (
            <p>
              У каждого по 32 фишки. Если они закончились и никто не собрал линию, объявляется ничья.
            </p>
          )}
          {i === 3 && (
            <p>
              Начальный рейтинг Elo — 1200. Партии без рейтинга попадают в историю и статистику, а Elo
              остаётся прежним. Если сдаться, засчитывается поражение.
            </p>
          )}
          {i === 4 && (
            <p>
              Ваши часы идут только во время вашего хода, даже если вы открыли настройки или сменили
              вкладку. Если время истекло, вы проигрываете.
            </p>
          )}
        </div>
      ))}
      <a className="account-help" href="/privacy.html" target="_blank" rel="noopener noreferrer">
        Политика конфиденциальности
      </a>
      <button className="primary" onClick={close}>
        <CheckCircleIcon weight="fill" />
        Понятно
      </button>
    </div>
  )
}
