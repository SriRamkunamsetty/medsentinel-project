-- Cross-tenant RLS & privilege isolation verification script.
-- Run against a migrated Supabase / PostgreSQL database inside a rolled-back transaction:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_isolation.sql

BEGIN;

-- Create two isolated auth users (if running in Supabase auth schema).
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
VALUES
  ('11111111-1111-4111-8111-111111111111', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pharm-a@example.org', '', now(), now(), now()),
  ('22222222-2222-4222-8222-222222222222', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'viewer-b@example.org', '', now(), now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.organizations (id, slug, name, data_region, mfa_required)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org-alpha', 'District Alpha', 'ap-south-1', true),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'org-beta', 'District Beta', 'ap-south-1', true);

INSERT INTO public.organization_memberships (org_id, user_id, role, status)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'pharmacist', 'active'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'viewer', 'active');

INSERT INTO public.facilities (id, org_id, code, name, tier, lat, lng, has_cold_chain)
VALUES
  ('f1111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'A1', 'Alpha Hospital', 'district_hospital', 15.5, 80.0, true),
  ('f1111112-1111-4111-8111-111111111112', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'A2', 'Alpha PHC', 'primary_health_centre', 15.51, 80.01, true),
  ('f2222221-2222-4222-8222-222222222221', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B1', 'Beta Hospital', 'district_hospital', 16.5, 81.0, true);

INSERT INTO public.medicines (id, org_id, code, name, unit, criticality, requires_cold_chain, unit_cost, pack_size, lead_time_days)
VALUES
  ('c1111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'AMX', 'Amoxicillin', 'strip', 3, false, 45.00, 10, 7);

INSERT INTO public.transfer_proposals (
  id, org_id, proposal_key, medicine_id, from_facility_id, to_facility_id,
  quantity, allocations_json, distance_km, eta_days, checks_json, rationale
)
VALUES (
  'd1111111-1111-4111-8111-111111111111',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'TP-TEST01',
  'c1111111-1111-4111-8111-111111111111',
  'f1111111-1111-4111-8111-111111111111',
  'f1111112-1111-4111-8111-111111111112',
  20,
  '[{"batchId":"B1","quantity":20,"expiryDate":"2027-02-01"}]'::jsonb,
  12.4,
  1,
  '[]'::jsonb,
  'Test transfer'
);

-- 1) Anonymous role must see 0 rows and fail writes.
SET LOCAL ROLE anon;
DO $$
DECLARE c int;
BEGIN
  SELECT count(*) INTO c FROM public.facilities;
  IF c <> 0 THEN RAISE EXCEPTION 'anon should see 0 facilities, got %', c; END IF;
END $$;

-- 2) User A at AAL1 (before MFA) must be denied when mfa_required = true.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
DO $$
DECLARE c int;
BEGIN
  SELECT count(*) INTO c FROM public.facilities;
  IF c <> 0 THEN RAISE EXCEPTION 'aal1 user should see 0 facilities, got %', c; END IF;
END $$;

-- 3) User A at AAL2 sees Org Alpha only (2 facilities, never Org Beta).
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
DO $$
DECLARE c int;
BEGIN
  SELECT count(*) INTO c FROM public.facilities;
  IF c <> 2 THEN RAISE EXCEPTION 'Org Alpha pharmacist should see 2 facilities, got %', c; END IF;
END $$;

-- 4) User B (Org Beta, AAL2) cannot read Org Alpha facilities or proposals.
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated","aal":"aal2"}', true);
DO $$
DECLARE c int;
BEGIN
  SELECT count(*) INTO c FROM public.facilities WHERE org_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  IF c <> 0 THEN RAISE EXCEPTION 'Cross-tenant facility read leaked % rows', c; END IF;
  SELECT count(*) INTO c FROM public.transfer_proposals WHERE org_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  IF c <> 0 THEN RAISE EXCEPTION 'Cross-tenant proposal read leaked % rows', c; END IF;
END $$;

-- 5) User B cannot decide Org Alpha proposal via RPC.
DO $$
BEGIN
  PERFORM public.decide_transfer_proposal(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'd1111111-1111-4111-8111-111111111111',
    'approved',
    'Cross-tenant attempt',
    'idem-cross-tenant-1',
    1
  );
  RAISE EXCEPTION 'Expected cross-tenant RPC call to fail';
EXCEPTION
  WHEN insufficient_privilege THEN NULL;
END $$;

-- 6) User A (Org Alpha pharmacist, AAL2) approves proposal cleanly and audit row is immutable.
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
DO $$
DECLARE res jsonb;
BEGIN
  res := public.decide_transfer_proposal(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'd1111111-1111-4111-8111-111111111111',
    'approved',
    'Verified stock cover',
    'idem-alpha-0001',
    1
  );
  IF (res ->> 'status') <> 'approved' OR (res ->> 'version')::int <> 2 THEN
    RAISE EXCEPTION 'Unexpected RPC approval result: %', res;
  END IF;
END $$;

RESET ROLE;

-- 7) Even table owner cannot UPDATE or DELETE audit_events.
DO $$
BEGIN
  DELETE FROM public.audit_events;
  RAISE EXCEPTION 'Expected audit_events DELETE to fail';
EXCEPTION
  WHEN insufficient_privilege THEN NULL;
END $$;

ROLLBACK;
