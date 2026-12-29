import { notificationMenu } from './notifications.mjs'

const bot = 'vryad4_bot'
const help = [
  'Команды игры «4 в ряд 3D»',
  '/start — знакомство с игрой',
  '/play — открыть игру',
  '/rules — правила и режимы',
  '/privacy — как хранятся данные',
  '/developer — написать разработчику',
  '/help — список команд',
].join('\n')

const texts = {
  start:
    'Добро пожаловать в «4 в ряд 3D»!\n\nСоберите четыре фишки своего цвета на одной прямой. Можно ставить их рядом или друг на друга. Вращайте поле, чтобы увидеть диагонали в пространстве.\n\nСыграйте с ботом или пригласите друга в онлайн-комнату.',
  play: 'Выберите соперника, режим и цвет фишек. Для игры с другом создайте комнату и отправьте ему приглашение.',
  rules:
    'Как играть\n\nБелые начинают. Ходите по очереди. Выберите любую из 25 ячеек или поставьте фишку поверх своей или чужой. В стопке помещается до пяти фишек.\n\nСоберите четыре подряд на прямой линии вдоль поля, вверх по стопке или по диагонали, в том числе в пространстве. Если все 64 фишки выставлены без победы, это ничья.\n\nВ классике спешить не нужно. В блице у каждого свой запас времени на партию. В режиме с ограничением времени отсчёт начинается заново на каждом ходу.',
  developer:
    'Разработчик игры — @rockxi. Чтобы сообщить об ошибке или предложить улучшение, напишите ему в Telegram.',
  help,
}

// Shared by webhook replies and the polling worker.
export function reply(message, appURL, notifications) {
  const chat = message?.chat
  if (!Number.isSafeInteger(chat?.id) || !chat.id || typeof message.text !== 'string') return
  const personal = chat.type === 'private'
  if (!personal && !['group', 'supergroup'].includes(chat.type)) return
  if (message.from?.is_bot || message.sender_chat || message.via_bot || message.forward_origin) return
  if (!personal && (!Number.isSafeInteger(message.from?.id) || message.from.id <= 0)) return

  const command = /^\/([a-z0-9_]+)(?:@([a-z0-9_]+))?(?:\s+(\S+))?$/i.exec(message.text.trim())
  if (!command || (command[2] && command[2].toLowerCase() !== bot)) return
  const name = command[1].toLowerCase()
  const canNotify = notifications && personal && chat.id > 0 && message.from?.id === chat.id
  if (canNotify && (name === 'notifications' || (name === 'start' && command[3] === 'notifications'))) {
    return {
      method: 'sendMessage',
      chat_id: chat.id,
      ...notificationMenu(notifications, chat.id),
    }
  }
  let text
  if (name === 'privacy') {
    const policy = new URL('/privacy.html', appURL)
    text =
      'Игра сохраняет ваш Telegram ID, имя при первом входе, партии и статистику. В мини-приложении можно подтвердить вход на сайт. Проверяйте домен и число на экране. В разделе «Мой профиль» можно связать Telegram с аккаунтом игры по почте и выбрать, какой профиль оставить. Никому не передавайте пароль или код привязки. Для защиты от повторных ответов бот временно хранит номера обновлений и время их получения.\n\nПолитика конфиденциальности\n' +
      policy.href +
      '\n\nПо вопросам об удалении данных напишите @rockxi.'
  } else if (Object.hasOwn(texts, name)) text = texts[name]
  else if (personal) text = help
  else return

  if (canNotify) {
    if (name === 'start')
      text +=
        '\n\nУведомления о партиях, вызовах, друзьях и упоминаниях включены по умолчанию. Выберите, что получать, в /notifications.'
    if (text === help) text += '\n/notifications — настроить уведомления'
    if (name === 'privacy')
      text +=
        '\n\nДля уведомлений бот сохраняет ваши настройки по Telegram ID и на двое суток запоминает номера событий, чтобы не отправлять их повторно. Отключить уведомления можно в /notifications.'
  }

  const arg = command[3] ?? ''
  const room =
    (name === 'start' || name === 'play') && /^[a-z0-9]{6}$/i.test(arg) ? arg.toUpperCase() : ''
  const tournament =
    (name === 'start' || name === 'play') && /^cup_[a-z0-9]{6}$/i.test(arg)
      ? arg.slice(4).toUpperCase()
      : ''
  const url = new URL(appURL)
  if (room) {
    url.searchParams.set('room', room)
    text = 'Приглашение в комнату ' + room + '. Откройте игру и подтвердите вход в партию.'
  }
  if (tournament) {
    url.searchParams.set('tournament', tournament)
    text =
      'Приглашение в турнир ' +
      tournament +
      '. Присоединяйтесь до жеребьёвки или смотрите партии в сетке.'
  }
  const button = personal
    ? {
        text: tournament ? 'Открыть турнир' : room ? 'Войти в комнату' : 'Открыть игру',
        web_app: { url: url.href },
      }
    : {
        text: 'Перейти в бот',
        url: 'https://t.me/' + bot + '?start=' + (tournament ? 'cup_' + tournament : room || 'play'),
      }
  const result = {
    method: 'sendMessage',
    chat_id: chat.id,
    text,
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[button]] },
  }
  if (message.is_topic_message && Number.isSafeInteger(message.message_thread_id)) {
    result.message_thread_id = message.message_thread_id
  }
  return result
}
