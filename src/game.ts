import { useEffect, useState } from 'react'
import { emptyBoard, play, turn, type Board, type Color, type Result } from '../shared/game'
import { chooseMove } from '../shared/ai'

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
export type LocalGame = Result & { board: Board; moves: number[]; color: Color; level: Level }
function start(color: Color, level: Level): LocalGame {
  return { board: emptyBoard(), moves: [], color, level, winner: null, line: [] }
}
function add(game: LocalGame, cell: number) {
  return { ...game, ...play(game.board, cell, turn(game.board)), moves: [...game.moves, cell] }
}
function recover() {
  try {
    const { moves, color, level } = JSON.parse(sessionStorage.getItem('game') || 'null')
    if (!['black', 'white'].includes(color) || ![1, 2, 3].includes(level) || !Array.isArray(moves))
      return null
    return moves.reduce<LocalGame>(add, start(color, level))
  } catch {
    return null
  }
}
export function useLocal() {
  const [local, setLocal] = useState<LocalGame | null>(recover)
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
        () => setLocal((previous) => (previous === local ? add(local, cell) : previous)),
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
    begin: (color: Choice, level: Level) => setLocal(start(pick(color), level)),
    end: () => setLocal(null),
    move: (cell: number) =>
      setLocal((g) =>
        g && !g.winner && turn(g.board) === g.color && g.board[cell].length < 5 ? add(g, cell) : g,
      ),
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
