import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  redirect: vi.fn((url: string): never => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: mocks.createSupabaseServerClient,
}));

vi.mock('next/navigation', () => ({
  redirect: mocks.redirect,
}));

import { GET as authCallback } from '@/app/auth/callback/route';
import { startTotpEnrollment, verifyTotpCode } from '@/app/auth/mfa/actions';
import MfaPage from '@/app/auth/mfa/page';
import { sendSignInLink, signOut } from '@/app/login/actions';
import LoginPage from '@/app/login/page';
import HomePage from '@/app/page';
import {
  getAuthenticatedUser,
  isAuthenticationRequired,
  requireAuthenticatedRequest,
} from '@/lib/auth';

const authenticatedClient = (
  claims: Record<string, unknown> | null,
  error: Error | null = null,
  aal: { currentLevel: 'aal1' | 'aal2'; nextLevel: 'aal1' | 'aal2' } = {
    currentLevel: claims?.aal === 'aal2' ? 'aal2' : 'aal1',
    nextLevel: claims?.aal === 'aal2' ? 'aal2' : 'aal1',
  },
) => ({
  auth: {
    getClaims: vi.fn(
      async (): Promise<{
        data: { claims: Record<string, unknown> | null } | null;
        error: Error | null;
      }> => ({ data: { claims }, error }),
    ),
    mfa: {
      getAuthenticatorAssuranceLevel: vi.fn(async () => ({
        data: {
          currentLevel: aal.currentLevel,
          nextLevel: aal.nextLevel,
          currentAuthenticationMethods: [],
        },
        error: null,
      })),
      listFactors: vi.fn(async () => ({
        data: { all: [], totp: [], phone: [], webauthn: [] },
        error: null,
      })),
      enroll: vi.fn(async () => ({
        data: {
          id: '11111111-1111-4111-8111-111111111111',
          type: 'totp',
          totp: {
            qr_code: 'data:image/svg+xml;utf-8,<svg></svg>',
            secret: 'ABCDEF123456',
            uri: 'otpauth://totp/MedSentinel?secret=ABCDEF123456',
          },
        },
        error: null,
      })),
      challengeAndVerify: vi.fn(async () => ({ data: { access_token: 't' }, error: null })),
      unenroll: vi.fn(async () => ({ data: { id: 'f1' }, error: null })),
    },
    signInWithOtp: vi.fn(async (): Promise<{ error: Error | null }> => ({ error: null })),
    signOut: vi.fn(async (): Promise<{ error: Error | null }> => ({ error: null })),
    exchangeCodeForSession: vi.fn(async (): Promise<{ error: Error | null }> => ({ error: null })),
  },
});

const setSupabaseEnv = () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable-key');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://medsentinel.example');
};

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  delete process.env.NEXT_PUBLIC_SITE_URL;
  mocks.redirect.mockImplementation((url: string): never => {
    throw new Error(`redirect:${url}`);
  });
});

describe('authentication guards', () => {
  it('requires authentication in production and supports local opt-in', () => {
    expect(isAuthenticationRequired()).toBe(false);
    vi.stubEnv('SUPABASE_AUTH_REQUIRED', 'true');
    expect(isAuthenticationRequired()).toBe(true);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SUPABASE_AUTH_REQUIRED', 'false');
    expect(isAuthenticationRequired()).toBe(true);
  });

  it('returns a verified subject and rejects missing or invalid claims', async () => {
    setSupabaseEnv();
    const client = authenticatedClient({ sub: 'user-123', aal: 'aal2' });
    mocks.createSupabaseServerClient.mockResolvedValue(client);
    await expect(getAuthenticatedUser()).resolves.toEqual({
      id: 'user-123',
      aal: 'aal2',
      mfaStatus: 'verified',
    });

    client.auth.getClaims.mockResolvedValueOnce({
      data: { claims: { sub: 'user-123', aal: 'aal1' } },
      error: null,
    });
    client.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce({
      data: { currentLevel: 'aal1', nextLevel: 'aal2', currentAuthenticationMethods: [] },
      error: null,
    });
    await expect(getAuthenticatedUser()).resolves.toEqual({
      id: 'user-123',
      aal: 'aal1',
      mfaStatus: 'verify_required',
    });

    client.auth.getClaims.mockResolvedValueOnce({ data: { claims: {} }, error: null });
    await expect(getAuthenticatedUser()).resolves.toBeNull();

    client.auth.getClaims.mockResolvedValueOnce({
      data: { claims: { sub: 'user-123' } },
      error: new Error('invalid token'),
    });
    await expect(getAuthenticatedUser()).resolves.toBeNull();
  });

  it('allows public demo mode, but fails closed when production auth is missing or absent', async () => {
    await expect(requireAuthenticatedRequest()).resolves.toBeNull();

    vi.stubEnv('NODE_ENV', 'production');
    const unconfigured = await requireAuthenticatedRequest();
    expect(unconfigured?.status).toBe(503);

    setSupabaseEnv();
    mocks.createSupabaseServerClient.mockResolvedValue(authenticatedClient(null));
    const anonymous = await requireAuthenticatedRequest();
    expect(anonymous?.status).toBe(401);

    mocks.createSupabaseServerClient.mockResolvedValue(
      authenticatedClient({ sub: 'user-123', aal: 'aal1' }),
    );
    const aal1 = await requireAuthenticatedRequest();
    expect(aal1?.status).toBe(403);

    mocks.createSupabaseServerClient.mockResolvedValue(
      authenticatedClient({ sub: 'user-123', aal: 'aal2' }),
    );
    await expect(requireAuthenticatedRequest()).resolves.toBeNull();
  });
});

