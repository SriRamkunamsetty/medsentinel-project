import Link from 'next/link';
import type { AnalysisResult } from '@/domain/analysis';
import type { Dataset } from '@/domain/types';
import { namesOf } from '@/lib/format';
import type { AnalysisQuery } from '@/lib/schemas';
import { signOut } from '@/app/login/actions';
import { ExpiryTable } from './ExpiryTable';
import { Explanations } from './Explanations';
import { ProcurementTable } from './ProcurementTable';
import { RiskTable } from './RiskTable';
import { ScenarioForm } from './ScenarioForm';
import { SummaryCards } from './SummaryCards';
import { TransferProposals } from './TransferProposals';

interface DashboardProps {
  readonly dataset: Dataset;
  readonly analysis: AnalysisResult;
  readonly query: AnalysisQuery;
  readonly usedDefaults: boolean;
  readonly authenticated?: boolean;
}

export function Dashboard({
  dataset,
  analysis,
  query,
  usedDefaults,
  authenticated = false,
}: DashboardProps) {
  const names = namesOf(dataset);
  return (
    <>
      <header className="site-header">
        <h1>MedSentinel</h1>
        <p>
          Spot medicine shortages and expiring stock before they happen, and move or buy stock in
          time. Built for pharmacists and district health managers.
        </p>
        {authenticated && (
          <nav aria-label="Account controls" className="btn-row">
            <Link className="btn btn--secondary" href="/auth/mfa">
              MFA security (AAL2)
            </Link>
            <form action={signOut}>
              <button className="btn btn--secondary" type="submit">
                Sign out
              </button>
            </form>
          </nav>
        )}
      </header>
      <main id="main" tabIndex={-1}>
        {usedDefaults && (
          <p className="notice" role="status">
            Some options in the address were not valid, so the default options are shown.
          </p>
        )}
        <ScenarioForm query={query} />
        <SummaryCards summary={analysis.summary} asOf={analysis.asOf} />
        <RiskTable risks={analysis.risks} names={names} />
        <TransferProposals proposals={analysis.proposals} names={names} />
        <ExpiryTable expiry={analysis.expiry} names={names} />
        <ProcurementTable lines={analysis.procurement} names={names} />
        <Explanations explanations={analysis.explanations} names={names} query={query} />
      </main>
      <footer className="site-footer">
        <p className="hint">
          All inventory, consumption and facility data here is simulated. Forecasts are decision
          support: a qualified pharmacist must approve every transfer and purchase. Automated
          execution remains disabled until external review.
        </p>
      </footer>
    </>
  );
}
