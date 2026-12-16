-- Apply only after the license table and delivery endpoints are migrated.
BEGIN;
ALTER TABLE public.license_keys ADD COLUMN revoked_at timestamptz, ADD COLUMN revoked_by text;
ALTER TABLE public.license_keys ADD CONSTRAINT revoked_unused_only CHECK (
 (revoked_at IS NULL AND revoked_by IS NULL) OR
 (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revoked_by ~ '^[0-9]{17,20}$'
  AND redeemed_at IS NULL AND redeemed_by IS NULL)
);
CREATE FUNCTION lithium_private.guard_revoked() RETURNS trigger LANGUAGE plpgsql
 SET search_path = pg_catalog AS $$
BEGIN
 IF OLD.revoked_at IS NOT NULL AND (NEW.redeemed_at IS NOT NULL OR NEW.redeemed_by IS NOT NULL OR
    NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by OR NEW.key IS DISTINCT FROM OLD.key)
 THEN RAISE EXCEPTION 'KEY_INVALID'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER lithium_guard_revoked BEFORE UPDATE ON public.license_keys
 FOR EACH ROW EXECUTE FUNCTION lithium_private.guard_revoked();
COMMIT;
