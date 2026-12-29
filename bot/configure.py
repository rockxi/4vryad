"""Setup or inspect @vryad4_bot. Run on the deployment host, outside the bot container."""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

import requests

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument('--profile', action='store_true')
parser.add_argument('--photo', action='store_true')
parser.add_argument('--commands', action='store_true', help='Register the command menu without changing the bot profile')
transport = parser.add_mutually_exclusive_group()
transport.add_argument('--webhook', action='store_true')
transport.add_argument('--polling', action='store_true')
options = parser.parse_args()

# Only read the four simple unescaped settings used by this script.
env = {}
for line in (root.parent / '.env').read_text().splitlines():
    key, _, value = line.partition('=')
    if key in ('TG_BOT_TOKEN', 'TG_WEBHOOK_SECRET', 'MINI_APP_URL', 'TG_API_PROXY'):
        env[key] = value.strip().strip('"\'')
token = env.get('TG_BOT_TOKEN', '')
if not re.fullmatch(r'[0-9]+:[a-zA-Z0-9_-]+', token):
    raise SystemExit('Check TG_BOT_TOKEN')
url = env.get('MINI_APP_URL', '')
parsed = urlsplit(url)
if parsed.scheme != 'https' or parsed.netloc not in ['4vryad.stroganovf.com', '4vryad.rockxi.ru']:
    raise SystemExit('Check MINI_APP_URL')
webhook = 'https://' + parsed.netloc + '/api/telegram/webhook'
session = requests.Session()
session.trust_env = False
if env.get('TG_API_PROXY'):
    session.proxies['https'] = env['TG_API_PROXY']


def call(method, **kwargs):
    # Do not print request URLs, exceptions, API bodies or proxy credentials.
    try:
        resp = session.post('https://api.telegram.org/bot' + token + '/' + method,
                            timeout=(10, 35), allow_redirects=False, **kwargs)
        data = resp.json()
    except (requests.RequestException, ValueError):
        raise SystemExit(method + ' failed at the network layer') from None
    if not resp.ok or not data.get('ok'):
        raise SystemExit(method + ' failed with HTTP ' + str(resp.status_code))
    return data['result']


me = call('getMe')
if me['username'] != 'vryad4_bot':
    raise SystemExit('Unexpected bot. No Telegram settings changed.')
commands = [
    ('start', 'Знакомство с игрой'),
    ('play', 'Открыть игру'),
    ('rules', 'Правила и режимы'),
    ('help', 'Команды и помощь'),
    ('privacy', 'Конфиденциальность и данные'),
    ('developer', 'Связаться с разработчиком'),
]
menu = {'type': 'web_app', 'text': 'Играть', 'web_app': {'url': url}}
if options.profile:
    call('setMyName', json={'name': '4 в ряд 3D'})
    call('setMyShortDescription', json={
        'short_description': 'Соберите четыре в ряд в трёх измерениях. Играйте с другом или ботом. Разработчик @rockxi'
    })
    call('setMyDescription', json={'description': (
        'Сможете увидеть победную диагональ в пространстве?\n\n'
        'Ставьте фишки на поле 5×5 и друг на друга. Соберите четыре в ряд раньше соперника. '
        'Вращайте доску, выбирайте тему и играйте с ботом или другом. '
        'Есть классика, блиц и таймер на ход.\n\n'
        'Нажмите «Играть». Telegram откроет ваш игровой профиль без пароля.\n\n'
        'Разработчик @rockxi'
    )})
    call('setChatMenuButton', json={'menu_button': menu})
if options.photo:
    call('setMyProfilePhoto',
         data={'photo': json.dumps({'type': 'static', 'photo': 'attach://avatar'})},
         files={'avatar': ('avatar.jpg', (root / 'avatar.jpg').read_bytes(), 'image/jpeg')})
if options.polling:
    if not session.proxies:
        raise SystemExit('Set TG_API_PROXY for polling')
    call('deleteWebhook', json={'drop_pending_updates': False})
if options.webhook:
    secret = env.get('TG_WEBHOOK_SECRET', '')
    if not re.fullmatch(r'[a-zA-Z0-9_-]{32,256}', secret):
        raise SystemExit('Check TG_WEBHOOK_SECRET')
    call('setWebhook', json={
        'url': webhook, 'secret_token': secret, 'allowed_updates': ['message'],
        'max_connections': 16, 'drop_pending_updates': False,
    })
info = call('getWebhookInfo')
if options.profile or options.commands:
    if not info['url']:
        commands.insert(3, ('notifications', 'Настроить уведомления в личном чате'))
    call('setMyCommands', json={'commands': [
        {'command': key, 'description': desc} for key, desc in commands
    ]})
print(json.dumps({
    'bot': me['username'],
    'name': call('getMyName')['name'],
    'main_mini_app': me.get('has_main_web_app', False),
    'configured_menu': call('getChatMenuButton') == menu,
    'developer_in_description': '@rockxi' in call('getMyDescription')['description'],
    'developer_in_bio': '@rockxi' in call('getMyShortDescription')['short_description'],
    'commands': [cmd['command'] for cmd in call('getMyCommands')],
    'photos': call('getUserProfilePhotos', json={'user_id': me['id'], 'limit': 1})['total_count'],
    'webhook': info['url'] == webhook, 'polling_available': not info['url'], 'pending': info['pending_update_count'],
    'last_error_date': info.get('last_error_date'), 'proxy': bool(session.proxies)
}, ensure_ascii=False))
