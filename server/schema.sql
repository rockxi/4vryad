CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE,
  name text NOT NULL,
  password_hash text,
  admin boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'inactive')),
  rating integer NOT NULL DEFAULT 1200,
  wins integer NOT NULL DEFAULT 0,
  draws integer NOT NULL DEFAULT 0,
  losses integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Before profile editing was introduced the administrator's password was
-- always the last one supplied by the environment. Preserve this baseline.
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_bootstrap_hash text;
UPDATE users SET admin_bootstrap_hash=password_hash WHERE admin AND admin_bootstrap_hash IS NULL;

-- Credentials can coexist only after an explicit link. Never match on names.
ALTER TABLE users
  ALTER COLUMN email DROP NOT NULL,
  ALTER COLUMN password_hash DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS telegram_id bigint UNIQUE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_auth_methods') THEN
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_auth_method;
    ALTER TABLE users ADD CONSTRAINT users_auth_methods CHECK (
      (email IS NULL) = (password_hash IS NULL)
      AND (email IS NOT NULL OR telegram_id IS NOT NULL)
      AND (telegram_id IS NULL OR telegram_id > 0)
      AND (NOT admin OR email IS NOT NULL)
    );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS users_one_admin ON users (admin) WHERE admin;
CREATE INDEX IF NOT EXISTS users_rating ON users (rating DESC) WHERE status = 'active';

-- Existing wins all counted for Elo. Future casual games count in total
-- statistics but cannot improve a player's tie-break at the same rating.
ALTER TABLE users ADD COLUMN IF NOT EXISTS rated_wins integer;
UPDATE users SET rated_wins=wins WHERE rated_wins IS NULL;
ALTER TABLE users ALTER COLUMN rated_wins SET DEFAULT 0, ALTER COLUMN rated_wins SET NOT NULL;

