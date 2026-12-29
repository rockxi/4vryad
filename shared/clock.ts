import type { Color } from './game.ts'

export type Mode = 'classic' | 'blitz' | 'timed'
export type TimeControl = { mode: Mode; seconds: number }
// The balances are in milliseconds at the instant startedAt (Unix ms).
// A null start means that neither clock is running.
export type Clock = { white: number; black: number; startedAt: number | null }

export const limits = {
  classic: [0],
  blitz: [60, 180, 300],
  timed: [15, 30, 60],
}
export function control(mode: unknown = 'classic', seconds?: unknown): TimeControl {
  if (mode !== 'classic' && mode !== 'blitz' && mode !== 'timed') {
    throw new RangeError('Неизвестный режим игры')
  }
  const value = seconds === undefined ? (limits[mode][1] ?? 0) : seconds
  if (typeof value !== 'number' || !limits[mode].includes(value)) {
    throw new RangeError('Выберите допустимое время для этого режима')
  }
  return { mode, seconds: value }
}

export function initialClock(tc: TimeControl, now: number | null): Clock {
  return {
    white: tc.seconds * 1000,
    black: tc.seconds * 1000,
    startedAt: tc.mode === 'classic' ? null : now,
  }
}

export function remaining(clock: Clock, color: Color, turn: Color, now: number): number {
  if (clock.startedAt === null || turn !== color) return clock[color]
  return Math.max(0, clock[color] - Math.max(0, now - clock.startedAt))
}

export function afterMove(
  tc: TimeControl,
  clock: Clock,
  turn: Color,
  now: number,
  finished = false,
): Clock {
  if (tc.mode === 'classic') return clock
  if (!finished && tc.mode === 'timed') return initialClock(tc, now)
  return { ...clock, [turn]: remaining(clock, turn, turn, now), startedAt: finished ? null : now }
}
