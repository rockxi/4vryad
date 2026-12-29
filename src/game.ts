import { useEffect, useRef, useState } from 'react'
import type { User } from '../shared/api'
import { request } from './api'
import { emptyBoard, play, turn, type Board, type Color, type Result } from '../shared/game'
import { chooseMove } from '../shared/ai'
import {
  afterMove,
  control,
  initialClock,
  remaining,
  type Clock,
  type Mode,
  type TimeControl,
} from '../shared/clock'

export type Level = 1 | 2 | 3
export type Choice = Color | 'random'
export const levels = ['Лёгкий', 'Средний', 'Сложный']
export const flip = (color: Color): Color => (color === 'white' ? 'black' : 'white')
export const pick = (choice: Choice): Color =>
  choice === 'random' ? (Math.random() < 0.5 ? 'black' : 'white') : choice
export const demo = emptyBoard()
for (const [key, letters] of Object.entries({
  6: 'b',
  8: 'wb',
  11: 'wb',
  12: 'bww',
  17: 'b',
  18: 'w',
})) {
  demo[Number(key)] = Array.from(letters, (c) => (c === 'b' ? 'black' : 'white'))
}
export type LocalGame = Result &
  TimeControl & {
    board: Board
    moves: number[]
    color: Color
    level: Level
    clock: Clock
    reason: 'timeout' | 'line' | 'draw' | null
    practice?: { id: string; owner: string }
  }

function start(color: Color, level: Level, rules: TimeControl): LocalGame {
  return {
    ...rules,
    board: emptyBoard(),
    moves: [],
    color,
    level,
    winner: null,
    reason: null,
    line: [],
    clock: initialClock(rules, Date.now()),
  }
}

function checkExpiry(game: LocalGame, now: number): LocalGame {
  if (game.winner || game.mode === 'classic') return game
  const side = turn(game.board)
  if (remaining(game.clock, side, side, now) > 0) return game
  return {
    ...game,
    winner: flip(side),
    reason: 'timeout',
    clock: { ...game.clock, [side]: 0, startedAt: null },
  }
}

function add(game: LocalGame, cell: number, now: number): LocalGame {
  const checked = checkExpiry(game, now)
  if (checked.winner) return checked
  const side = turn(game.board)
  const move = play(game.board, cell, side)
  return {
    ...game,
    ...move,
    reason: move.winner === 'draw' ? 'draw' : move.winner ? 'line' : null,
    moves: [...game.moves, cell],
    clock: afterMove(game, game.clock, side, now, !!move.winner),
  }
}

