import type { LobbyRoom, Player } from './api.ts'
import type { Color } from './game.ts'
import type { TimeControl } from './clock.ts'

export interface Friends {
  friends: (Player & { online: boolean })[]
  incoming: Player[]
  outgoing: Player[]
  challenges: LobbyRoom[] // incoming, unexpired only
}

export type FriendAction = 'request' | 'accept' | 'decline' | 'cancel' | 'remove'
export type ChallengeSettings = TimeControl & { hostColor: Color; rated: boolean; isPrivate: boolean }
