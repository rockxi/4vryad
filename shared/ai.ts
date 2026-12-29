import { CELLS, LINES, SIZE, SUPPLY, result, turn, type Board } from './game.ts'

const linesAt: number[][] = Array.from({ length: SIZE * CELLS }, () => [])
LINES.forEach((line, id) => line.forEach((index) => linesAt[index].push(id)))

// The evaluation counts open lines for each side. A blocked line is worth zero.
const value = [0, 1, 9, 70]
const mate = 100_000
type Move = { cell: number; priority: number }
type Choice = { cell: number; score: number }

/**
 * Level 1 takes wins, then plays randomly. Level 2 blocks immediate losses and
 * favours open lines. Level 3 searches both players' replies, extending forced
 * blocks beyond the normal horizon. Only the worker's private arrays are mutated.
 */
export function chooseMove(board: Board, difficulty: 1 | 2 | 3): number {
  const first = turn(board) === 'white' ? 0 : 1
  if (result(board).winner) throw new RangeError('Партия уже завершена')
  if (![1, 2, 3].includes(difficulty)) throw new RangeError('Неизвестная сложность')

  const heights = board.map((stack) => stack.length)
  const remaining = SUPPLY * 2 - heights.reduce((a, b) => a + b, 0)
  const counts = [new Uint8Array(LINES.length), new Uint8Array(LINES.length)]
  board.forEach((stack, cell) =>
    stack.forEach((color, level) => {
      const side = color === 'white' ? 0 : 1
      for (const line of linesAt[cell + level * CELLS]) counts[side][line]++
    }),
  )

  // The score is always relative to the side to move. Update it by the
  // difference for just the lines through the newly occupied position.
  function evaluate(side: number) {
    let score = 0
    for (let i = 0; i < LINES.length; i++) {
      const own = counts[side][i],
        other = counts[1 - side][i]
      if (!other) score += value[own]
      if (!own) score -= value[other]
    }
    return score
  }

  const initial = evaluate(first)
  const deadline = performance.now() + 420
  const expired = Symbol('timeout')
  let nodes = 0
  let previousBest = -1

  function search(
    side: number,
    depth: number,
    ply: number,
    score: number,
    alpha: number,
    beta: number,
  ): Choice {
    if ((++nodes & 255) === 0 && performance.now() >= deadline) throw expired
    if (ply === remaining) return { cell: -1, score: 0 }
    const own = counts[side],
      other = counts[1 - side]
    const moves: Move[] = []
    let forced: Move | undefined
    let doubleThreat = false
    for (let cell = 0; cell < CELLS; cell++) {
      if (heights[cell] === SIZE) continue
      let priority = 0,
        block = false
      for (const line of linesAt[cell + heights[cell] * CELLS]) {
        const a = own[line],
          b = other[line]
        if (!b) {
          if (a === 3) return { cell, score: mate - ply }
          priority += value[a + 1] - value[a]
        } else if (!a) {
          if (b === 3) block = true
          priority += value[b]
        }
      }
      if (block) {
        if (forced) doubleThreat = true
        forced = { cell, priority }
      }
      if (depth > 0) moves.push({ cell, priority })
    }
    if (difficulty === 1) return { cell: moves[Math.floor(Math.random() * moves.length)].cell, score: 0 }
    // If we cannot win with the last available chip, every legal move draws.
    // The opponent's threats no longer matter, including a double threat.
    if (ply + 1 === remaining) return { cell: moves[0]?.cell ?? -1, score: 0 }
    if (forced && doubleThreat) return { cell: forced.cell, score: ply + 1 - mate }
    if (depth <= 0 && (!forced || depth <= -4)) return { cell: -1, score }
    if (forced) {
      moves.length = 0
      moves.push(forced)
    } else {
      moves.sort((a, b) => b.priority - a.priority)
      if (!ply && previousBest !== -1) {
        const index = moves.findIndex((m) => m.cell === previousBest)
        moves.unshift(...moves.splice(index, 1))
      }
    }
    if (difficulty === 2) return { cell: moves[0].cell, score: score + moves[0].priority }

    let best = { cell: -1, score: -Infinity }
    for (const move of moves) {
      const cell = move.cell
      const lines = linesAt[cell + heights[cell] * CELLS]
      heights[cell]++
      for (const line of lines) own[line]++
      const reply = search(1 - side, depth - 1, ply + 1, -score - move.priority, -beta, -alpha)
      for (const line of lines) own[line]--
      heights[cell]--
      if (-reply.score > best.score) best = { cell, score: -reply.score }
      alpha = Math.max(alpha, best.score)
      if (alpha >= beta) break
    }
    return best
  }

  try {
    for (let depth = 1; depth <= Math.min(remaining, 8); depth++) {
      const choice = search(first, depth, 0, initial, -Infinity, Infinity)
      previousBest = choice.cell
      if (difficulty < 3 || Math.abs(choice.score) >= mate - remaining) break
    }
  } catch (error) {
    if (error !== expired) throw error
    // Ignore the incomplete iteration and use the last fully searched move.
  }
  return previousBest
}
