-- 001_initial_schema.sql
-- Core schema for Krikbuzz Live (Days 1-4 ready, plain SQL)
-- Uses built-in gen_random_uuid() (PostgreSQL 13+, supported on Supabase).

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'completed')),
  overs_per_innings INT NOT NULL DEFAULT 20 CHECK (overs_per_innings > 0),
  current_loop INT NOT NULL DEFAULT 1 CHECK (current_loop >= 1),
  current_innings INT NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
  current_over INT NOT NULL DEFAULT 0 CHECK (current_over >= 0),
  is_simulating BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  seq BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  loop INT NOT NULL CHECK (loop >= 1),
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL CHECK (over_num >= 0),
  ball_in_over INT NOT NULL CHECK (ball_in_over >= 0),
  delivery_index INT NOT NULL CHECK (delivery_index >= 0),
  is_legal BOOLEAN NOT NULL,
  runs_off_bat INT NOT NULL DEFAULT 0 CHECK (runs_off_bat >= 0),
  extras INT NOT NULL DEFAULT 0 CHECK (extras >= 0),
  extra_type TEXT CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT,
  dismissed_batter TEXT,
  batter TEXT NOT NULL,
  bowler TEXT NOT NULL,
  non_striker TEXT,
  commentary TEXT NOT NULL,
  commentary_source TEXT NOT NULL DEFAULT 'template' CHECK (commentary_source IN ('template', 'llm', 'cache')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq);
CREATE INDEX IF NOT EXISTS idx_balls_match_loop ON balls (match_id, loop);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  loop INT NOT NULL CHECK (loop >= 1),
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL CHECK (over_num >= 0),
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  actual_runs INT CHECK (actual_runs >= 0),
  points INT CHECK (points IN (0, 3, 10)),
  scored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_predictions_user_match_loop_innings_over
    UNIQUE (user_id, match_id, loop, innings, over_num)
);

CREATE INDEX IF NOT EXISTS idx_predictions_match_loop ON predictions (match_id, loop, innings, over_num);
CREATE INDEX IF NOT EXISTS idx_predictions_match_user ON predictions (match_id, user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS moderation_cache (
  text_hash TEXT PRIMARY KEY,
  is_flagged BOOLEAN NOT NULL,
  reason TEXT,
  provider TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS commentary_cache (
  cache_key TEXT PRIMARY KEY,
  commentary TEXT NOT NULL,
  provider TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  loop INT NOT NULL CHECK (loop >= 1),
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  summary_text TEXT NOT NULL,
  highlights JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (match_id, loop, innings)
);
