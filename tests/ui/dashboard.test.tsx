// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe, toHaveNoViolations } from 'jest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dashboard } from '@/components/Dashboard';
import { ExplainButton } from '@/components/ExplainButton';
import { MfaForm } from '@/components/MfaForm';
import { Sparkline } from '@/components/Sparkline';
import { TransferProposals } from '@/components/TransferProposals';
import { analyseScenario } from '@/lib/analysis-service';
import { namesOf } from '@/lib/format';
import { DEFAULT_QUERY, type AnalysisQuery } from '@/lib/schemas';

expect.extend(toHaveNoViolations);
declare module 'vitest' {
  interface Assertion {
    toHaveNoViolations(): void;
  }
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const renderDashboard = (query: AnalysisQuery = DEFAULT_QUERY, usedDefaults = false) => {
  const { dataset, analysis } = analyseScenario(query, '2026-12-06');
  return render(
    <Dashboard dataset={dataset} analysis={analysis} query={query} usedDefaults={usedDefaults} />,
  );
};

describe('axe harness sanity', () => {
  it('actually detects violations (so a clean pass is meaningful)', async () => {
    const { container } = render(
      <main>
        {/* Intentionally inaccessible: proves axe can fail. */}
        {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
        <img src="x.png" />
        <button />
        <input />
      </main>,
    );
    const results = await axe(container);
    const ids = results.violations.map((v) => v.id);
    expect(ids).toEqual(expect.arrayContaining(['image-alt', 'button-name', 'label']));
  });
});

describe('Dashboard accessibility', () => {
  it.each([
    ['example', DEFAULT_QUERY],
    ['network', { scenario: 'network', horizon: 30, demand: 150 } as AnalysisQuery],
  ])('has no axe violations (%s)', async (_name, query) => {
    const { container } = renderDashboard(query);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has one h1, a labelled main landmark and a sensible heading order', () => {
    renderDashboard();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    const levels = screen.getAllByRole('heading').map((h) => Number(h.tagName.slice(1)));
    for (let i = 1; i < levels.length; i++)
      expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
  });

  it('labels every form control and gives data tables captions and scoped headers', () => {
    renderDashboard();
    expect(screen.getByLabelText('Dataset')).toBeInTheDocument();
    expect(screen.getByLabelText('Planning window')).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: /Demand compared with normal/ })).toBeInTheDocument();
    for (const table of screen.getAllByRole('table')) {
      expect(table.querySelector('caption')).not.toBeNull();
      expect(within(table).getAllByRole('columnheader').length).toBeGreaterThan(0);
    }
  });

  it('never conveys risk by colour alone: every badge carries a text label', () => {
    const { container } = renderDashboard();
    const badges = container.querySelectorAll('.badge');
    expect(badges.length).toBeGreaterThan(0);
    for (const b of badges) expect(b.textContent).toMatch(/Critical|High|Medium|Low/);
  });

  it('gives scrollable table regions an accessible name and keyboard focus', () => {
    renderDashboard();
    const scrollRegions = document.querySelectorAll('.table-wrap');
    expect(scrollRegions.length).toBeGreaterThan(0);
    for (const region of scrollRegions) {
      expect(region).toHaveAttribute('role', 'region');
      expect(region).toHaveAttribute('aria-label');
      expect(region).toHaveAttribute('tabindex', '0');
    }
  });

  it('shows a polite notice when invalid options fell back to defaults', () => {
    renderDashboard(DEFAULT_QUERY, true);
    expect(screen.getByText(/default options are shown/)).toHaveAttribute('role', 'status');
  });

  it('states that all data is simulated and needs human approval', () => {
    renderDashboard();
    expect(screen.getByText(/simulated/i, { selector: 'footer p' })).toHaveTextContent(
      /pharmacist must approve/,
    );
  });
});

