-- 002_seed_demo_match.sql
-- Ensures the always-live demo match with id 'demo' exists.

INSERT INTO matches (id, title, team_a, team_b, status, overs_per_innings, current_loop, current_innings, current_over, is_simulating)
VALUES ('demo', 'Mumbai Mavericks vs Bengaluru Blazers', 'MUM', 'BLR', 'live', 20, 1, 1, 0, FALSE)
ON CONFLICT (id) DO NOTHING;
