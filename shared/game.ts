export type Color = 'white' | 'black'
/** Row-major stacks, with the bottom chip first in each stack. */
export type Board = Color[][]
export type Point = { cell: number; level: number }
export type Result = { winner: Color | 'draw' | null; line: Point[] }

export const SIZE = 5
export const CELLS = SIZE ** 2
export const SUPPLY = 32

export function emptyBoard(): Board {
  return Array.from({ length: CELLS }, () => [])
}

// A position number is cell + level * 25. Take only the positive orientation
// of each axis or diagonal so that every line appears exactly once.
function winningLines() {
  const lines: number[][] = []
  for (let index = 0; index < CELLS * SIZE; index++) {
    const x = index % SIZE
    const z = Math.floor(index / SIZE) % SIZE
    const y = Math.floor(index / CELLS)
    for (const dy of [0, 1]) {
      for (const dz of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          const step = dx + dz * SIZE + dy * CELLS
          if (step <= 0) continue
          const end = [x + dx * 3, z + dz * 3, y + dy * 3]
          if (end.every((c) => c >= 0 && c < SIZE)) {
            lines.push([index, index + step, index + 2 * step, index + 3 * step])
          }
        }
      }
    }
  }
  return lines
}

export const LINES: readonly (readonly number[])[] = winningLines()

export function turn(board: Board): Color {
  if (!Array.isArray(board) || board.length !== CELLS) throw new RangeError('Неверный размер поля')
  let white = 0,
    black = 0
  for (const stack of board) {
    if (!Array.isArray(stack) || stack.length > SIZE) throw new RangeError('Неверная высота стопки')
    for (const color of stack) {
      if (color === 'white') white++
      else if (color === 'black') black++
      else throw new RangeError('Неизвестный цвет фишки')
    }
  }
  if (white < black || white > black + 1 || white > SUPPLY) throw new RangeError('Неверное число фишек')
  return white === black ? 'white' : 'black'
}

function point(index: number): Point {
  return { cell: index % CELLS, level: Math.floor(index / CELLS) }
}

/** Outcome of a position after validating it with turn(). */
export function result(board: Board): Result {
  const at = (i: number) => board[i % CELLS][Math.floor(i / CELLS)]
  for (const line of LINES) {
    const color = at(line[0])
    if (color && line.every((i) => at(i) === color)) return { winner: color, line: line.map(point) }
  }
  const count = board.reduce((n, stack) => n + stack.length, 0)
  return { winner: count === 2 * SUPPLY ? 'draw' : null, line: [] }
}

export function play(board: Board, cell: number, color: Color): Result & { board: Board } {
  const next = turn(board)
  if (result(board).winner) throw new RangeError('Партия уже завершена')
  if (color !== next) throw new RangeError('Сейчас ход соперника')
  if (!Number.isInteger(cell) || cell < 0 || cell >= CELLS) throw new RangeError('Нет такой ячейки')
  if (board[cell].length >= SIZE) throw new RangeError('В стопке уже пять фишек')
  const copy = board.map((stack) => stack.slice())
  copy[cell].push(color)
  return { board: copy, ...result(copy) }
}
