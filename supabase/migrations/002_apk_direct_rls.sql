-- Migration 002: RLS sécurisé pour l'APK Android autonome & URLs sources dynamiques (app_config)
-- Script idempotent à exécuter dans l'éditeur SQL de Supabase après 001_normalized_tables.sql.

-- ============================================================================
-- 1. Nettoyage des anciennes politiques permissives FOR ALL de la migration 001
-- ============================================================================
DROP POLICY IF EXISTS "Accès global episode_streams" ON episode_streams;
DROP POLICY IF EXISTS "Accès global anime_availability" ON anime_availability;
DROP POLICY IF EXISTS "Accès global user_watch_progress" ON user_watch_progress;
DROP POLICY IF EXISTS "Accès global streamapp" ON streamapp_state;

-- ============================================================================
-- 2. episode_streams : lecture & ajout collaboratif public (http% uniquement),
--    UPDATE et DELETE strictement interdits au rôle public anon
-- ============================================================================
ALTER TABLE episode_streams ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "APK public select episode_streams" ON episode_streams;
CREATE POLICY "APK public select episode_streams"
  ON episode_streams
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "APK public insert episode_streams" ON episode_streams;
CREATE POLICY "APK public insert episode_streams"
  ON episode_streams
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    length(trim(anime_id)) > 0
    AND season >= 1
    AND episode >= 1
    AND lang IN ('VF', 'VOSTFR')
    AND stream_url LIKE 'http%'
    AND stream_url !~* '^(javascript|data|vbscript|file):'
  );

-- ============================================================================
-- 3. anime_availability : lecture & ajout public validé,
--    UPDATE et DELETE strictement interdits au rôle public anon
-- ============================================================================
ALTER TABLE anime_availability ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "APK public select anime_availability" ON anime_availability;
CREATE POLICY "APK public select anime_availability"
  ON anime_availability
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "APK public insert anime_availability" ON anime_availability;
CREATE POLICY "APK public insert anime_availability"
  ON anime_availability
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    length(trim(anime_id)) > 0
    AND status IN ('available', 'unavailable')
    AND vf_episodes_count >= 0
    AND vostfr_episodes_count >= 0
  );

-- ============================================================================
-- 4. user_watch_progress : lecture, ajout et mise à jour de progression (sans DELETE)
-- ============================================================================
ALTER TABLE user_watch_progress ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "APK public select user_watch_progress" ON user_watch_progress;
CREATE POLICY "APK public select user_watch_progress"
  ON user_watch_progress
  FOR SELECT
  TO anon, authenticated
  USING (length(trim(user_id)) > 0);

DROP POLICY IF EXISTS "APK public insert user_watch_progress" ON user_watch_progress;
CREATE POLICY "APK public insert user_watch_progress"
  ON user_watch_progress
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    length(trim(user_id)) > 0
    AND length(trim(anime_id)) > 0
    AND season >= 1
    AND episode >= 1
    AND "current_time" >= 0
    AND duration >= 0
  );

DROP POLICY IF EXISTS "APK public update user_watch_progress" ON user_watch_progress;
CREATE POLICY "APK public update user_watch_progress"
  ON user_watch_progress
  FOR UPDATE
  TO anon, authenticated
  USING (length(trim(user_id)) > 0)
  WITH CHECK (
    length(trim(user_id)) > 0
    AND length(trim(anime_id)) > 0
    AND season >= 1
    AND episode >= 1
    AND "current_time" >= 0
    AND duration >= 0
  );

-- ============================================================================
-- 5. streamapp_state : lecture seule publique (pas de mutation anon)
-- ============================================================================
ALTER TABLE streamapp_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "APK public select streamapp_state" ON streamapp_state;
CREATE POLICY "APK public select streamapp_state"
  ON streamapp_state
  FOR SELECT
  TO anon, authenticated
  USING (key = 'streamapp_memory_v1');

-- ============================================================================
-- 6. app_config : URLs dynamiques des sources lues au démarrage de l'APK
--    (SELECT public uniquement, modification réservée au service_role/admin)
-- ============================================================================
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE app_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "APK public select app_config" ON app_config;
CREATE POLICY "APK public select app_config"
  ON app_config
  FOR SELECT
  TO anon, authenticated
  USING (true);

INSERT INTO app_config (key, value)
VALUES
  ('source1_base_url', ''),
  ('source2_base_url', ''),
  ('source3_base_url', '')
ON CONFLICT (key) DO NOTHING;
