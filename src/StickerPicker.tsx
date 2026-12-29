import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { XIcon } from '@phosphor-icons/react'
import { stickers, type ChatMessage, type Sticker } from '../shared/chat'
import { GameSticker } from './Sticker'
import './stickers.css'

type Channel = {
  sending: boolean
  warning: string
  setWarning: (warning: string) => void
  send: (sticker: Sticker) => Promise<boolean>
}

export function StickerPicker({ channel, chat }: { channel: Channel; chat?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        channel.setWarning('')
        setOpen(next)
      }}
    >
      <Dialog.Trigger asChild>
        <button
          className={chat ? 'chat-at' : undefined}
          type="button"
          aria-label="Стикеры"
          title="Стикеры"
        >
          <GameSticker look="hello" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="veil sticker-veil" />
        <Dialog.Content className="dialog sticker-picker">
          <div className="row dialog-header">
            <Dialog.Title>Стикеры</Dialog.Title>
            <Dialog.Close type="button" className="close" aria-label="Закрыть стикеры">
              <XIcon weight="bold" />
            </Dialog.Close>
          </div>
          <Dialog.Description>Только для вас и соперника</Dialog.Description>
          <div className="sticker-grid">
            {(Object.keys(stickers) as Sticker[]).map((look) => (
              <button
                key={look}
                type="button"
                title={stickers[look]}
                aria-label={'Отправить стикер ' + stickers[look]}
                disabled={channel.sending}
                onClick={async () => {
                  if (await channel.send(look)) setOpen(false)
                }}
              >
                <GameSticker look={look} />
              </button>
            ))}
          </div>
          {channel.warning && (
            <div className="error" role="alert">
              {channel.warning}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

type FlashProps = {
  messages?: ChatMessage[]
  userId: string
  open: boolean
  serverOffsetMs: number
}

export function StickerFlash(props: FlashProps) {
  return (
    <>
      <PlayerReaction {...props} own={false} />
      <PlayerReaction {...props} own />
    </>
  )
}

// Each side has its own slot so quick replies never mask the opponent's reaction.
function PlayerReaction({ messages, userId, open, serverOffsetMs, own }: FlashProps & { own: boolean }) {
  const started = useRef(Date.now() + serverOffsetMs)
  const [flash, setFlash] = useState<ChatMessage>()
  const latest = messages?.findLast((m) => m.sticker && (m.author.id === userId) === own)
  const seen = useRef<string>(undefined)
  useEffect(() => {
    if (open) setFlash(undefined)
    if (!latest || latest.id === seen.current) return
    seen.current = latest.id
    // Don't replay the transcript when rejoining a match or returning from the background.
    const time = Date.parse(latest.createdAt)
    if (open || time < started.current || time < Date.now() + serverOffsetMs - 6000) return
    setFlash(latest)
  }, [latest, open, serverOffsetMs])
  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(() => setFlash(undefined), 3500)
    return () => clearTimeout(timer)
  }, [flash])

  if (!flash?.sticker || !Object.hasOwn(stickers, flash.sticker)) return null
  return (
    <div key={flash.id} className="sticker-flash" data-own={own} role="status">
      <GameSticker look={flash.sticker} />
      <bdi>{own ? 'Вы' : flash.author.name}</bdi>
    </div>
  )
}