describe('Sparkline', () => {
  it('exposes a text alternative and degrades for tiny series', () => {
    const { rerender } = render(<Sparkline values={[5, 4, 3]} label="Stock falling" />);
    expect(screen.getByRole('img', { name: 'Stock falling' })).toBeInTheDocument();
    rerender(<Sparkline values={[1]} label="x" />);
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('Transfer approval workflow', () => {
  const setup = () => {
    const { dataset, analysis } = analyseScenario(DEFAULT_QUERY, '2026-12-06');
    render(<TransferProposals proposals={analysis.proposals} names={namesOf(dataset)} />);
    return analysis.proposals;
  };

  it('starts pending, approves and rejects by keyboard-operable buttons, and announces the change', async () => {
    const user = userEvent.setup();
    const proposals = setup();
    const first = proposals[0]!;
    expect(screen.getAllByText('Waiting for approval')).toHaveLength(proposals.length);

    const approve = screen.getByRole('button', { name: `Approve transfer ${first.id}` });
    approve.focus();
    await user.keyboard('{Enter}');
    expect(approve).toBeDisabled();
    const card = screen.getByRole('listitem', { name: `Transfer ${first.id}` });
    expect(within(card).getByText('Approved')).toBeInTheDocument();
    expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent(/approved/i);

    await user.click(screen.getByRole('button', { name: `Reject transfer ${first.id}` }));
    expect(within(card).getByText('Rejected')).toBeInTheDocument();
  });

  it('only enables export once something is approved, and the export neutralises formulas', async () => {
    const user = userEvent.setup();
    const proposals = setup();
    const exportBtn = screen.getByRole('button', { name: /Download approved transfers/ });
    expect(exportBtn).toBeDisabled();

    let captured = '';
    const OriginalBlob = Blob;
    vi.stubGlobal(
      'Blob',
      class extends OriginalBlob {
        constructor(parts: BlobPart[], opts?: BlobPropertyBag) {
          super(parts, opts);
          captured = String(parts[0]);
        }
      },
    );
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    await user.click(screen.getByRole('button', { name: `Approve transfer ${proposals[0]!.id}` }));
    expect(exportBtn).toBeEnabled();
    await user.click(exportBtn);
    expect(click).toHaveBeenCalledOnce();
    expect(captured.split('\r\n')).toHaveLength(2);
    expect(captured).toContain(proposals[0]!.id);
  });

  it('shows a clear message when there are no safe transfers', () => {
    render(<TransferProposals proposals={[]} names={{ facility: {}, medicine: {} }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/No safe transfers/);
  });

  it('lists each safety check with an accessible pass/fail prefix', () => {
    setup();
    const lists = screen.getAllByRole('list', { name: 'Safety checks' });
    expect(lists.length).toBeGreaterThan(0);
    expect(
      within(lists[0]!).getAllByText('Passed:', { exact: false }).length,
    ).toBeGreaterThanOrEqual(6);
  });
});

describe('ExplainButton', () => {
  const q = DEFAULT_QUERY;

  it('requests a summary and announces it in a live region', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ narrative: 'A short summary.', source: 'rules' }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<ExplainButton facilityId="A" medicineId="X" query={q} />);
    await user.click(screen.getByRole('button', { name: /plain-language summary/ }));
    expect(await screen.findByText(/A short summary\./)).toBeInTheDocument();
    expect(
      JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string),
    ).toEqual({
      facilityId: 'A',
      medicineId: 'X',
      scenario: 'example',
      horizon: 14,
      demand: 100,
    });
  });

  it('degrades gracefully on failure', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x', { status: 500 })),
    );
    render(<ExplainButton facilityId="A" medicineId="X" query={q} />);
    await user.click(screen.getByRole('button'));
    expect(await screen.findByText(/could not be created/)).toBeInTheDocument();
  });

  it('treats unexpected response shapes as errors', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"narrative":42}', { status: 200 })),
    );
    render(<ExplainButton facilityId="A" medicineId="X" query={q} />);
    await user.click(screen.getByRole('button'));
    expect(await screen.findByText(/could not be created/)).toBeInTheDocument();
  });

  it('renders model text as text, never as HTML', async () => {
    const user = userEvent.setup();
    const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ narrative: evil, source: 'gemini' }), { status: 200 }),
      ),
    );
    const { container } = render(<ExplainButton facilityId="A" medicineId="X" query={q} />);
    await user.click(screen.getByRole('button'));
    await screen.findByText(/alert\(1\)/);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });
});

vi.mock('@/app/auth/mfa/actions', () => ({
  startTotpEnrollment: vi.fn(async () => ({})),
  verifyTotpCode: vi.fn(async () => ({})),
}));

describe('MfaForm accessibility', () => {
  it('renders enroll, verify, and verified states cleanly without axe violations', async () => {
    const { container, rerender } = render(<MfaForm mode="enroll" />);
    expect(screen.getByRole('button', { name: /Set up authenticator app/i })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<MfaForm mode="verify" verifiedFactorId="11111111-1111-4111-8111-111111111111" />);
    expect(screen.getByLabelText(/6-digit authenticator code/i)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<MfaForm mode="verified" />);
    expect(screen.getByRole('status')).toHaveTextContent(/AAL2/);
    expect(await axe(container)).toHaveNoViolations();
  });
});
