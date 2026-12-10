import 'server-only';
import type { NextResponse } from 'next/server';
import { apiError } from './http';
import { createSupabaseServerClient } from './supabase/server';
import { isSupabaseConfigured } from './supabase/config';

export interface AuthenticatedUser {
  readonly id: string;
}

export function isAuthenticationRequired(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.SUPABASE_AUTH_REQUIRED === 'true';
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
  return typeof subject === 'string' && subject.length > 0 ? { id: subject } : null;
}

export async function requireAuthenticatedRequest(): Promise<NextResponse | null> {
  if (!isAuthenticationRequired()) return null;
  if (!isSupabaseConfigured()) {
    return apiError(
      503,
      'auth_not_configured',
      'Authentication is not configured for this deployment.',
    );
  }

  return (await getAuthenticatedUser())
    ? null
    : apiError(401, 'unauthenticated', 'Sign in is required to use this endpoint.');
}
