export const stickers = {
  hello: 'Привет!',
  calm: 'Без слов',
  laugh: 'Ха-ха!',
  sixes: 'Две шестёрки',
  whistle: 'Свист',
  smile: 'Улыбка',
  wink: 'Подмигивание',
  cheer: 'Ура!',
  bravo: 'Браво!',
  flowers: 'Цветы',
  tease: 'Дразнюсь',
  cool: 'Круто!',
  kiss: 'Поцелуй',
  sly: 'Хитрый план',
  worried: 'Волнуюсь',
  point: 'Попался!',
  hmm: 'Думаю…',
  facepalm: 'Рука-лицо',
  dislike: 'Не одобряю',
  meme: 'Мем со слезами',
} as const
export type Sticker = keyof typeof stickers

export type ChatPlayer = { id: string; name: string; rating: number; avatar?: string | null }
export type Mention = { id: string; name: string }
export type ChatMessage = {
  id: string
  author: ChatPlayer
  text: string
  sticker?: Sticker
  mentions: Mention[]
  createdAt: string
}

// Names are 2–24 UTF-16 units and can contain spaces and punctuation.
// At each @ try the longest names first. Ignore addresses inside words.
export function mentionCandidates(text: string) {
  const result: { start: number; end: number; name: string }[] = []
  for (const match of text.matchAll(/(^|[^\p{L}\p{N}\p{M}_@])@/gu)) {
    const start = match.index + match[1].length
    for (let end = Math.min(start + 25, text.length); end >= start + 3; end--) {
      if (/^[\p{L}\p{N}\p{M}_]/u.test(text.slice(end))) continue
      const name = text.slice(start + 1, end)
      if (name === name.trim() && !/\p{C}/u.test(name)) result.push({ start, end, name })
    }
  }
  return result
}

// The server and the highlighter use the same offsets for String.slice().
// When two selected players share a name, their order follows the text.
export function findMentions(text: string, mentions: Mention[]) {
  const names = new Map<string, Mention[]>()
  for (const mention of mentions) {
    const key = mention.name.toLowerCase()
    const group = names.get(key) ?? []
    group.push(mention)
    names.set(key, group)
  }
  const result: { start: number; end: number; mention: Mention }[] = []
  let next = 0
  for (const { start, end, name } of mentionCandidates(text)) {
    if (start < next) continue
    const group = names.get(name.toLowerCase())
    if (!group) continue
    const mention = group[0]
    result.push({ start, end, mention })
    if (group.length > 1) group.shift()
    next = end
  }
  return result
}
