-- Transactional approval workflow, append-only audit event recording,
-- and Postgres-backed distributed rate limiting.

CREATE OR REPLACE FUNCTION public.decide_transfer_proposal(
  p_org_id uuid,
  p_proposal_id uuid,
  p_decision public.proposal_status,
  p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role public.org_role;
  v_mfa_required boolean;
  v_proposal public.transfer_proposals%ROWTYPE;
  v_request_hash text;
  v_existing_idem public.idempotency_records%ROWTYPE;
  v_audit_id uuid;
  v_result jsonb;
  v_clean_reason text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid proposal decision state' USING ERRCODE = '22023';
  END IF;

  IF p_idempotency_key IS NULL OR char_length(trim(p_idempotency_key)) < 8 THEN
    RAISE EXCEPTION 'Idempotency key is required' USING ERRCODE = '22023';
  END IF;

  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Expected version is required' USING ERRCODE = '22023';
  END IF;

  SELECT m.role, o.mfa_required
    INTO v_role, v_mfa_required
  FROM public.organization_memberships AS m
  JOIN public.organizations AS o ON o.id = m.org_id
  WHERE m.org_id = p_org_id
    AND m.user_id = v_user_id
    AND m.status = 'active';

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Forbidden: no active organization membership' USING ERRCODE = '42501';
  END IF;

  IF v_mfa_required AND NOT public.is_aal2() THEN
    RAISE EXCEPTION 'MFA assurance level aal2 is required' USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('pharmacist', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: role % cannot approve or reject proposals', v_role USING ERRCODE = '42501';
  END IF;

  v_clean_reason := NULLIF(left(trim(COALESCE(p_reason, '')), 500), '');
  v_request_hash := encode(
    extensions.digest(
      convert_to(
        p_proposal_id::text || '|' || p_decision::text || '|' || COALESCE(v_clean_reason, '') || '|' || p_expected_version::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  SELECT *
    INTO v_existing_idem
  FROM public.idempotency_records
  WHERE org_id = p_org_id
    AND actor_user_id = v_user_id
    AND idempotency_key = p_idempotency_key
    AND operation = 'decide_transfer_proposal';

  IF FOUND THEN
    IF v_existing_idem.request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'Idempotency key reused with conflicting payload' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing_idem.response_json || jsonb_build_object('idempotentReplay', true);
  END IF;

  SELECT *
    INTO v_proposal
  FROM public.transfer_proposals
  WHERE id = p_proposal_id
    AND org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transfer proposal not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_proposal.version <> p_expected_version THEN
    RAISE EXCEPTION 'Version conflict: expected %, current %', p_expected_version, v_proposal.version
      USING ERRCODE = '40001';
  END IF;

  IF v_proposal.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'Invalid state transition from % to %', v_proposal.status, p_decision
      USING ERRCODE = '40001';
  END IF;

  UPDATE public.transfer_proposals
  SET
    status = p_decision,
    decided_by = v_user_id,
    decided_at = now(),
    decision_reason = v_clean_reason,
    idempotency_key = p_idempotency_key,
    version = version + 1
  WHERE id = v_proposal.id
    AND org_id = p_org_id
  RETURNING * INTO v_proposal;

  INSERT INTO public.audit_events (
    org_id,
    actor_user_id,
    actor_role,
    action,
    target_type,
    target_id,
    idempotency_key,
    metadata
  )
  VALUES (
    p_org_id,
    v_user_id,
    v_role,
    'proposal.' || p_decision::text,
    'transfer_proposal',
    v_proposal.id::text,
    p_idempotency_key,
    jsonb_build_object(
      'proposalKey', v_proposal.proposal_key,
      'quantity', v_proposal.quantity,
      'previousStatus', 'pending_approval',
      'newStatus', v_proposal.status,
      'version', v_proposal.version,
      'executionEnabled', false
    )
  )
  RETURNING id INTO v_audit_id;

  v_result := jsonb_build_object(
    'proposalId', v_proposal.id,
    'proposalKey', v_proposal.proposal_key,
    'status', v_proposal.status,
    'version', v_proposal.version,
    'decidedAt', v_proposal.decided_at,
    'auditEventId', v_audit_id,
    'idempotentReplay', false
  );

  INSERT INTO public.idempotency_records (
    org_id,
    actor_user_id,
    idempotency_key,
    operation,
    request_hash,
    response_json
  )
  VALUES (
    p_org_id,
    v_user_id,
    p_idempotency_key,
    'decide_transfer_proposal',
    v_request_hash,
    v_result
  );

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.decide_transfer_proposal(uuid, uuid, public.proposal_status, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.decide_transfer_proposal(uuid, uuid, public.proposal_status, text, text, integer) TO authenticated;

-- ---------------------------------------------------------------------------
-- Distributed fixed-window rate limiter backed by Postgres (atomic upsert)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_bucket_key text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS TABLE (allowed boolean, remaining integer, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_count integer;
  v_expires_at timestamptz;
BEGIN
  IF p_bucket_key IS NULL OR char_length(p_bucket_key) < 1 OR char_length(p_bucket_key) > 128 THEN
    RAISE EXCEPTION 'Invalid rate limit bucket key' USING ERRCODE = '22023';
  END IF;
  IF p_limit < 1 OR p_limit > 10000 OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.rate_limit_buckets (bucket_key, window_start, hit_count, updated_at)
  VALUES (p_bucket_key, v_now, 1, v_now)
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    window_start = CASE
      WHEN public.rate_limit_buckets.window_start + make_interval(secs => p_window_seconds) <= v_now
      THEN v_now
      ELSE public.rate_limit_buckets.window_start
    END,
    hit_count = CASE
      WHEN public.rate_limit_buckets.window_start + make_interval(secs => p_window_seconds) <= v_now
      THEN 1
      ELSE public.rate_limit_buckets.hit_count + 1
    END,
    updated_at = v_now
  RETURNING rate_limit_buckets.window_start, rate_limit_buckets.hit_count
  INTO v_window_start, v_count;

  v_expires_at := v_window_start + make_interval(secs => p_window_seconds);

  RETURN QUERY SELECT
    v_count <= p_limit,
    GREATEST(0, p_limit - v_count),
    GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_expires_at - v_now)))::integer);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer) TO authenticated;