describe('invitation-only sign-in actions', () => {
  it('validates email and reports missing provider configuration', async () => {
    await expect(sendSignInLink(new FormData())).rejects.toThrow('redirect:/login?status=invalid');

    const form = new FormData();
    form.set('email', 'staff@example.org');
    await expect(sendSignInLink(form)).rejects.toThrow('redirect:/login?status=setup');
  });

  it('sends a sign-in link only to an existing account', async () => {
    setSupabaseEnv();
    const client = authenticatedClient(null);
    mocks.createSupabaseServerClient.mockResolvedValue(client);
    const form = new FormData();
    form.set('email', 'staff@example.org');

    await expect(sendSignInLink(form)).rejects.toThrow('redirect:/login?status=sent');
    expect(client.auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'staff@example.org',
      options: {
        shouldCreateUser: false,
        emailRedirectTo: 'https://medsentinel.example/auth/callback',
      },
    });
  });

  it('uses a generic error and supports sign-out', async () => {
    await expect(signOut()).rejects.toThrow('redirect:/login?status=setup');

    setSupabaseEnv();
    const client = authenticatedClient(null);
    client.auth.signInWithOtp.mockResolvedValueOnce({ error: new Error('email provider failed') });
    mocks.createSupabaseServerClient.mockResolvedValue(client);
    const form = new FormData();
    form.set('email', 'staff@example.org');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(sendSignInLink(form)).rejects.toThrow('redirect:/login?status=unavailable');
    expect(warn).toHaveBeenCalled();

    client.auth.signOut.mockResolvedValueOnce({ error: null });
    await expect(signOut()).rejects.toThrow('redirect:/login');

    client.auth.signOut.mockResolvedValueOnce({ error: new Error('signout failed') });
    await expect(signOut()).rejects.toThrow('Could not sign out');
  });
});

describe('auth callback and guarded home page', () => {
  it('handles missing configuration, missing code, exchange failure, and success', async () => {
    const { NextRequest } = await import('next/server');

    const setup = await authCallback(new NextRequest('https://medsentinel.example/auth/callback'));
    expect(setup.headers.get('location')).toContain('/login?status=setup');

    setSupabaseEnv();
    const noCode = await authCallback(new NextRequest('https://medsentinel.example/auth/callback'));
    expect(noCode.headers.get('location')).toBe(
      'https://medsentinel.example/login?status=unavailable',
    );

    const client = authenticatedClient(null);
    client.auth.exchangeCodeForSession.mockResolvedValueOnce({
      error: new Error('invalid callback code'),
    });
    mocks.createSupabaseServerClient.mockResolvedValue(client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const invalid = await authCallback(
      new NextRequest('https://medsentinel.example/auth/callback?code=bad'),
    );
    expect(invalid.headers.get('location')).toBe(
      'https://medsentinel.example/login?status=unavailable',
    );

    const mfaClient = authenticatedClient({ sub: 'user-123', aal: 'aal1' });
    mocks.createSupabaseServerClient.mockResolvedValue(mfaClient);
    const mfaRedirect = await authCallback(
      new NextRequest('https://medsentinel.example/auth/callback?code=valid'),
    );
    expect(mfaRedirect.headers.get('location')).toBe('https://medsentinel.example/auth/mfa');

    const verifiedClient = authenticatedClient({ sub: 'user-123', aal: 'aal2' });
    mocks.createSupabaseServerClient.mockResolvedValue(verifiedClient);
    const success = await authCallback(
      new NextRequest('https://medsentinel.example/auth/callback?code=valid'),
    );
    expect(success.headers.get('location')).toBe('https://medsentinel.example/');
    expect(warn).toHaveBeenCalled();
  });

  it('redirects production visitors until auth is configured and verified', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(HomePage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'redirect:/login?status=setup',
    );

    setSupabaseEnv();
    mocks.createSupabaseServerClient.mockResolvedValue(authenticatedClient(null));
    await expect(HomePage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'redirect:/login',
    );

    mocks.createSupabaseServerClient.mockResolvedValue(
      authenticatedClient({ sub: 'user-123', aal: 'aal1' }),
    );
    await expect(HomePage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'redirect:/auth/mfa',
    );

    mocks.createSupabaseServerClient.mockResolvedValue(
      authenticatedClient({ sub: 'user-123', aal: 'aal2' }),
    );
    const page = await HomePage({ searchParams: Promise.resolve({}) });
    expect(page.props.authenticated).toBe(true);
  });
});