-- A pair has exactly one relationship, including while a request is pending.
CREATE TABLE IF NOT EXISTS friendships (
  sender_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  accepted boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (sender_id <> recipient_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS friendships_pair ON friendships
  (least(sender_id,recipient_id), greatest(sender_id,recipient_id));
CREATE INDEX IF NOT EXISTS friendships_sender ON friendships(sender_id);
CREATE INDEX IF NOT EXISTS friendships_recipient ON friendships(recipient_id);

-- The public path is an opaque version, never an external URL or a Telegram ID.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar text CHECK (avatar ~ '^/api/avatars/[0-9a-f-]{36}[.]webp$'),
  ADD COLUMN IF NOT EXISTS avatar_source text NOT NULL DEFAULT 'auto'
    CHECK (avatar_source IN ('auto','none','custom','telegram')),
  ADD COLUMN IF NOT EXISTS avatar_revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS avatar_hash text,
  ADD COLUMN IF NOT EXISTS avatar_retry_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS users_avatar ON users (avatar) WHERE avatar IS NOT NULL;

-- Stage new objects before PUT. Retire replaced photos and those belonging to
-- deleted/merged accounts in the same transaction as the change to users.
CREATE TABLE IF NOT EXISTS avatar_cleanup (
  path text PRIMARY KEY,
  due timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION retire_avatar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.avatar IS NOT NULL AND (TG_OP = 'DELETE' OR OLD.avatar IS DISTINCT FROM NEW.avatar) THEN
    INSERT INTO avatar_cleanup(path) VALUES (OLD.avatar) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER users_retire_avatar AFTER UPDATE OF avatar OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION retire_avatar();

CREATE TABLE IF NOT EXISTS sessions (
  digest text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions (expires_at);

-- Before linking, only Telegram-only players had Mini App sessions.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='sessions'::regclass AND attname='via_telegram' AND NOT attisdropped) THEN
    ALTER TABLE sessions ADD COLUMN via_telegram boolean NOT NULL DEFAULT false;
    UPDATE sessions SET via_telegram=true FROM users WHERE users.id=sessions.user_id AND users.email IS NULL;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='sessions'::regclass AND attname='in_mini_app' AND NOT attisdropped) THEN
    ALTER TABLE sessions ADD COLUMN in_mini_app boolean NOT NULL DEFAULT false;
    UPDATE sessions SET in_mini_app=true WHERE via_telegram;
  END IF;
END $$;

-- Only the original browser has the secret. The public request id is
-- carried through Telegram's signed start_param to a separate Mini App.
CREATE TABLE IF NOT EXISTS telegram_logins (
  request_id text PRIMARY KEY,
  secret_digest text NOT NULL,
  origin text NOT NULL,
  number text NOT NULL,
  expires_at timestamptz NOT NULL,
  declined boolean NOT NULL DEFAULT false,
  approved_session text REFERENCES sessions ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS telegram_logins_session ON telegram_logins(approved_session);
CREATE INDEX IF NOT EXISTS telegram_logins_expiration ON telegram_logins(expires_at);

-- Keep only digests. Revoking either session also revokes its pending proofs.
CREATE TABLE IF NOT EXISTS account_link_codes (
  digest text PRIMARY KEY,
  user_id uuid UNIQUE NOT NULL REFERENCES users ON DELETE CASCADE,
  session_digest text NOT NULL REFERENCES sessions ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS link_codes_session ON account_link_codes(session_digest);
CREATE TABLE IF NOT EXISTS account_links (
  digest text PRIMARY KEY,
  session_digest text UNIQUE NOT NULL REFERENCES sessions ON DELETE CASCADE,
  telegram_session text NOT NULL REFERENCES sessions ON DELETE CASCADE,
  email_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  tg_user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  snapshot text NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (email_id <> tg_user_id)
);
CREATE INDEX IF NOT EXISTS links_telegram_session ON account_links(telegram_session);
CREATE INDEX IF NOT EXISTS links_email_user ON account_links(email_id);
CREATE INDEX IF NOT EXISTS links_telegram_user ON account_links(tg_user_id);

CREATE TABLE IF NOT EXISTS rooms (
  code text PRIMARY KEY,
  host_id uuid REFERENCES users ON DELETE SET NULL,
  guest_id uuid REFERENCES users ON DELETE SET NULL,
  host_color text NOT NULL CHECK (host_color IN ('white', 'black')),
  is_private boolean NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'playing', 'finished', 'cancelled')),
  board jsonb NOT NULL,
  moves integer NOT NULL DEFAULT 0,
  last_cell integer,
  winner text CHECK (winner IN ('white', 'black', 'draw')),
  line jsonb NOT NULL DEFAULT '[]',
  reason text,
  host_delta integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (host_id IS DISTINCT FROM guest_id OR host_id IS NULL),
  CHECK (status NOT IN ('waiting', 'playing') OR host_id IS NOT NULL),
  CHECK (status <> 'playing' OR guest_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS rooms_host ON rooms (host_id);
CREATE INDEX IF NOT EXISTS rooms_guest ON rooms (guest_id);
CREATE INDEX IF NOT EXISTS rooms_open ON rooms (created_at DESC) WHERE status = 'waiting' AND NOT is_private;
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS rated boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS invited_id uuid REFERENCES users ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS invite_expires_at timestamptz;
CREATE INDEX IF NOT EXISTS rooms_invited ON rooms(invited_id) WHERE invited_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS rooms_invite_deadline ON rooms(invite_expires_at)
  WHERE status='waiting' AND invite_expires_at IS NOT NULL;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS finished_at timestamptz;
CREATE INDEX IF NOT EXISTS rooms_live ON rooms(created_at DESC, code) WHERE status='playing' AND NOT is_private;

-- Older installations have only untimed rooms. Add clocks without restarting
-- those matches and replace the original, automatically named reason check.
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'classic' CHECK (mode IN ('classic', 'blitz', 'timed')),
  ADD COLUMN IF NOT EXISTS seconds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clock jsonb NOT NULL DEFAULT '{"white":0,"black":0,"startedAt":null}';
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='rooms'::regclass AND conname='rooms_valid_reason') THEN
    ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_reason_check;
    ALTER TABLE rooms ADD CONSTRAINT rooms_valid_reason
      CHECK (reason IN ('line', 'draw', 'resign', 'cancel', 'moderation', 'timeout'));
  END IF;
END $$;

-- Only clocks currently running need to be considered by the timeout worker.
CREATE INDEX IF NOT EXISTS rooms_deadline ON rooms
  (((clock->>'startedAt')::bigint + (clock->>(CASE WHEN moves%2=0 THEN 'white' ELSE 'black' END))::bigint))
  WHERE status='playing' AND mode <> 'classic';

ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS round integer NOT NULL DEFAULT 1 CHECK (round > 0),
  ADD COLUMN IF NOT EXISTS rematch_open boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rematch_id uuid,
  ADD COLUMN IF NOT EXISTS rematch_by uuid REFERENCES users ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rematch_expires_at timestamptz;
CREATE INDEX IF NOT EXISTS rooms_rematch_by ON rooms(rematch_by) WHERE rematch_by IS NOT NULL;

-- Keep the latest round in rooms. Archive its position and result only when
-- both players agree to start again. Room settings and player identities stay
-- on the parent row so deletion and profile transfers apply to all rounds.
CREATE TABLE IF NOT EXISTS room_rounds (
  code text NOT NULL REFERENCES rooms ON DELETE CASCADE,
  round integer NOT NULL,
  host_color text NOT NULL,
  board jsonb NOT NULL,
  moves integer NOT NULL,
  last_cell integer,
  clock jsonb NOT NULL,
  winner text NOT NULL,
  line jsonb NOT NULL,
  reason text NOT NULL,
  host_delta integer NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,
  PRIMARY KEY (code, round)
);

-- Existing boards do not reveal the order of moves. Leave these logs NULL.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS move_log integer[];
ALTER TABLE rooms ALTER COLUMN move_log SET DEFAULT '{}';
ALTER TABLE room_rounds ADD COLUMN IF NOT EXISTS move_log integer[];

CREATE TABLE IF NOT EXISTS unseen_timeout (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  code text NOT NULL REFERENCES rooms ON DELETE CASCADE
);
ALTER TABLE unseen_timeout ADD COLUMN IF NOT EXISTS round integer NOT NULL DEFAULT 1;

-- A NULL room belongs only to the public feed. User deletion must never
-- move room messages to that feed, so both foreign keys cascade.
CREATE TABLE IF NOT EXISTS chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code text REFERENCES rooms ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS chat_recent ON chat_messages(room_code, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS chat_expiration ON chat_messages(created_at);
CREATE INDEX IF NOT EXISTS chat_author ON chat_messages(author_id);
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS sticker text;
-- Replace the preview collection once. Retired stickers keep their original
-- text and their place in the conversation, without pointing to a new image.
DO $$
DECLARE
  previous text;
  allowed CONSTANT text[] := ARRAY[
    'hello','calm','laugh','sixes','whistle','smile','wink','cheer','bravo','flowers',
    'tease','cool','kiss','sly','worried','point','hmm','facepalm','dislike','meme'
  ];
BEGIN
  -- A column CHECK that also references room_code can be named like a
  -- table CHECK. Only remove a legacy check that uses the sticker column.
  FOR previous IN
    SELECT c.conname FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid='chat_messages'::regclass AND c.contype='c' AND a.attname='sticker'
      AND c.conname IN ('chat_messages_check','chat_messages_sticker_check')
  LOOP
    EXECUTE format('ALTER TABLE chat_messages DROP CONSTRAINT %I', previous);
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='chat_messages'::regclass
                 AND conname='chat_messages_sticker_pack') THEN
    UPDATE chat_messages SET sticker=NULL
      WHERE sticker IS NOT NULL AND (room_code IS NULL OR sticker <> ALL(allowed));
    EXECUTE format('ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_sticker_pack
      CHECK (sticker IS NULL OR (room_code IS NOT NULL AND sticker=ANY(%L::text[])))', allowed);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS chat_sticker_author ON chat_messages(author_id, created_at DESC)
  WHERE sticker IS NOT NULL;

-- Keep the selected name so @mentions still match their original text
-- after renames. Remove the link if the target account is deleted.
CREATE TABLE IF NOT EXISTS chat_mentions (
  message_id uuid NOT NULL REFERENCES chat_messages ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 5),
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_mentioned_user ON chat_mentions(user_id);

-- Support Russian text even in clusters initialized with LC_CTYPE=C.
CREATE OR REPLACE FUNCTION chat_name_key(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(translate($1, 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ', 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'))
$$;
CREATE INDEX IF NOT EXISTS users_chat_name ON users(chat_name_key(name)) WHERE status='active';

-- The main draw and placement games form a bounded graph. Only entry ids and
-- room codes are stored in it, never profile data. All advancement and room
-- creation for one tournament happens under its row lock in one transaction.
CREATE TABLE IF NOT EXISTS tournaments (
  code text PRIMARY KEY,
  owner_id uuid REFERENCES users ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 48),
  size smallint NOT NULL CHECK (size BETWEEN 3 AND 16),
  mode text NOT NULL CHECK (mode IN ('blitz', 'timed')),
  seconds integer NOT NULL CHECK (seconds > 0),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','playing','finished','cancelled')),
  matches jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS tournaments_owner ON tournaments(owner_id);
CREATE INDEX IF NOT EXISTS tournaments_status ON tournaments(status, created_at DESC);
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS rated boolean NOT NULL DEFAULT true;
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS format text NOT NULL DEFAULT 'classic'
  CHECK (format IN ('classic', 'places'));

-- An entry survives account deletion so even old brackets can be displayed.
CREATE TABLE IF NOT EXISTS tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_code text NOT NULL REFERENCES tournaments ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE SET NULL,
  eliminated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tournament_code, user_id)
);
CREATE INDEX IF NOT EXISTS tournament_entries_user ON tournament_entries(user_id);
ALTER TABLE tournament_entries ADD COLUMN IF NOT EXISTS place smallint CHECK (place BETWEEN 1 AND 16);
CREATE UNIQUE INDEX IF NOT EXISTS tournament_rank ON tournament_entries(tournament_code, place)
  WHERE place IS NOT NULL;
-- The final was always the last game in the original elimination bracket.
-- Backfill only the two places it actually decided, leaving shared exits unranked.
UPDATE tournament_entries e SET place=CASE WHEN t.matches->-1->>'winner'=e.id::text THEN 1 ELSE 2 END
  FROM tournaments t
  WHERE t.code=e.tournament_code AND t.format='classic' AND t.status='finished' AND e.place IS NULL
    AND (t.matches->-1->>'winner'=e.id::text OR
      (t.matches->-1->>'status'='finished' AND e.id::text IN (t.matches->-1->>'a',t.matches->-1->>'b')));
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS tournament_code text REFERENCES tournaments;
CREATE INDEX IF NOT EXISTS rooms_tournament ON rooms(tournament_code) WHERE tournament_code IS NOT NULL;

-- Transactional delivery queue for the polling bot. Never redirect queued
-- notifications to a newly linked account. Finished deliveries leave no payload.
CREATE TABLE IF NOT EXISTS telegram_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  telegram_id bigint NOT NULL,
  actor_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('mention','friend','challenge','result')),
  payload jsonb NOT NULL,
  room_code text REFERENCES rooms ON DELETE CASCADE,
  offer_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '24 hours'),
  next_try timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS telegram_notifications_ready ON telegram_notifications(next_try);
CREATE INDEX IF NOT EXISTS telegram_notifications_target ON telegram_notifications(user_id);
CREATE INDEX IF NOT EXISTS telegram_notifications_actor ON telegram_notifications(actor_id);
