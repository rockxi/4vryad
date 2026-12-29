import type { Player, Room, TournamentFormat, TournamentStatus } from './api.ts'
import type { Clock, TimeControl } from './clock.ts'
import type { Board, Color, Point } from './game.ts'

export interface GameSummary extends TimeControl {
  rated?: boolean
  code: string
  round: number
  isPrivate: boolean
  color: Color // profile player's color
  opponent: { id: string | null; name: string; avatar?: string | null }
  result: 'win' | 'loss' | 'draw'
  winner: Color | 'draw'
  reason: Room['reason']
  delta: number // profile player's Elo change
  moves: number
  createdAt: string
  finishedAt: string | null // early games may have no end timestamp
  tournament: { code: string; name: string } | null
}

export interface GamePosition extends GameSummary {
  board: Board
  line: Point[]
  lastCell: number | null
  clock: Clock
  moveLog: number[] | null // ordered cells, null on games predating move recording
}

export interface TournamentHistory extends TimeControl {
  rated?: boolean
  code: string
  name: string
  size: number
  format: TournamentFormat
  status: TournamentStatus
  createdAt: string
  finishedAt: string | null
  organizer: boolean
  out: boolean
  place: number | null
}

// GET /api/players/:id?games=0&tournaments=0 (independent zero-based pages)
export const historyPageSize = 10
export interface PlayerHistory {
  player: Player & { rank: number; createdAt: string }
  games: GameSummary[]
  gamesTotal: number
  tournaments: TournamentHistory[]
  tournamentsTotal: number
}

// GET /api/players/:id/games/:code/:round
export interface GameHistory {
  player: Player
  game: GamePosition
}
