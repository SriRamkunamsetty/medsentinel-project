'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { startTotpEnrollment, verifyTotpCode, type MfaActionState } from '@/app/auth/mfa/actions';

interface Props {
  readonly mode: 'enroll' | 'verify' | 'verified';
  readonly verifiedFactorId?: string;
}

const INITIAL: MfaActionState = {};

export function MfaForm({ mode, verifiedFactorId }: Props) {
  const [enrollState, enrollAction, enrolling] = useActionState(startTotpEnrollment, INITIAL);
  const [verifyState, verifyAction, verifying] = useActionState(verifyTotpCode, INITIAL);

  if (mode === 'verified') {
    return (
      <div className="explain-body">
        <p role="status" className="notice">
          Multi-factor authentication is active (assurance level AAL2).
        </p>
        <p>
          <Link className="btn" href="/">
            Continue to dashboard
          </Link>
        </p>
      </div>
    );
  }

  const activeFactorId = mode === 'verify' ? verifiedFactorId : enrollState.enrollment?.factorId;
  const errorMessage = verifyState.error ?? enrollState.error;

  return (
    <div className="explain-body">
      {errorMessage && (
        <p role="alert" className="notice">
          {errorMessage}
        </p>
      )}

      {mode === 'enroll' && !enrollState.enrollment && (
        <form action={enrollAction}>
          <p className="hint">
            Your organization requires an authenticator app before accessing inventory or approvals.
          </p>
          <button className="btn" type="submit" disabled={enrolling}>
            {enrolling ? 'Preparing authenticator…' : 'Set up authenticator app'}
          </button>
        </form>
      )}

      {mode === 'enroll' && enrollState.enrollment && (
        <div className="explain-body">
          <p>Scan this QR code with your authenticator app, or enter the setup key manually:</p>
          {/* Validated SVG data URI from Supabase TOTP enrollment; rendered as image, never raw HTML. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={enrollState.enrollment.qrCodeDataUri}
            alt="QR code for MedSentinel authenticator setup"
            width={180}
            height={180}
          />
          <p>
            Manual setup key: <code>{enrollState.enrollment.secret}</code>
          </p>
        </div>
      )}

      {activeFactorId && (
        <form action={verifyAction}>
          <input type="hidden" name="factorId" value={activeFactorId} />
          <div className="field">
            <label htmlFor="totp-code">6-digit authenticator code</label>
            <input
              id="totp-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
            />
          </div>
          <button className="btn" type="submit" disabled={verifying}>
            {verifying ? 'Verifying…' : 'Verify and continue'}
          </button>
        </form>
      )}
    </div>
  );
}
