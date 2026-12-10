import 'server-only';
import type { NextResponse } from 'next/server';
import { apiError } from './http';
import { isSupabaseConfigured } from './supabase/config';
import { createSupabaseServerClient } from './supabase/server';

export type AssuranceLevel = 'aal1' | 'aal2';
export type MfaStatus = 'verified' | 'verify_required' | 'enroll_required';

export interface AuthenticatedUser {
  readonly id: string;
  readonly aal: AssuranceLevel;
  readonly mfaStatus: MfaStatus;
}

export function isAuthenticationRequired(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.SUPABASE_AUTH_REQUIRED === 'true';
}

export function isMfaEnforced(): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  return process.env.MFA_ENFORCEMENT !== 'false';
}

export async function getAuthenticatedUser(): Promise<AuthenticatedUser | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error) {
    console.warn(
      JSON.stringify({
        event: 'auth_claim_verification_failed',
        errorType: error.name,
      }),
    );
    return null;
  }

  const subject = data?.claims?.sub;
  if (typeof subject !== 'string' || subject.length === 0) return null;

  const claimsAal = data?.claims?.aal === 'aal2' ? 'aal2' : 'aal1';
  let currentLevel: AssuranceLevel = claimsAal;
  let nextLevel: AssuranceLevel = claimsAal;

  const mfaApi = supabase.auth.mfa;
  if (mfaApi && typeof mfaApi.getAuthenticatorAssuranceLevel === 'function') {
    const aalResult = await mfaApi.getAuthenticatorAssuranceLevel();
    if (aalResult.error) {
      console.warn(
        JSON.stringify({
          event: 'auth_aal_check_failed',
          errorType: aalResult.error.name,
        }),
      );
      return { id: subject, aal: 'aal1', mfaStatus: 'verify_required' };
    }
    const reportedCurrent = aalResult.data?.currentLevel;
    const reportedNext = aalResult.data?.nextLevel;
    // Both the verified JWT claim and the assurance check must agree on aal2.
    currentLevel = claimsAal === 'aal2' && reportedCurrent === 'aal2' ? 'aal2' : 'aal1';
    nextLevel = reportedNext === 'aal2' ? 'aal2' : currentLevel;
  }

  const mfaStatus: MfaStatus =
    currentLevel === 'aal2'
      ? 'verified'
      : nextLevel === 'aal2'
        ? 'verify_required'
        : 'enroll_required';

  return { id: subject, aal: currentLevel, mfaStatus };
}

export interface AuthGuardOptions {
  /** Allow AAL1 sessions (used only by MFA enrollment/verification endpoints). */
  readonly allowAal1?: boolean;
}

export async function requireAuthenticatedRequest(
  options: AuthGuardOptions = {},
): Promise<NextResponse | null> {
  if (!isAuthenticationRequired()) return null;
  if (!isSupabaseConfigured()) {
    return apiError(
      503,
      'auth_not_configured',
      'Authentication is not configured for this deployment.',
    );
  }

  const user = await getAuthenticatedUser();
  if (!user) {
    return apiError(401, 'unauthenticated', 'Sign in is required to use this endpoint.');
  }

  if (!options.allowAal1 && isMfaEnforced() && user.mfaStatus !== 'verified') {
    return apiError(
      403,
      'mfa_required',
      'Multi-factor authentication (AAL2) is required before accessing clinical operations.',
      { action: user.mfaStatus },
    );
  }

  return null;
}
