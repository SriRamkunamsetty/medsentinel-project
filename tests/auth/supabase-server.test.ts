import { beforeEach, describe, expect, it, vi } from 'vitest';

type TestCookie = { readonly name: string; readonly value: string; readonly options?: unknown };
type TestOptions = {
  readonly cookies: {
    getAll: () => readonly { readonly name: string; readonly value: string }[];
    setAll: (cookies: readonly TestCookie[]) => void;
  };
};
type ServerClientMock = (url: string, key: string, options: TestOptions) => undefined;

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn<ServerClientMock>(() => undefined),
  cookies: vi.fn(),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: mocks.createServerClient,
}));

vi.mock('next/headers', () => ({
  cookies: mocks.cookies,
}));

import { createSupabaseServerClient } from '@/lib/supabase/server';

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
});

function capturedOptions(): TestOptions {
  const options = mocks.createServerClient.mock.calls[0]?.[2];
  if (!options) throw new Error('Supabase client options were not captured.');
  return options;
}

describe('Supabase server client', () => {
  it('fails explicitly when project configuration is missing', async () => {
    await expect(createSupabaseServerClient()).rejects.toThrow(
      'Supabase authentication is not configured.',
    );
    expect(mocks.cookies).not.toHaveBeenCalled();
  });

  it('reads and writes auth cookies using the request cookie store', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable-key');
    const cookieStore = {
      getAll: () => [{ name: 'sb-token', value: 'old-token' }],
      set: vi.fn(),
    };
    mocks.cookies.mockResolvedValue(cookieStore);

    await createSupabaseServerClient();
    const options = capturedOptions();
    expect(options.cookies.getAll()).toEqual([{ name: 'sb-token', value: 'old-token' }]);
    options.cookies.setAll([{ name: 'sb-token', value: 'new-token', options: { path: '/' } }]);
    expect(cookieStore.set).toHaveBeenCalledWith('sb-token', 'new-token', { path: '/' });
  });

  it('tolerates the expected read-only cookie store used by Server Components', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable-key');
    mocks.cookies.mockResolvedValue({
      getAll: () => [],
      set: () => {
        throw new Error('cookies can only be modified in a Server Action or Route Handler');
      },
    });

    await createSupabaseServerClient();
    const options = capturedOptions();
    expect(() => options.cookies.setAll([{ name: 'sb-token', value: 'new-token' }])).not.toThrow();
  });
});
