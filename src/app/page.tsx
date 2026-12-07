import { Dashboard } from '@/components/Dashboard';
import { analyseScenario } from '@/lib/analysis-service';
import { DEFAULT_QUERY, parseQuery } from '@/lib/schemas';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const parsed = parseQuery(await searchParams);
  const query = parsed.success ? parsed.data : DEFAULT_QUERY;
  const { dataset, analysis } = analyseScenario(query);
  return (
    <Dashboard dataset={dataset} analysis={analysis} query={query} usedDefaults={!parsed.success} />
  );
}
