import { useState } from 'react'
import {
  CaretDownIcon,
  CheckCircleIcon,
  InfinityIcon,
  LightningIcon,
  TimerIcon,
} from '@phosphor-icons/react'
import { control, limits, type TimeControl } from '../shared/clock'

const modes = {
  classic: { name: 'Классика', icon: InfinityIcon, desc: 'Играйте в своём темпе без часов.' },
  blitz: {
    name: 'Блиц',
    icon: LightningIcon,
    desc: 'У каждого игрока свой запас времени на всю партию.',
  },
  timed: {
    name: 'Ограничение по времени',
    icon: TimerIcon,
    desc: 'В начале каждого хода таймер запускается заново.',
  },
}
export function modeText({ mode, seconds }: TimeControl) {
  if (mode === 'blitz') return 'Блиц · ' + seconds / 60 + ' мин на игрока'
  if (mode === 'timed') return 'На время · ' + seconds + ' сек на ход'
  return 'Классика · без часов'
}
export function ModeButton({ value, onClick }: { value: TimeControl; onClick: () => void }) {
  const Icon = modes[value.mode].icon
  return (
    <button
      className="mode-select"
      aria-label={'Режим игры. ' + modeText(value)}
      onClick={onClick}
      aria-haspopup="dialog"
    >
      <Icon weight="bold" />
      <span>{value.mode === 'timed' ? 'На время' : modes[value.mode].name}</span>
      <small>
        {value.mode === 'classic'
          ? 'Без часов'
          : value.mode === 'blitz'
            ? value.seconds / 60 + ' мин на игрока'
            : value.seconds + ' сек на ход'}
      </small>
      <CaretDownIcon weight="bold" />
    </button>
  )
}

export function ModePicker({ value, apply }: { value: TimeControl; apply: (v: TimeControl) => void }) {
  const [draft, setDraft] = useState(value)
  return (
    <div className="stack mode-picker">
      {(Object.keys(modes) as TimeControl['mode'][]).map((mode) => {
        const { name, icon: Icon, desc } = modes[mode]
        const active = mode === draft.mode
        return (
          <div key={mode} className={active ? 'mode-card picked' : 'mode-card'}>
            <button
              aria-pressed={active}
              aria-label={name}
              onClick={() => {
                if (!active) setDraft(mode === value.mode ? value : control(mode))
              }}
            >
              <Icon weight="bold" />
              <span>
                <b>{name}</b>
                <small>{desc}</small>
              </span>
              {active && <CheckCircleIcon weight="fill" />}
            </button>
            {active && mode !== 'classic' && (
              <div className="segments" role="group" aria-label="Время">
                {limits[mode].map((n) => (
                  <button
                    key={n}
                    aria-pressed={draft.seconds === n}
                    onClick={() => setDraft(control(mode, n))}
                  >
                    {mode === 'blitz' ? n / 60 + ' мин' : n + ' сек'}
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}
      <p className="muted">Если время вышло, победа присуждается сопернику.</p>
      <button className="primary" onClick={() => apply(draft)}>
        Применить
      </button>
    </div>
  )
}
