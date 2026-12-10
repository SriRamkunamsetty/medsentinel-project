import 'server-only';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type OrgContext,
} from './tenant';

export interface StoredProposal {
  readonly id: string;
  readonly orgId: string;
  readonly proposalKey: string;
  readonly medicineId: string;
  readonly fromFacilityId: string;
  readonly toFacilityId: string;
  readonly quantity: number;
  readonly distanceKm: number;
  readonly etaDays: number;
  readonly status: 'pending_approval' | 'approved' | 'rejected' | 'cancelled';
  readonly version: number;
  readonly decidedAt: string | null;
  readonly decisionReason: string | null;
}

export interface DecideProposalInput {
  readonly proposalId: string;
  readonly decision: 'approved' | 'rejected';
  readonly reason?: string;
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
}

export interface DecideProposalResult {
  readonly proposalId: string;
  readonly proposalKey: string;
  readonly status: 'approved' | 'rejected';
  readonly version: number;
  readonly decidedAt: string;
  readonly auditEventId: string;
  readonly idempotentReplay: boolean;
  /** Physical transfer/purchase execution stays disabled until separately reviewed. */
  readonly executionEnabled: false;
}

export interface AuditEventRecord {
  readonly id: string;
  readonly orgId: string;
  readonly actorUserId: string;
  readonly actorRole: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly requestId: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly occurredAt: string;
}

interface ProposalRow {
  readonly id: string;
  readonly org_id: string;
  readonly proposal_key: string;
  readonly medicine_id: string;
  readonly from_facility_id: string;
  readonly to_facility_id: string;
  readonly quantity: number;
  readonly distance_km: number;
  readonly eta_days: number;
  readonly status: StoredProposal['status'];
  readonly version: number;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
}

interface AuditRow {
  readonly id: string;
  readonly org_id: string;
  readonly actor_user_id: string;
  readonly actor_role: string;
  readonly action: string;
  readonly target_type: string;
  readonly target_id: string;
  readonly request_id: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly occurred_at: string;
}

export async function listOrgProposals(ctx: OrgContext): Promise<StoredProposal[]> {
  const { data, error } = await ctx.supabase
    .from('transfer_proposals')
    .select(
      'id, org_id, proposal_key, medicine_id, from_facility_id, to_facility_id, quantity, distance_km, eta_days, status, version, decided_at, decision_reason',
    )
    .eq('org_id', ctx.membership.orgId)
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) {
    throw new ForbiddenError('Could not load organization transfer proposals.');
  }

  return ((data ?? []) as ProposalRow[]).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    proposalKey: r.proposal_key,
    medicineId: r.medicine_id,
    fromFacilityId: r.from_facility_id,
    toFacilityId: r.to_facility_id,
    quantity: r.quantity,
    distanceKm: Number(r.distance_km),
    etaDays: r.eta_days,
    status: r.status,
    version: r.version,
    decidedAt: r.decided_at,
    decisionReason: r.decision_reason,
  }));
}

export async function decideOrgProposal(
  ctx: OrgContext,
  input: DecideProposalInput,
): Promise<DecideProposalResult> {
  if (ctx.membership.role !== 'pharmacist' && ctx.membership.role !== 'admin') {
    throw new ForbiddenError('Only pharmacists or organization admins can decide proposals.');
  }

  const { data, error } = await ctx.supabase.rpc('decide_transfer_proposal', {
    p_org_id: ctx.membership.orgId,
    p_proposal_id: input.proposalId,
    p_decision: input.decision,
    p_reason: input.reason ?? null,
    p_idempotency_key: input.idempotencyKey,
    p_expected_version: input.expectedVersion,
  });

  if (error) {
    switch (error.code) {
      case '42501':
        throw new ForbiddenError('Not authorized to approve or reject this proposal.');
      case 'P0002':
        throw new NotFoundError('Transfer proposal was not found in your organization.');
      case '40001':
      case '23505':
        throw new ConflictError(
          'Proposal was already updated or the idempotency key conflicts with another request.',
        );
      case '22023':
        throw new ValidationError('Invalid approval decision parameters.');
      default:
        console.warn(
          JSON.stringify({
            event: 'proposal_decision_rpc_failed',
            code: error.code ?? 'unknown',
          }),
        );
        throw new ConflictError('Could not commit the transfer proposal decision.');
    }
  }

  const payload = data as {
    proposalId: string;
    proposalKey: string;
    status: 'approved' | 'rejected';
    version: number;
    decidedAt: string;
    auditEventId: string;
    idempotentReplay?: boolean;
  };

  return {
    proposalId: payload.proposalId,
    proposalKey: payload.proposalKey,
    status: payload.status,
    version: payload.version,
    decidedAt: payload.decidedAt,
    auditEventId: payload.auditEventId,
    idempotentReplay: Boolean(payload.idempotentReplay),
    executionEnabled: false,
  };
}

export async function listOrgAuditEvents(ctx: OrgContext, limit = 50): Promise<AuditEventRecord[]> {
  if (ctx.membership.role !== 'pharmacist' && ctx.membership.role !== 'admin') {
    throw new ForbiddenError('Only pharmacists or organization admins can inspect audit events.');
  }

  const boundedLimit = Math.min(Math.max(1, limit), 200);
  const { data, error } = await ctx.supabase
    .from('audit_events')
    .select(
      'id, org_id, actor_user_id, actor_role, action, target_type, target_id, request_id, metadata, occurred_at',
    )
    .eq('org_id', ctx.membership.orgId)
    .order('occurred_at', { ascending: false })
    .limit(boundedLimit);

  if (error) {
    throw new ForbiddenError('Could not load organization audit events.');
  }

  return ((data ?? []) as AuditRow[]).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    actorUserId: r.actor_user_id,
    actorRole: r.actor_role,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    requestId: r.request_id,
    metadata: r.metadata,
    occurredAt: r.occurred_at,
  }));
}
