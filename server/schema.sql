CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  admin boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'inactive')),
  rating integer NOT NULL DEFAULT 1200,
  wins integer NOT NULL DEFAULT 0,
  draws integer NOT NULL DEFAULT 0,
  losses integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_one_admin ON users (admin) WHERE admin;
CREATE INDEX IF NOT EXISTS users_rating ON users (rating DESC) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS sessions (
  digest text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions (expires_at);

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
  reason text CHECK (reason IN ('line', 'draw', 'resign', 'cancel', 'moderation')),
  host_delta integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (host_id IS DISTINCT FROM guest_id OR host_id IS NULL),
  CHECK (status NOT IN ('waiting', 'playing') OR host_id IS NOT NULL),
  CHECK (status <> 'playing' OR guest_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS rooms_host ON rooms (host_id);
CREATE INDEX IF NOT EXISTS rooms_guest ON rooms (guest_id);
CREATE INDEX IF NOT EXISTS rooms_open ON rooms (created_at DESC) WHERE status = 'waiting' AND NOT is_private;
