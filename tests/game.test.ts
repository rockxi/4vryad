import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyBoard, LINES, play, result, turn, type Board } from '../shared/game.ts'
import { chooseMove } from '../shared/ai.ts'

function after(...cells: number[]) {
  let board = emptyBoard()
  for (const cell of cells) board = play(board, cell, turn(board)).board
  return board
}

test('white starts and immutable moves stack bottom up, including on opposing chips', () => {
  const before = emptyBoard()
  assert.equal(before.length, 25)
  assert.equal(new Set(before).size, 25)
  assert.equal(turn(before), 'white')
  const first = play(before, 4, 'white')
  assert.deepEqual(before, emptyBoard())
  assert.equal(turn(first.board), 'black')
  const second = play(first.board, 4, 'black')
  assert.deepEqual(first.board[4], ['white'])
  assert.deepEqual(second.board[4], ['white', 'black'])
  assert.equal(second.winner, null)
  assert.deepEqual(second.line, [])
})

test('invalid cells, malformed boards, wrong side and sixth level are rejected', () => {
  const board = after(0, 0, 0, 0, 0)
  for (const cell of [-1, 25, NaN, Infinity, 1.2, '1' as unknown as number, 0]) {
    assert.throws(() => play(board, cell, 'black'), RangeError)
  }
  assert.throws(() => play(board, 1, 'white'), RangeError)
  assert.throws(() => play([], 0, 'white'), RangeError)
  const invalid = emptyBoard()
  invalid[0] = ['black']
  assert.throws(() => turn(invalid), RangeError)
  invalid[0] = ['white', 'white']
  assert.throws(() => turn(invalid), RangeError)
  invalid[0] = ['white', 'black', 'white', 'black', 'white', 'black']
  assert.throws(() => turn(invalid), RangeError)
  invalid[0] = ['red'] as unknown as Board[number]
  assert.throws(() => turn(invalid), RangeError)
})

test('all 302 possible lines in 13 directions, without wrap-around or duplicates', () => {
  // Independently derive the segments from all valid pairs of endpoints.
  const coord = (i: number) => [i % 5, Math.floor(i / 5) % 5, Math.floor(i / 25)]
  const expected = new Set<string>()
  const directions = new Set<number>()
  for (let start = 0; start < 125; start++) {
    for (let end = start + 1; end < 125; end++) {
      if (coord(start).some((c, k) => (c - coord(end)[k]) % 3 !== 0)) continue
      const delta = (end - start) / 3
      directions.add(delta)
      expected.add([start, start + delta, end - delta, end].join(','))
    }
  }
  assert.equal(directions.size, 13)
  assert.equal(LINES.length, 302)
  assert.deepEqual(new Set(LINES.map((line) => line.join(','))), expected)
  assert.equal(result(after(3, 23, 4, 20, 5, 17, 6)).winner, null)
})

test('horizontal, vertical, ground and rising diagonals win with exact chip coordinates', () => {
  const cases = [
    { history: [0, 24, 1, 23, 2, 22, 3], cells: [0, 1, 2, 3], levels: [0, 0, 0, 0] },
    { history: [0, 17, 24, 17, 3, 17, 12, 17], cells: [17, 17, 17, 17], levels: [0, 1, 2, 3] },
    { history: [4, 24, 8, 23, 12, 21, 16], cells: [4, 8, 12, 16], levels: [0, 0, 0, 0] },
    { history: [0, 6, 6, 12, 12, 18, 12, 18, 23, 18, 18], cells: [0, 6, 12, 18], levels: [0, 1, 2, 3] },
  ]
  for (const { history, cells, levels } of cases) {
    const board = after(...history)
    const { winner, line } = result(board)
    assert.equal(winner, history.length % 2 ? 'white' : 'black')
    assert.deepEqual(
      line,
      cells.map((cell, i) => ({ cell, level: levels[i] })),
    )
    assert.throws(() => play(board, 5, turn(board)), RangeError)
    assert.throws(() => chooseMove(board, 1), RangeError)
  }
})

test('a 64th chip can still win, otherwise both supplies are exhausted', () => {
  const board = after(
    7,
    5,
    4,
    16,
    9,
    21,
    24,
    16,
    5,
    7,
    9,
    15,
    14,
    17,
    13,
    14,
    7,
    1,
    20,
    9,
    2,
    13,
    12,
    14,
    6,
    16,
    20,
    11,
    15,
    6,
    12,
    22,
    10,
    4,
    12,
    10,
    4,
    1,
    13,
    4,
    6,
    2,
    4,
    2,
    5,
    0,
    3,
    1,
    20,
    8,
    6,
    20,
    7,
    2,
    13,
    21,
    14,
    20,
    2,
    24,
    15,
    17,
    16,
  )
  assert.equal(play(board, 19, 'black').winner, 'black')
  const draw = play(board, 10, 'black')
  assert.equal(draw.winner, 'draw')
  assert.deepEqual(draw.line, [])
  assert.throws(() => play(draw.board, 11, 'white'), RangeError)
  assert.throws(() => chooseMove(draw.board, 2), RangeError)
})

test('all AI levels finish a winning line for either colour and leave the position intact', () => {
  for (const difficulty of [1, 2, 3] as const) {
    const board = after(0, 6, 6, 12, 12, 18, 12, 18, 23, 18)
    const copy = structuredClone(board)
    assert.equal(chooseMove(board, difficulty), 18)
    assert.deepEqual(board, copy)
    assert.equal(chooseMove(after(0, 9, 1, 9, 8, 9, 8), difficulty), 9)
  }
})

test('medium and strong block a win, strong also looks ahead to prevent a fork', () => {
  for (const difficulty of [2, 3] as const) {
    assert.equal(chooseMove(after(0, 9, 1, 9, 2), difficulty), 3)
    assert.equal(chooseMove(after(24, 5, 24, 5, 24), difficulty), 24)
  }
  assert.equal(chooseMove(after(0, 11, 1, 13), 3), 12)
})

test('the AI never plays a sixth chip and can play a full game to completion', () => {
  let board = after(12, 12, 12, 12, 12)
  while (!result(board).winner) {
    const cell = chooseMove(board, turn(board) === 'white' ? 1 : 2)
    assert.notEqual(cell, 12)
    board = play(board, cell, turn(board)).board
  }
  assert.ok(board.flat().length <= 64)
})
