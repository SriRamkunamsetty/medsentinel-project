import 'server-only';
import type { NextResponse } from 'next/server';
import {
  getAuthenticatedUser,
  isMfaEnforced,
  type AuthenticatedUser,
  type MfaStatus,
} from './auth';
import { apiError } from './http';
import { isSupabaseConfigured } from './supabase/config';
import { createSupabaseServerClient } from './supabase/server';

export type OrgRole = 'viewer' | 'pharmacist' | 'admin';

export interface OrgMembership {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly orgName: string;
  readonly role: OrgRole;
  readonly mfaRequired: boolean;
}

export interface OrgContext {
  readonly supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  readonly user: AuthenticatedUser;
  readonly membership: OrgMembership;
}

export class ServiceUnavailableError extends Error {}
export class UnauthenticatedError extends Error {}
export class MfaRequiredError extends Error {
  constructor(readonly action: MfaStatus) {
    super('Multi-factor authentication (AAL2) is required.');
  }
}
export class ForbiddenError extends Error {}
export class NotFoundError extends Error {}
export class ConflictError extends Error {}
export class ValidationError extends Error {}

interface MembershipRow {
  readonly org_id: string;
  readonly role: OrgRole;
  readonly status: string;
  readonly organizations:
    | {
        readonly id: string;
        readonly slug: string;
        readonly name: string;
        readonly mfa_required: boolean;
      }
    | readonly {
        readonly id: string;
        readonly slug: string;
        readonly name: string;
        readonly mfa_required: boolean;
      }[];
}

function unwrapOrg(row: MembershipRow) {
  return Array.isArray(row.organizations) ? row.organizations[0] : row.organizations;
}

export interface RequireOrgOptions {
  readonly requestedOrgId?: string;
  readonly allowedRoles?: readonly OrgRole[];
}

/**
 * Verifies authentication, AAL2 MFA assurance, active organization membership, and role.
 * Never trusts client-supplied organization IDs or roles without database verification.
 */
export async function requireOrgContext(options: RequireOrgOptions = {}): Promise<OrgContext> {
  if (!isSupabaseConfigured()) {
    throw new ServiceUnavailableError('Supabase persistence is not configured.');
  }

  const user = await getAuthenticatedUser();
  if (!user) {
    throw new UnauthenticatedError('Sign in is required.');
  }

  if (isMfaEnforced() && user.mfaStatus !== 'verified') {
    throw new MfaRequiredError(user.mfaStatus);
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('organization_memberships')
    .select('org_id, role, status, organizations!inner(id, slug, name, mfa_required)')
    .eq('user_id', user.id)
    .eq('status', 'active');

  if (error) {
    console.warn(
      JSON.stringify({
        event: 'org_membership_lookup_failed',
        errorCode: error.code ?? 'unknown',
      }),
    );
    throw new ForbiddenError('Unable to verify organization membership.');
  }

  const rows = (data ?? []) as unknown as MembershipRow[];
  const memberships: OrgMembership[] = [];
  for (const row of rows) {
    const org = unwrapOrg(row);
    if (!org) continue;
    memberships.push({
      orgId: org.id,
      orgSlug: org.slug,
      orgName: org.name,
      role: row.role,
      mfaRequired: org.mfa_required,
    });
  }

  memberships.sort((a, b) => a.orgSlug.localeCompare(b.orgSlug));

  const selected = options.requestedOrgId
    ? memberships.find((m) => m.orgId === options.requestedOrgId)
    : memberships[0];

  if (!selected) {
    throw new ForbiddenError('You do not have active membership in this organization.');
  }

  if (selected.mfaRequired && user.mfaStatus !== 'verified') {
    throw new MfaRequiredError(user.mfaStatus);
  }

  if (options.allowedRoles && !options.allowedRoles.includes(selected.role)) {
    throw new ForbiddenError('Your organization role does not permit this operation.');
  }

  return { supabase, user, membership: selected };
}

export function toTenantErrorResponse(error: unknown): NextResponse {
  if (error instanceof ServiceUnavailableError) {
    return apiError(503, 'service_unavailable', error.message);
  }
  if (error instanceof UnauthenticatedError) {
    return apiError(401, 'unauthenticated', error.message);
  }
  if (error instanceof MfaRequiredError) {
    return apiError(403, 'mfa_required', error.message, { action: error.action });
  }
  if (error instanceof ForbiddenError) {
    return apiError(403, 'forbidden', error.message);
  }
  if (error instanceof NotFoundError) {
    return apiError(404, 'not_found', error.message);
  }
  if (error instanceof ConflictError) {
    return apiError(409, 'conflict', error.message);
  }
  if (error instanceof ValidationError) {
    return apiError(422, 'invalid_request', error.message);
  }
  const requestId = crypto.randomUUID();
  console.error(
    JSON.stringify({
      event: 'tenant_operation_failed',
      requestId,
      errorType: error instanceof Error ? error.name : 'UnknownError',
    }),
  );
  return apiError(500, 'internal_error', 'Operation failed unexpectedly.', undefined, {
    'X-Request-ID': requestId,
  });
}
