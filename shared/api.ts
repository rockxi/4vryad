import type { Clock, TimeControl } from './clock.ts'
import type { Board, Color, Point } from './game.ts'
import type { Friends } from './friends.ts'

export interface Player {
  avatar?: string | null
  id: string
  name: string
  rating: number
  wins: number
  draws: number
  losses: number
}

export interface User extends Player {
  avatarSource?: 'auto' | 'custom' | 'telegram' | 'none'
  email: string | null
  telegram: boolean
  admin: boolean
}

export type LinkPreview = {
  token: string
  expiresAt: string
  email: Player
  telegram: Player
}

export type ProfileUpdate = {
  name?: string
  currentPassword?: string
  newPassword?: string
}

export type Status = 'active' | 'blocked' | 'inactive'
export interface ManagedUser extends User {
  status: Status
  createdAt: string
}

export interface LobbyRoom extends TimeControl {
  rated?: boolean
  invited?: Player | null
  expiresAt?: string | null // direct challenge deadline (ISO)
  code: string // 6 capitals/digits
  host: Player
  hostColor: Color
  isPrivate: boolean
  createdAt: string
}

export interface LiveRoom extends LobbyRoom {
  guest: Player
  moves: number
}

export type TournamentStatus = 'waiting' | 'playing' | 'finished' | 'cancelled'
export type TournamentFormat = 'classic' | 'places'
export interface TournamentSummary extends TimeControl {
  rated?: boolean
  format: TournamentFormat
  code: string
  name: string
  size: number
  count: number
  status: TournamentStatus
  createdAt: string
  ownerId: string | null
  champion: string | null // display name
}
export interface TournamentSource {
  index: number // zero-based index into matches
  outcome: 'winner' | 'loser'
}
export interface TournamentMatch {
  kind?: 'main' | 'placement' | 'podium' | 'silver' // absent for legacy main brackets
  places?: [number, number] // inclusive range of the current playoff
  group?: number // first place of the original placement group (5 or 9)
  sources?: [TournamentSource | null, TournamentSource | null]
  winPlace?: number
  lossPlace?: number
  stage: number // 1 = opening round
  slot: number // zero-based within stage
  a: string | null // entry IDs, ordered from top to bottom
  b: string | null
  winner: string | null // entry ID
  room: string | null // current or last game code
  status: 'pending' | 'playing' | 'finished' | 'bye'
}
export interface Tournament extends TournamentSummary {
  entries: {
    avatar?: string | null
    id: string // stable entry id, even after moderation
    userId: string | null
    name: string
    rating: number
    out: boolean
    place: number | null
  }[]
  matches: TournamentMatch[]
}

export type RematchAction = 'offer' | 'accept' | 'decline' | 'cancel'

export interface Room extends LobbyRoom {
  tournament?: string | null // tournament code
  round: number // starts at 1, send back with every move, leave and rematch action
  canRematch?: boolean // participants only
  rematch?: { id: string; by: string; expiresAt: number } | null // user id, Unix ms
  clock: Clock
  serverNow: number
  guest: Player | null
  status: 'waiting' | 'playing' | 'finished' | 'cancelled'
  board: Board
  turn: Color
  moves: number // send back verbatim when moving
  lastCell: number | null
  winner: Color | 'draw' | null
  line: Point[]
  reason: 'line' | 'draw' | 'resign' | 'timeout' | 'cancel' | 'moderation' | null
  hostDelta: number // guest rating change is its inverse
}

export type ApiError = { error: string } // Russian, all non-2xx

// Same-origin requests. Send JSON objects, including {} for empty POST requests.
// Name 2–24 characters, password 8–128 characters. Email max 254 characters.
export interface Api {
  'GET /api/health': { ok: true }
  'POST /api/presence': { count: number } // { tab, active }
  'GET /api/me': { user: User | null; room: Room | null; tournament?: string | null }
  'GET /api/tournaments': { tournaments: TournamentSummary[] }
  'GET /api/tournaments/:code': { tournament: Tournament }
  'POST /api/tournaments': { tournament: Tournament } // {name, size, mode, seconds, format?: TournamentFormat, rated?: boolean}
  'POST /api/tournaments/:code/join': { tournament: Tournament }
  'POST /api/tournaments/:code/leave': { tournament: Tournament }
  'POST /api/tournaments/:code/cancel': { tournament: Tournament }
  'POST /api/register': { user: User } // { name, email, password }
  'POST /api/login': { user: User } // { email, password }
  'POST /api/auth/telegram': { user: User } // { initData: string }
  'POST /api/auth/telegram/start': {
    requestId: string
    secret: string
    number: string
    expiresAt: string
  }
  'POST /api/auth/telegram/check': { user: User | null } // { requestId, secret }
  'POST /api/auth/telegram/cancel': { ok: true } // { requestId, secret }
  'POST /api/auth/telegram/info': { domain: string; number: string; expiresAt: string } // { initData }
  'POST /api/auth/telegram/approve': { ok: true } // { initData, allow: boolean }
  'POST /api/link/code': { code: string; expiresAt: string } // { initData }
  'POST /api/link/preview': LinkPreview // { password, code, expectedId } or { initData, email, password }
  'POST /api/link/confirm': { user: User } // { token, keep: 'email' | 'telegram' }
  'PATCH /api/profile': { user: User } // ProfileUpdate
  'POST /api/logout': { ok: true }
  'GET /api/leaderboard': { players: Player[] } // public, top 100
  'GET /api/friends': Friends
  'POST /api/friends/:id': { ok: true } // {action: FriendAction}
  'POST /api/challenges/:id': { room: Room } // ChallengeSettings
  'POST /api/challenges/:code/decline': { ok: true }
  'GET /api/rooms': { rooms: LobbyRoom[] } // public, open rooms
  'GET /api/watch': { rooms: LiveRoom[]; more: boolean } // ?page=0, 20 per page
  'GET /api/rooms/:code/watch': { room: Room } // public matches, read only
  'POST /api/rooms': { room: Room } // { hostColor: Color, isPrivate: boolean, mode?: Mode, seconds?: number, rated?: boolean }
  'GET /api/rooms/:code/preview': { room: LobbyRoom }
  'POST /api/rooms/:code/join': { room: Room }
  'GET /api/rooms/:code': { room: Room } // participants only
  'POST /api/rooms/:code/move': { room: Room } // { cell: number, moves: number, round: number }
  'POST /api/rooms/:code/leave': { room: Room } // { status?: 'waiting' | 'playing', round: number }
  'POST /api/rooms/:code/rematch': { room: Room } // { action: RematchAction, round: number, offerId: string (except for 'offer') }
  'GET /api/admin/users': { users: ManagedUser[]; total: number } // ?q=&offset=0&limit=50 (max 100)
  'PATCH /api/admin/users/:id': { user: ManagedUser } // { status: Status }
  'DELETE /api/admin/users/:id': { ok: true }
}
