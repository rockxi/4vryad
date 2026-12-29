import { useEffect, useState } from 'react'
import { LightningIcon, TimerIcon } from '@phosphor-icons/react'
import { remaining, type TimeControl } from '../shared/clock'
import type { Room } from '../shared/api'
import type { Color } from '../shared/game'
import { flip, type LocalGame } from './game'
import { modeText } from './Modes'
import './clocks.css'

type ClockProps = {
  match: Room | LocalGame
  next: Color
  serverOffsetMs?: number
}

export function OfferClock({ expiresAt, offset = 0 }: { expiresAt: number; offset?: number }) {
  const [, update] = useState(0)
  useEffect(() => {
    const tick = window.setInterval(() => update((v) => v + 1), 1000)
    return () => clearInterval(tick)
  }, [])
  const left = Math.max(0, Math.ceil((expiresAt - Date.now() - offset) / 1000))
  return (
    <span role="timer" aria-label="Время на ответ">
      {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
    </span>
  )
}

function pad(n: number) {
  return String(n).padStart(2, '0')
}

export function ModeLabel(rules: TimeControl) {
  if (rules.mode === 'classic') return null
  return (
    <span className="clock-mode">
      {rules.mode === 'blitz' ? <LightningIcon weight="fill" /> : <TimerIcon weight="bold" />}
      {modeText(rules)}
    </span>
  )
}

export function PlayerClock({ match, next, color, serverOffsetMs = 0 }: ClockProps & { color: Color }) {
  const running = !match.winner && color === next && match.clock.startedAt !== null
  const offset = 'serverNow' in match ? serverOffsetMs : 0
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!running) return
    let timer: number
    function schedule() {
      clearTimeout(timer)
      const ms = remaining(match.clock, color, next, Date.now() + offset)
      // Redraw only this number at the next visible second boundary.
      if (ms > 0) timer = window.setTimeout(tick, ms % 1000 || 1000)
    }
    function tick() {
      redraw((n) => n + 1)
      schedule()
    }
    schedule()
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('pageshow', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
      window.removeEventListener('pageshow', tick)
    }
  }, [match.clock, running, color, next, offset])

  const seconds = Math.ceil(remaining(match.clock, color, next, Date.now() + offset) / 1000)
  const label = color === 'white' ? 'Время белых' : 'Время чёрных'
  return (
    <span
      className="player-clock"
      role="timer"
      aria-label={label}
      data-active={running}
      data-urgent={(running && seconds <= 10) || (match.reason === 'timeout' && seconds === 0)}
    >
      {pad(Math.floor(seconds / 60))}:{pad(seconds % 60)}
    </span>
  )
}

export function CompactClocks({
  myColor,
  watching,
  ...props
}: ClockProps & { myColor: Color; watching?: boolean }) {
  const { match, next } = props
  if (match.mode === 'classic' || match.winner || ('status' in match && match.status !== 'playing'))
    return null
  return (
    <span className="compact-clocks">
      {[myColor, flip(myColor)].map((color) => (
        <span className={'compact-clock' + (color === next ? ' current' : '')} key={color}>
          <i aria-hidden="true" className={'chip ' + color} />
          <span className="compact-name">
            {watching
              ? color === 'white'
                ? 'Белые'
                : 'Чёрные'
              : color === myColor
                ? 'Вы'
                : 'level' in match
                  ? 'Бот'
                  : 'Соперник'}
          </span>
          <PlayerClock {...props} color={color} />
        </span>
      ))}
    </span>
  )
}
