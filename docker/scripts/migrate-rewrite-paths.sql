-- Rewrites macOS home paths  /Users/<user>/.paperclip/...  ->  /paperclip/...
-- in EVERY text/varchar/json/jsonb column of schema "public".
-- Driven by migrate-rewrite-paths.sh (do not run against the live local DB).
-- psql vars: apply=on|off   (off => counts only, nothing is modified)
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE _rw_report (tbl text, col text, rows_affected bigint) ON COMMIT DROP;
DO $$
DECLARE
  r record; n bigint;
  pat constant text := '/Users/[^/"\s]+/\.paperclip';
  do_apply boolean := (current_setting('rw.apply', true) = 'on');
BEGIN
  FOR r IN
    SELECT c.table_name t, c.column_name col, c.data_type dt
    FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_schema=c.table_schema AND tb.table_name=c.table_name AND tb.table_type='BASE TABLE'
    WHERE c.table_schema='public'
      AND c.data_type IN ('text','character varying','json','jsonb')
      AND c.is_generated='NEVER'
  LOOP
    IF r.dt IN ('json','jsonb') THEN
      EXECUTE format('SELECT count(*) FROM %I WHERE %I::text ~ %L', r.t, r.col, pat) INTO n;
      IF n > 0 AND do_apply THEN
        EXECUTE format('UPDATE %I SET %I = regexp_replace(%I::text, %L, %L, ''g'')::%s WHERE %I::text ~ %L',
                       r.t, r.col, r.col, pat, '/paperclip', r.dt, r.col, pat);
      END IF;
    ELSE
      EXECUTE format('SELECT count(*) FROM %I WHERE %I ~ %L', r.t, r.col, pat) INTO n;
      IF n > 0 AND do_apply THEN
        EXECUTE format('UPDATE %I SET %I = regexp_replace(%I, %L, %L, ''g'') WHERE %I ~ %L',
                       r.t, r.col, r.col, pat, '/paperclip', r.col, pat);
      END IF;
    END IF;
    IF n > 0 THEN INSERT INTO _rw_report VALUES (r.t, r.col, n); END IF;
  END LOOP;
END $$;
SELECT * FROM _rw_report ORDER BY tbl, col;
COMMIT;
