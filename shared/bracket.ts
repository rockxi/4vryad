import type { TournamentFormat, TournamentMatch, TournamentSource } from './api.ts'

const winner = (index: number): TournamentSource => ({ index, outcome: 'winner' })
const loser = (index: number): TournamentSource => ({ index, outcome: 'loser' })

// Distribute byes over both halves instead of seeding an empty pairing.
function pairs<T>(seats: T[]) {
  const count = 2 ** (Math.ceil(Math.log2(seats.length)) - 1)
  return Array.from({ length: count }, (_, slot) => {
    const start = Math.floor((slot * seats.length) / count)
    const end = Math.floor(((slot + 1) * seats.length) / count)
    return [seats[start], end - start === 2 ? seats[start + 1] : null] as const
  })
}

// Store the draw as a forward-only graph. Each outcome has exactly one
// destination: either a later seat or a final rank, never both.
export function bracket(seats: string[], format: TournamentFormat = 'classic') {
  const matches: TournamentMatch[] = []
  if (seats.length < 2) return matches
  function add(match: Pick<TournamentMatch, 'stage' | 'slot'> & Partial<TournamentMatch>) {
    const index = matches.length
    matches.push({
      status: 'pending',
      kind: 'main',
      winner: null,
      room: null,
      a: null,
      b: null,
      ...match,
    })
    return index
  }
  function rank(source: TournamentSource, place: number) {
    const match = matches[source.index]
    if (source.outcome === 'winner') match.winPlace = place
    else match.lossPlace = place
  }

  // Within a placement group winners play for the upper positions and
  // losers for the lower ones. An unpaired last place needs no extra game.
  function playoff(sources: TournamentSource[], low: number, stage = 1, group = low) {
    if (sources.length === 1) return rank(sources[0], low)
    const upper: TournamentSource[] = [],
      lower: TournamentSource[] = []
    pairs(sources).forEach(([a, b], slot) => {
      const idx = add({
        kind: 'placement',
        group,
        stage,
        slot,
        places: [low, low + sources.length - 1],
        sources: [a, b],
      })
      upper.push(winner(idx))
      if (b) lower.push(loser(idx))
    })
    playoff(upper, low, stage + 1, group)
    playoff(lower, low + upper.length, stage + 1, group)
  }

  const rounds = [pairs(seats).map(([a, b], slot) => add({ stage: 1, slot, a, b }))]
  while (rounds.at(-1)!.length > 1) {
    const previous = rounds.at(-1)!
    const stage = rounds.length + 1
    rounds.push(
      Array.from({ length: previous.length / 2 }, (_, slot) =>
        add({
          stage,
          slot,
          sources: [winner(previous[2 * slot]), winner(previous[2 * slot + 1])],
        }),
      ),
    )
  }
  const final = rounds.pop()![0]
  rank(winner(final), 1)
  if (format === 'classic' || seats.length < 3) {
    rank(loser(final), 2)
    return matches
  }
  function losers(round: number[]) {
    return round.filter((index) => matches[index].stage !== 1 || matches[index].b !== null).map(loser)
  }
  const semis = losers(rounds.pop()!)
  for (const round of rounds.reverse()) playoff(losers(round), round.length + 1)
  // With three players only one semifinal has a loser. That player goes
  // straight to the silver final against the loser of the gold final.
  const challenger =
    semis.length === 1
      ? semis[0]
      : winner(
          add({
            kind: 'podium',
            stage: 1,
            slot: 0,
            places: [2, 4],
            sources: [semis[0], semis[1]],
            lossPlace: 4,
          }),
        )
  add({
    kind: 'silver',
    stage: 2,
    slot: 0,
    places: [2, 3],
    sources: [loser(final), challenger],
    winPlace: 2,
    lossPlace: 3,
  })
  return matches
}

export function roundName(stages: number, stage: number) {
  return ['Финал', 'Полуфинал', '¼ финала', '⅛ финала'][stages - stage]
}

export function matchName(stages: number, match: TournamentMatch) {
  if (match.kind === 'silver') return 'За серебро'
  if (match.kind === 'podium') return 'За пьедестал'
  if (match.kind === 'placement' && match.places) {
    const [low, high] = match.places
    return high - low === 1 ? 'За ' + low + '-е место' : 'За ' + low + '–' + high + '-е места'
  }
  return roundName(stages, match.stage)
}
