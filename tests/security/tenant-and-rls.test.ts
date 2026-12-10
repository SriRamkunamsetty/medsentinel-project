import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SupabaseConfigModule from '@/lib/supabase/config';

const mocks = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  getAuthenticatedUser: vi.fn(),
  isMfaEnforced: vi.fn(() => true),
  isSupabaseConfigured: vi.fn(() => true),
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: mocks.createSupabaseServerClient,
}));

vi.mock('@/lib/auth', () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
  isMfaEnforced: mocks.isMfaEnforced,
  isAuthenticationRequired: () => true,
  requireAuthenticatedRequest: async () => null,
}));

vi.mock('@/lib/supabase/config', async () => {
  const actual = await vi.importActual<typeof SupabaseConfigModule>('@/lib/supabase/config');
  return {
    ...actual,
    isSupabaseConfigured: mocks.isSupabaseConfigured,
  };
});

import { GET as getAudit } from '@/app/api/audit/route';
import { POST as decideProposalRoute } from '@/app/api/proposals/[id]/decision/route';
import { GET as getProposals } from '@/app/api/proposals/route';
import { decideOrgProposal } from '@/lib/proposals-service';
import {
  ConflictError,
  ForbiddenError,
  MfaRequiredError,
  NotFoundError,
  requireOrgContext,
  ServiceUnavailableError,
  toTenantErrorResponse,
  UnauthenticatedError,
  ValidationError,
} from '@/lib/tenant';

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PROPOSAL_ID = 'd1111111-1111-4111-8111-111111111111';

function makeSupabaseMock({
  memberships,
  proposals = [],
  auditEvents = [],
  rpcImpl,
}: {
  memberships: unknown[];
  proposals?: unknown[];
  auditEvents?: unknown[];
  rpcImpl?: (
    fn: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>;
}) {
  return {
    from: vi.fn((table: string) => {
      if (table === 'organization_memberships') {
        const chain = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          then: (resolve: (v: unknown) => void) => resolve({ data: memberships, error: null }),
        };
        return chain;
      }
      if (table === 'transfer_proposals') {
        const chain = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          order: vi.fn(() => chain),
          limit: vi.fn(async () => ({ data: proposals, error: null })),
        };
        return chain;
      }
      if (table === 'audit_events') {
        const chain = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          order: vi.fn(() => chain),
          limit: vi.fn(async () => ({ data: auditEvents, error: null })),
        };
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    }),
    rpc: vi.fn(
      rpcImpl ??
        (async () => ({
          data: {
            proposalId: PROPOSAL_ID,
            proposalKey: 'TP-001',
            status: 'approved',
            version: 2,
            decidedAt: '2026-12-10T00:00:00Z',
            auditEventId: 'audit-1',
            idempotentReplay: false,
          },
          error: null,
        })),
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSupabaseConfigured.mockReturnValue(true);
  mocks.isMfaEnforced.mockReturnValue(true);
  mocks.getAuthenticatedUser.mockResolvedValue({
    id: 'user-a',
    aal: 'aal2',
    mfaStatus: 'verified',
  });
});

