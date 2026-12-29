import { stickers, type Sticker } from '../shared/chat'

export function GameSticker({ look }: { look: Sticker }) {
  return (
    <img
      className="game-sticker"
      src={'/stickers/' + look + '.png'}
      width={512}
      height={512}
      alt={stickers[look]}
      draggable={false}
    />
  )
}