describe('login page notices', () => {
  it('renders the invitation-only sign-in page and valid status messages', async () => {
    const page = await LoginPage({ searchParams: Promise.resolve({ status: 'sent' }) });
    expect(page.props.children.props.children).toBeDefined();
    await expect(
      LoginPage({ searchParams: Promise.resolve({ status: 'setup' }) }),
    ).resolves.toBeDefined();
    await expect(LoginPage({ searchParams: Promise.resolve({}) })).resolves.toBeDefined();
  });
});

describe('MFA enrollment and verification', () => {
  it('enrolls a TOTP factor, cleans stale unverified factors, and verifies 6-digit codes', async () => {
    await expect(startTotpEnrollment()).rejects.toThrow('redirect:/login?status=setup');

    setSupabaseEnv();
    const client = authenticatedClient({ sub: 'user-123', aal: 'aal1' });
    client.auth.mfa.listFactors.mockResolvedValueOnce({
      data: {
        all: [{ id: 'stale-1', factor_type: 'totp', status: 'unverified' }] as never,
        totp: [],
        phone: [],
        webauthn: [],
      },
      error: null,
    });
    mocks.createSupabaseServerClient.mockResolvedValue(client);

    const enrolled = await startTotpEnrollment();
    expect(client.auth.mfa.unenroll).toHaveBeenCalledWith({ factorId: 'stale-1' });
    expect(enrolled.enrollment?.factorId).toBe('11111111-1111-4111-8111-111111111111');
    expect(enrolled.enrollment?.qrCodeDataUri).toMatch(/^data:image\/svg\+xml/);

    client.auth.mfa.enroll.mockResolvedValueOnce({
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        type: 'totp',
        totp: { qr_code: 'javascript:alert(1)', secret: 'S', uri: 'otpauth://totp/x' },
      },
      error: null,
    });
    const unsafeQr = await startTotpEnrollment();
    expect(unsafeQr.error).toMatch(/rejected/);

    const missingFactor = new FormData();
    missingFactor.set('code', '123456');
    expect((await verifyTotpCode({}, missingFactor)).error).toMatch(/Start authenticator setup/);

    const badCode = new FormData();
    badCode.set('factorId', '11111111-1111-4111-8111-111111111111');
    badCode.set('code', '12ab');
    const invalidResult = await verifyTotpCode({}, badCode);
    expect(invalidResult.error).toMatch(/6-digit/);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    client.auth.mfa.challengeAndVerify.mockResolvedValueOnce({
      data: null as never,
      error: new Error('invalid code') as never,
    });
    const goodCode = new FormData();
    goodCode.set('factorId', '11111111-1111-4111-8111-111111111111');
    goodCode.set('code', '123456');
    const failedVerify = await verifyTotpCode({}, goodCode);
    expect(failedVerify.error).toMatch(/not accepted/);
    expect(warn).toHaveBeenCalled();

    await expect(verifyTotpCode({}, goodCode)).rejects.toThrow('redirect:/');
  });

  it('renders MfaPage in enroll, verify, and verified modes', async () => {
    await expect(MfaPage()).rejects.toThrow('redirect:/login?status=setup');

    setSupabaseEnv();
    const client = authenticatedClient({ sub: 'user-123', aal: 'aal1' });
    mocks.createSupabaseServerClient.mockResolvedValue(client);
    await expect(MfaPage()).resolves.toBeDefined();

    client.auth.mfa.listFactors.mockResolvedValueOnce({
      data: {
        all: [],
        totp: [{ id: 'f-verified', status: 'verified' }] as never,
        phone: [],
        webauthn: [],
      },
      error: null,
    });
    await expect(MfaPage()).resolves.toBeDefined();

    const verifiedClient = authenticatedClient({ sub: 'user-123', aal: 'aal2' });
    mocks.createSupabaseServerClient.mockResolvedValue(verifiedClient);
    await expect(MfaPage()).resolves.toBeDefined();
  });
});