describe('tenant authorization & isolation', () => {
  it('fails closed when unconfigured, unauthenticated, or missing AAL2 MFA', async () => {
    mocks.isSupabaseConfigured.mockReturnValueOnce(false);
    await expect(requireOrgContext()).rejects.toThrow(ServiceUnavailableError);

    mocks.getAuthenticatedUser.mockResolvedValueOnce(null);
    await expect(requireOrgContext()).rejects.toThrow(UnauthenticatedError);

    mocks.getAuthenticatedUser.mockResolvedValueOnce({
      id: 'user-a',
      aal: 'aal1',
      mfaStatus: 'verify_required',
    });
    await expect(requireOrgContext()).rejects.toThrow(MfaRequiredError);
  });

  it('denies cross-tenant orgId requests and enforces role checks', async () => {
    mocks.createSupabaseServerClient.mockResolvedValue(
      makeSupabaseMock({
        memberships: [
          {
            org_id: ORG_A,
            role: 'viewer',
            status: 'active',
            organizations: { id: ORG_A, slug: 'alpha', name: 'District Alpha', mfa_required: true },
          },
        ],
      }),
    );

    await expect(requireOrgContext({ requestedOrgId: ORG_B })).rejects.toThrow(ForbiddenError);
    await expect(
      requireOrgContext({ requestedOrgId: ORG_A, allowedRoles: ['pharmacist', 'admin'] }),
    ).rejects.toThrow(ForbiddenError);

    const ctx = await requireOrgContext({ requestedOrgId: ORG_A, allowedRoles: ['viewer'] });
    expect(ctx.membership.orgId).toBe(ORG_A);
    await expect(
      decideOrgProposal(ctx, {
        proposalId: PROPOSAL_ID,
        decision: 'approved',
        idempotencyKey: 'idem-12345678',
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ForbiddenError);
  });

  it('maps transactional RPC errors cleanly (not found, conflict, forbidden)', async () => {
    const supabase = makeSupabaseMock({
      memberships: [
        {
          org_id: ORG_A,
          role: 'pharmacist',
          status: 'active',
          organizations: { id: ORG_A, slug: 'alpha', name: 'District Alpha', mfa_required: true },
        },
      ],
      rpcImpl: async () => ({ data: null, error: { code: 'P0002' } }),
    });
    mocks.createSupabaseServerClient.mockResolvedValue(supabase);
    const ctx = await requireOrgContext({ allowedRoles: ['pharmacist'] });

    await expect(
      decideOrgProposal(ctx, {
        proposalId: PROPOSAL_ID,
        decision: 'approved',
        idempotencyKey: 'idem-12345678',
        expectedVersion: 1,
      }),
    ).rejects.toThrow(NotFoundError);

    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '40001' } });
    await expect(
      decideOrgProposal(ctx, {
        proposalId: PROPOSAL_ID,
        decision: 'approved',
        idempotencyKey: 'idem-12345678',
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ConflictError);

    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501' } });
    await expect(
      decideOrgProposal(ctx, {
        proposalId: PROPOSAL_ID,
        decision: 'approved',
        idempotencyKey: 'idem-12345678',
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ForbiddenError);

    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '22023' } });
    await expect(
      decideOrgProposal(ctx, {
        proposalId: PROPOSAL_ID,
        decision: 'approved',
        idempotencyKey: 'idem-12345678',
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ValidationError);

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(toTenantErrorResponse(new ServiceUnavailableError('down')).status).toBe(503);
    expect(toTenantErrorResponse(new UnauthenticatedError('no auth')).status).toBe(401);
    expect(toTenantErrorResponse(new MfaRequiredError('verify_required')).status).toBe(403);
    expect(toTenantErrorResponse(new NotFoundError('missing')).status).toBe(404);
    expect(toTenantErrorResponse(new ConflictError('conflict')).status).toBe(409);
    expect(toTenantErrorResponse(new ValidationError('bad')).status).toBe(422);
    expect(toTenantErrorResponse(new Error('unexpected')).status).toBe(500);
    expect(errSpy).toHaveBeenCalled();
  });
});

describe('durable proposals & audit API routes', () => {
  it('serves tenant proposals, validates orgId query, and blocks cross-tenant queries', async () => {
    mocks.createSupabaseServerClient.mockResolvedValue(
      makeSupabaseMock({
        memberships: [
          {
            org_id: ORG_A,
            role: 'pharmacist',
            status: 'active',
            organizations: { id: ORG_A, slug: 'alpha', name: 'District Alpha', mfa_required: true },
          },
        ],
        proposals: [
          {
            id: PROPOSAL_ID,
            org_id: ORG_A,
            proposal_key: 'TP-001',
            medicine_id: 'm1',
            from_facility_id: 'f1',
            to_facility_id: 'f2',
            quantity: 20,
            distance_km: 12.4,
            eta_days: 1,
            status: 'pending_approval',
            version: 1,
            decided_at: null,
            decision_reason: null,
          },
        ],
      }),
    );

    const badQuery = await getProposals(new Request('http://localhost/api/proposals?orgId=bad'));
    expect(badQuery.status).toBe(400);

    const ok = await getProposals(new Request('http://localhost/api/proposals'));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.executionEnabled).toBe(false);
    expect(body.proposals).toHaveLength(1);

    const crossTenant = await getProposals(
      new Request(`http://localhost/api/proposals?orgId=${ORG_B}`),
    );
    expect(crossTenant.status).toBe(403);
  });

  it('validates content type, UUID, JSON, size, schema, CSRF, and role on proposal decision', async () => {
    mocks.createSupabaseServerClient.mockResolvedValue(
      makeSupabaseMock({
        memberships: [
          {
            org_id: ORG_A,
            role: 'pharmacist',
            status: 'active',
            organizations: { id: ORG_A, slug: 'alpha', name: 'District Alpha', mfa_required: true },
          },
        ],
      }),
    );

    const badType = await decideProposalRoute(
      new Request(`http://localhost/api/proposals/${PROPOSAL_ID}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      }),
      { params: Promise.resolve({ id: PROPOSAL_ID }) },
    );
    expect(badType.status).toBe(415);

    const badId = await decideProposalRoute(
      new Request('http://localhost/api/proposals/not-a-uuid/decision', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ id: 'not-a-uuid' }) },
    );
    expect(badId.status).toBe(422);

    const badJson = await decideProposalRoute(
      new Request(`http://localhost/api/proposals/${PROPOSAL_ID}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{bad',
      }),
      { params: Promise.resolve({ id: PROPOSAL_ID }) },
    );
    expect(badJson.status).toBe(400);

    const tooLarge = await decideProposalRoute(
      new Request(`http://localhost/api/proposals/${PROPOSAL_ID}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pad: 'x'.repeat(5000) }),
      }),
      { params: Promise.resolve({ id: PROPOSAL_ID }) },
    );
    expect(tooLarge.status).toBe(413);

    const badPayload = await decideProposalRoute(
      new Request(`http://localhost/api/proposals/${PROPOSAL_ID}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approved' }),
      }),
      { params: Promise.resolve({ id: PROPOSAL_ID }) },
    );
    expect(badPayload.status).toBe(422);

    const crossSite = await decideProposalRoute(
      new Request(`http://localhost/api/proposals/${PROPOSAL_ID}/decision`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'sec-fetch-site': 'cross-site',
        },
        body: '{}',
      }),
      { params: Promise.resolve({ id: PROPOSAL_ID }) },
    );
    expect(crossSite.status).toBe(403);

    const csrfRes = await decideProposalRoute(
      new Request(`http://localhost/api/proposals/${PROPOSAL_ID}/decision`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: '{}',
      }),
      { params: Promise.resolve({ id: PROPOSAL_ID }) },
    );
    expect(csrfRes.status).toBe(403);

    const validRes = await decideProposalRoute(
      new Request(`http://localhost/api/proposals/${PROPOSAL_ID}/decision`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost',
        },
        body: JSON.stringify({
          decision: 'approved',
          reason: 'Verified stockout gap',
          idempotencyKey: 'idem-approve-001',
          expectedVersion: 1,
        }),
      }),
      { params: Promise.resolve({ id: PROPOSAL_ID }) },
    );
    expect(validRes.status).toBe(200);
    const payload = await validRes.json();
    expect(payload.executionEnabled).toBe(false);
    expect(payload.result.status).toBe('approved');
    expect(payload.result.auditEventId).toBe('audit-1');
  });

  it('allows pharmacist/admin to read audit events, validates query, and denies viewers', async () => {
    const badAuditQuery = await getAudit(new Request('http://localhost/api/audit?orgId=bad'));
    expect(badAuditQuery.status).toBe(400);
    mocks.createSupabaseServerClient.mockResolvedValue(
      makeSupabaseMock({
        memberships: [
          {
            org_id: ORG_A,
            role: 'viewer',
            status: 'active',
            organizations: { id: ORG_A, slug: 'alpha', name: 'District Alpha', mfa_required: true },
          },
        ],
      }),
    );

    const denied = await getAudit(new Request('http://localhost/api/audit'));
    expect(denied.status).toBe(403);

    mocks.createSupabaseServerClient.mockResolvedValue(
      makeSupabaseMock({
        memberships: [
          {
            org_id: ORG_A,
            role: 'admin',
            status: 'active',
            organizations: { id: ORG_A, slug: 'alpha', name: 'District Alpha', mfa_required: true },
          },
        ],
        auditEvents: [
          {
            id: 'a1',
            org_id: ORG_A,
            actor_user_id: 'user-a',
            actor_role: 'pharmacist',
            action: 'proposal.approved',
            target_type: 'transfer_proposal',
            target_id: PROPOSAL_ID,
            request_id: 'req-1',
            metadata: { version: 2 },
            occurred_at: '2026-12-10T00:00:00Z',
          },
        ],
      }),
    );

    const ok = await getAudit(new Request('http://localhost/api/audit'));
    expect(ok.status).toBe(200);
    expect((await ok.json()).events).toHaveLength(1);
  });
});

