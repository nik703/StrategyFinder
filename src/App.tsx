/**
 * App shell: the header and two pages. "Backtest" (the start page) tests one strategy the user
 * builds; "Find strategies" searches for strategies and runs the deeper robustness checks. The
 * finder is loaded on its first visit, and both pages stay mounted so a running search and the last
 * backtest survive switching between them.
 */

import { Activity, Loader2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import BacktestPage from './BacktestPage';
import BackToTop from './components/BackToTop';
import type { FinderRequest } from './FinderPage';
import type { RunConfig } from './lib/config';

const FinderPage = lazy(() => import('./FinderPage'));

type Page = 'backtest' | 'find';

export default function App(): JSX.Element {
  const [page, setPage] = useState<Page>('backtest');
  const [finderOpened, setFinderOpened] = useState(false);
  const [request, setRequest] = useState<FinderRequest | null>(null);

  const open = useCallback((next: Page) => {
    setPage(next);
    if (next === 'find') setFinderOpened(true);
  }, []);
  /** Hand the user's strategy to the finder page, where its robustness checks run. */
  const openChecks = useCallback(
    (config: RunConfig) => {
      setRequest((current) => ({ id: (current?.id ?? 0) + 1, config }));
      open('find');
      window.scrollTo({ top: 0 });
    },
    [open],
  );

  return (
    <TooltipProvider delayDuration={200}>
      <Tabs value={page} onValueChange={(next) => open(next as Page)} className="mx-auto min-h-screen max-w-[1680px] gap-4 px-4 pb-5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 pt-3">
          <div className="flex items-center gap-2.5">
            <div className="grid size-9 place-items-center rounded-lg border border-primary/40 bg-primary/15 text-primary">
              <Activity className="size-[18px]" />
            </div>
            <h1 className="text-base font-semibold text-foreground">StrategyFinder</h1>
          </div>
          <TabsList className="group-data-horizontal/tabs:h-10">
            <TabsTrigger value="backtest" className="px-4">
              Backtest
            </TabsTrigger>
            <TabsTrigger value="find" className="px-4">
              Find strategies
            </TabsTrigger>
          </TabsList>
        </header>

        <TabsContent value="backtest" forceMount className="data-[state=inactive]:hidden">
          <BacktestPage onOpenChecks={openChecks} />
        </TabsContent>
        <TabsContent value="find" forceMount className="data-[state=inactive]:hidden">
          {finderOpened && (
            <Suspense
              fallback={
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Loading…
                </p>
              }
            >
              <FinderPage request={request} />
            </Suspense>
          )}
        </TabsContent>
      </Tabs>
      <BackToTop />
    </TooltipProvider>
  );
}
