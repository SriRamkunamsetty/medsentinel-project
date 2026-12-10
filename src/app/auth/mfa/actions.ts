'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth';
import { getPublicSiteUrl, isSupabaseConfigured } from '@/lib/supabase/config';
import { createSupabaseServerClient } from '@/lib/supabase/server';

const factorIdSchema = z.uuid('Invalid authenticator factor identifier.');
const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.');

export interface MfaActionState {
  readonly error?: string;
  readonly enrollment?: {
    readonly factorId: string;
    readonly qrCodeDataUri: string;
    readonly secret: string;
    readonly otpauthUri: string;
  };
}

function safeSvgDataUri(uri: string | undefined): string | null {
  if (!uri || !uri.startsWith('data:image/svg+xml')) return null;
  return uri;
}

export async function startTotpEnrollment(): Promise<MfaActionState> {
  if (!isSupabaseConfigured() || !getPublicSiteUrl()) {
    redirect('/login?status=setup');
  }
  const user = await getAuthenticatedUser();
  if (!user) redirect('/login');

  const supabase = await createSupabaseServerClient();
  const listed = await supabase.auth.mfa.listFactors();
  if (listed.error) {
    console.warn(
      JSON.stringify({ event: 'mfa_list_factors_failed', errorType: listed.error.name }),
    );
    return { error: 'Could not check authenticator factors. Try again.' };
  }

  // Clean up stale unverified TOTP factors so repeated setups do not hit factor limits.
  for (const factor of listed.data.all) {
    if (factor.factor_type === 'totp' && factor.status === 'unverified') {
      await supabase.auth.mfa.unenroll({ factorId: factor.id });
    }
  }

  const enrolled = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: 'MedSentinel Authenticator',
  });
  if (enrolled.error || enrolled.data.type !== 'totp') {
    console.warn(
      JSON.stringify({
        event: 'mfa_enroll_failed',
        errorType: enrolled.error?.name ?? 'UnexpectedFactorType',
      }),
    );
    return { error: 'Could not start authenticator setup. Contact your administrator.' };
  }

  const qrCodeDataUri = safeSvgDataUri(enrolled.data.totp.qr_code);
  if (!qrCodeDataUri) {
    return { error: 'Authenticator QR payload was rejected for safety.' };
  }

  return {
    enrollment: {
      factorId: enrolled.data.id,
      qrCodeDataUri,
      secret: enrolled.data.totp.secret,
      otpauthUri: enrolled.data.totp.uri,
    },
  };
}

export async function verifyTotpCode(
  prevState: MfaActionState,
  formData: FormData,
): Promise<MfaActionState> {
  if (!isSupabaseConfigured() || !getPublicSiteUrl()) {
    redirect('/login?status=setup');
  }
  const user = await getAuthenticatedUser();
  if (!user) redirect('/login');

  const parsedFactor = factorIdSchema.safeParse(formData.get('factorId'));
  const parsedCode = totpCodeSchema.safeParse(formData.get('code'));

  if (!parsedFactor.success) {
    return { ...prevState, error: 'Start authenticator setup before submitting a code.' };
  }
  if (!parsedCode.success) {
    return {
      ...prevState,
      error: parsedCode.error.issues[0]?.message ?? 'Enter a valid 6-digit code.',
    };
  }

  const supabase = await createSupabaseServerClient();
  const verified = await supabase.auth.mfa.challengeAndVerify({
    factorId: parsedFactor.data,
    code: parsedCode.data,
  });

  if (verified.error) {
    console.warn(JSON.stringify({ event: 'mfa_verify_failed', errorType: verified.error.name }));
    return {
      ...prevState,
      error: 'That verification code was not accepted. Check the time and try again.',
    };
  }

  redirect('/');
}
