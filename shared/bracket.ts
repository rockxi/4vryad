import type { TournamentMatch } from './api.ts'

// The preview and the real draw have the same layout. Spread byes evenly
// between branches so that every opening match has at least one entrant.
export function bracket(seats: string[]) {
  const matches: TournamentMatch[] = []
  const first = 2 ** (Math.ceil(Math.log2(seats.length)) - 1)
  for (let stage = 1, count = first; count >= 1; stage++, count /= 2) {
    for (let slot = 0; slot < count; slot++) {
      const start = Math.floor((slot * seats.length) / count)
      const end = Math.floor(((slot + 1) * seats.length) / count)
      matches.push({
        stage,
        slot,
        a: stage === 1 ? seats[start] : null,
        b: stage === 1 && end - start === 2 ? seats[start + 1] : null,
        status: 'pending',
        winner: null,
        room: null,
      })
    }
  }
  return matches
}

export function roundName(stages: number, stage: number) {
  return ['Финал', 'Полуфинал', '¼ финала', '⅛ финала'][stages - stage]
}
