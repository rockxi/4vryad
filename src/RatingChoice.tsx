import { CheckCircleIcon, CircleIcon } from '@phosphor-icons/react'
import './rated.css'

export function ratingText(rated?: boolean) {
  return rated === false ? 'Без рейтинга' : 'На рейтинг'
}

export function RatingChoice({
  rated,
  setRated,
}: {
  rated: boolean
  setRated: (value: boolean) => void
}) {
  return (
    <div className="rating-choice" role="group" aria-label="Участие в рейтинге">
      {[true, false].map((value) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={rated === value}
          onClick={() => setRated(value)}
          title={value ? 'Результат повлияет на Elo' : 'Партия войдёт в статистику без изменения Elo'}
        >
          {rated === value ? <CheckCircleIcon weight="fill" /> : <CircleIcon weight="bold" />}
          {ratingText(value)}
        </button>
      ))}
    </div>
  )
}
