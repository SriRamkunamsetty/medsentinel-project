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
) => ({
  auth: {
    getClaims: vi.fn(
      async (): Promise<{
        data: { claims: Record<string, unknown> | null } | null;
        error: Error | null;
      }> => ({ data: { claims }, error }),
    ),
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
    const client = authenticatedClient({ sub: 'user-123' });
    mocks.createSupabaseServerClient.mockResolvedValue(client);
    await expect(getAuthenticatedUser()).resolves.toEqual({ id: 'user-123' });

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

    mocks.createSupabaseServerClient.mockResolvedValue(authenticatedClient({ sub: 'user-123' }));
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

    client.auth.exchangeCodeForSession.mockResolvedValueOnce({ error: null });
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

    mocks.createSupabaseServerClient.mockResolvedValue(authenticatedClient({ sub: 'user-123' }));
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
