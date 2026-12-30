-- Global TESTNET deployment admission fence. Only the deployment administrator
-- may change this singleton; the execution operator can read it and take a
-- share lock within the same transaction that records an entry intent.
CREATE TABLE ta_testnet.release_admission (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  attempt_sha text CHECK (attempt_sha ~ '^[a-f0-9]{40}$'),
  requested_at timestamptz,
  CHECK ((attempt_sha IS NULL) = (requested_at IS NULL))
);
INSERT INTO ta_testnet.release_admission(singleton) VALUES(true);
REVOKE ALL ON ta_testnet.release_admission FROM PUBLIC;
CREATE FUNCTION ta_testnet.release_entry_allowed() RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta_testnet,pg_temp AS $$
DECLARE attempt text;
BEGIN
  SELECT attempt_sha INTO attempt FROM ta_testnet.release_admission
    WHERE singleton FOR SHARE;
  RETURN FOUND AND attempt IS NULL;
END $$;
REVOKE ALL ON FUNCTION ta_testnet.release_entry_allowed() FROM PUBLIC;
DO $$
BEGIN
  IF current_database()='ta_paper' THEN
    GRANT SELECT ON ta_testnet.release_admission TO ta_paper_operator;
    GRANT EXECUTE ON FUNCTION ta_testnet.release_entry_allowed() TO ta_paper_operator;
  END IF;
END $$;