function recover() {
  try {
    const { moves, color, level, mode, seconds, clock, practice } = JSON.parse(
      sessionStorage.getItem('game') || 'null',
    )
    if (!['black', 'white'].includes(color) || ![1, 2, 3].includes(level) || !Array.isArray(moves))
      return null
    // Rebuild the legal position without billing any time for historical moves.
    // Pre-clock saves have no mode and are restored as untimed games.
    const rules = control(mode, seconds)
    const rebuilt = moves.reduce<LocalGame>(
      (g, cell) => {
        if (g.winner) throw new RangeError()
        return add(g, cell, 0)
      },
      start(color, level, control()),
    )
    if (typeof practice?.id === 'string' && typeof practice.owner === 'string')
      rebuilt.practice = { id: practice.id, owner: practice.owner }
    if (rules.mode === 'classic') return rebuilt
    if (
      ![clock.white, clock.black].every(
        (value) => Number.isFinite(value) && value >= 0 && value <= rules.seconds * 1000,
      ) ||
      !(clock.startedAt === null || Number.isFinite(clock.startedAt)) ||
      (!rebuilt.winner && clock.startedAt === null && clock[turn(rebuilt.board)] !== 0)
    )
      return null
    return checkExpiry({ ...rebuilt, ...rules, clock }, Date.now())
  } catch {
    return null
  }
}
export function useLocal(user?: User | null) {
  const [local, setLocal] = useState<LocalGame | null>(recover)
  const owner = user?.telegram ? user.id : undefined
  // Only a transition to a result sends a notice. Opening an old save or signing
  // in on the result screen cannot retroactively claim a game.
  const wasOver = useRef(!!local?.winner)
  useEffect(() => {
    const finished = !wasOver.current && !!local?.winner
    wasOver.current = !!local?.winner
    if (!finished || !owner || local.practice?.owner !== owner) return
    const result = local.winner === 'draw' ? 'draw' : local.winner === local.color ? 'win' : 'loss'
    void request('/api/players/' + owner + '/practice', {
      id: local.practice.id,
      result,
      level: local.level,
    }).catch(() => {
      // A missing network connection must not interrupt local play.
    })
  }, [local, owner])
  useEffect(() => {
    if (!local || local.winner || local.mode === 'classic') return
    const side = turn(local.board)
    const clock = local.clock
    let timer: number
    // A background tab can freeze. Derive the deadline from the turn timestamp
    // both on wake and on every player/worker move, independent of timer delivery.
    function check() {
      clearTimeout(timer)
      const now = Date.now()
      const left = remaining(clock, side, side, now)
      if (left > 0) timer = window.setTimeout(check, left)
      else setLocal((g) => (g && g === local ? checkExpiry(g, now) : g))
    }
    check()
    window.addEventListener('pageshow', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pageshow', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [local])

  useEffect(() => {
    try {
      sessionStorage.setItem('game', JSON.stringify(local))
    } catch {}
    if (!local || local.winner || local.color === turn(local.board)) return
    let worker: Worker | undefined
    let timer: number | undefined
    const begin = performance.now()
    const respond = (cell: number) => {
      worker?.terminate()
      timer = window.setTimeout(
        () => {
          const now = Date.now()
          setLocal((previous) => (previous === local ? add(local, cell, now) : previous))
        },
        Math.max(0, 650 - (performance.now() - begin)),
      )
    }
    const fallback = () => respond(chooseMove(local.board, local.level))
    try {
      worker = new Worker(new URL('./bot.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e) => respond(e.data)
      worker.onerror = fallback
      worker.postMessage({ board: local.board, level: local.level })
    } catch {
      fallback()
    }
    return () => {
      worker?.terminate()
      clearTimeout(timer)
    }
  }, [local])
  return {
    local,
    begin: (color: Choice, level: Level, mode: Mode = 'classic', seconds?: number) => {
      const game = start(pick(color), level, control(mode, seconds))
      const id = owner && globalThis.crypto?.randomUUID?.()
      if (owner && id) game.practice = { id, owner }
      setLocal(game)
    },
    end: () => setLocal(null),
    move: (cell: number) => {
      const now = Date.now()
      setLocal((g) =>
        g && !g.winner && turn(g.board) === g.color && g.board[cell].length < 5 ? add(g, cell, now) : g,
      )
    },
  }
}

export function useSaved<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') ?? initial
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {}
  }, [value, key])
  return [value, set] as const
}

// A short, filtered impact. The sound is synthesized after a user gesture.
let context: AudioContext | undefined
export function enableSound() {
  if (!window.AudioContext) return
  context ??= new AudioContext()
  if (context.state === 'suspended') void context.resume().catch(() => {})
}
export function clickSound(heavy: boolean) {
  if (!context || context.state !== 'running') return
  const ctx = context
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.11), ctx.sampleRate)
  const samples = buffer.getChannelData(0)
  for (let i = 0; i < samples.length; i++) {
    const time = i / ctx.sampleRate
    samples[i] =
      ((Math.random() - 0.5) * 0.65 + Math.sin((heavy ? 3100 : 5200) * time) * 0.45) *
      Math.exp(-time * (heavy ? 55 : 90))
  }
  const src = ctx.createBufferSource()
  src.buffer = buffer
  const filter = ctx.createBiquadFilter()
  filter.frequency.value = heavy ? 1300 : 2400
  src.connect(filter).connect(ctx.destination)
  src.start()
}
