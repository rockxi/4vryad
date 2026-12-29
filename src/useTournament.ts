import { useEffect, useState } from 'react'
import type { Api, Tournament } from '../shared/api'
import { ApiError, request } from './api'

const param = new URL(location.href).searchParams.get('tournament')
export const initialTournament =
  param === 'all' ? '' : param && /^[a-z0-9]{6}$/i.test(param) ? param.toUpperCase() : null

export function participant(tournament: Tournament, userId?: string) {
  return tournament.entries.find((entry) => entry.userId === userId)
}

export function entrant(tournament: Tournament, userId?: string) {
  const entry = participant(tournament, userId)
  return entry && !entry.out && ['waiting', 'playing'].includes(tournament.status) ? entry : undefined
}

export function currentMatch(t: Tournament, userId?: string) {
  const entry = entrant(t, userId)
  return entry && t.matches.find((m) => m.status === 'playing' && (m.a === entry.id || m.b === entry.id))
}

// The bracket remains live while a winner is watching someone else's game.
// A cancelled read must never replace a newer join, withdrawal or pairing.
export function useTournament(code?: string | null) {
  const [snapshot, setSnapshot] = useState<Tournament>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    setError('')
    if (!code) {
      setSnapshot(undefined)
      return
    }
    let timer: number
    const controller = new AbortController()
    const { signal } = controller
    async function sync() {
      try {
        const { tournament } = await request<Api['GET /api/tournaments/:code']>(
          '/api/tournaments/' + code,
          undefined,
          'GET',
          signal,
        )
        if (signal.aborted) return
        setSnapshot(tournament)
        setError('')
        if (tournament.status === 'finished' || tournament.status === 'cancelled') return
      } catch (err) {
        if (signal.aborted) return
        setError(err instanceof Error ? err.message : 'Не удалось обновить сетку')
        if (err instanceof ApiError && err.status === 404) {
          setSnapshot(undefined)
          return
        }
      }
      timer = window.setTimeout(sync, document.hidden ? 4000 : 1400)
    }
    void sync()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [code, revision])
  function update(next?: Tournament) {
    setSnapshot(next)
    refresh((n) => n + 1)
  }
  return { data: snapshot?.code === code ? snapshot : undefined, error, update }
}
