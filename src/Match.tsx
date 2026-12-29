import {
  FlagIcon,
  ArrowClockwiseIcon,
  TrophyIcon,
  RobotIcon,
  CheckCircleIcon,
} from '@phosphor-icons/react'
import type { Color } from '../shared/game'
import type { Room } from '../shared/api'
import { flip, levels, type LocalGame } from './game'
import { Chip } from './Setup'

type Props = {
  room: Room | null
  local: LocalGame | null
  myColor: Color
  next: Color
  moves: number
  busy: boolean
  quit: () => void
  reset: () => void
  replay: () => void
}
export function Match({ room, local, myColor, next, moves, busy, quit, reset, replay }: Props) {
  const winner = room?.winner ?? local?.winner
  const cancelled = room?.status === 'cancelled'
  const done = !!winner || cancelled
  const score = room ? (myColor === room.hostColor ? 1 : -1) * room.hostDelta : 0
  const mine = next === myColor
  const status = cancelled
    ? 'Игра отменена'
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
    <section className={'panel match' + (done ? ' finished' : '')}>
      <div className="status" aria-live="polite">
        <h1>
          {winner === myColor && <TrophyIcon weight="fill" />}
          {status}
        </h1>
        <small>
          {!done
            ? 'Ход ' + (moves + 1)
            : cancelled
              ? 'Без рейтинга'
              : room
                ? (score > 0 ? '+' : '') + score + ' Elo'
                : 'Ходов ' + moves}
        </small>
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
              <Chip color={color} />
              <div className="details">
                <b>
                  {bot && <RobotIcon weight="fill" />}
                  {color === myColor ? 'Вы' : bot ? 'Бот' : player?.name}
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
            </div>
          )
        })}
      </div>
      <p className="muted tip">
        {cancelled
          ? 'Партия остановлена администратором.'
          : room?.reason === 'resign'
            ? winner === myColor
              ? 'Соперник сдался.'
              : 'Вы сдались.'
            : winner === 'draw'
              ? 'Все 64 фишки на поле.'
              : winner
                ? 'Четыре в ряд! Вращайте поле, чтобы рассмотреть линию.'
                : mine
                  ? 'Нажмите на свободную ячейку или стопку, чтобы поставить фишку.'
                  : 'Вращайте поле, чтобы рассмотреть стопки со всех сторон.'}
      </p>
      <div className="match-actions">
        {done ? (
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
    'С ботом можно играть без регистрации. Для игры вдвоём войдите в аккаунт и откройте «Онлайн». Создайте комнату и пришлите другу ссылку или введите его код.',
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
              Рейтинг Elo начинается с 1200 и меняется только в онлайн-партиях. Если сдаться,
              засчитывается поражение.
            </p>
          )}
        </div>
      ))}
      <button className="primary" onClick={close}>
        <CheckCircleIcon weight="fill" />
        Понятно
      </button>
    </div>
  )
}