describe('SQL migration RLS & security invariants', () => {
  const coreSql = readFileSync(
    new URL('../../supabase/migrations/0001_tenant_core.sql', import.meta.url),
    'utf8',
  );
  const rpcSql = readFileSync(
    new URL('../../supabase/migrations/0002_rpc_and_rate_limit.sql', import.meta.url),
    'utf8',
  );

  it('enables and forces RLS on every table and revokes default grants', () => {
    expect(coreSql).toContain(
      'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated',
    );
    const tables = [...coreSql.matchAll(/CREATE TABLE public\.([a-z_]+)/g)].map((m) => m[1]!);
    expect(tables.length).toBeGreaterThanOrEqual(10);
    for (const table of tables) {
      expect(coreSql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
      expect(coreSql).toContain(`ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;`);
    }
  });

  it('keeps audit_events append-only and locks search_path on SECURITY DEFINER functions', () => {
    expect(coreSql).toContain('BEFORE UPDATE OR DELETE ON public.audit_events');
    expect(coreSql).not.toMatch(/CREATE POLICY .* ON public\.audit_events\s+FOR (UPDATE|DELETE)/);
    expect(coreSql).not.toMatch(/GRANT .* (UPDATE|DELETE) .* ON public\.audit_events/);
    for (const sql of [coreSql, rpcSql]) {
      const definerCount = (sql.match(/SECURITY DEFINER/g) ?? []).length;
      const searchPathCount = (sql.match(/SET search_path = ''/g) ?? []).length;
      expect(definerCount).toBeGreaterThan(0);
      expect(searchPathCount).toBeGreaterThanOrEqual(definerCount);
    }
  });
});
