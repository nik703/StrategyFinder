/**
 * App shell: the header and three pages around one setup (markets, dates, money and strategy).
 * "Backtest" tests it, "Optimise" tunes it and tests it on unseen prices, "My strategies" keeps and
 * compares strategies. The pages stay mounted, so results and a running optimisation survive
 * switching between them.
 */

import { Activity } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import BacktestPage from './BacktestPage';
import BackToTop from './components/BackToTop';
import { useStrategies } from './hooks/useStrategies';
import type { CompletedRun } from './lib/backtestRun';
import { defaultSetup, presetStart, type BacktestSetup } from './lib/backtestSetup';
import { sameTest } from './lib/sameTest';
import OptimisePage, { type TunedResult } from './OptimisePage';
import StrategiesPage from './StrategiesPage';
import type { Strategy } from './types/strategy';

type Page = 'backtest' | 'optimise' | 'strategies';

export default function App(): JSX.Element {
  const [page, setPage] = useState<Page>('backtest');
  const [setup, setSetup] = useState<BacktestSetup>(() => defaultSetup());
  const [run, setRun] = useState<CompletedRun | null>(null);
  const [tuned, setTuned] = useState<TunedResult | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const library = useStrategies();
  const saved = library.items.find((item) => item.id === savedId) ?? null;

  const change = useCallback((patch: Partial<BacktestSetup>) => {
    setSetup((current) => {
      const next = { ...current, ...patch };
      // Another market or timeframe may not reach back as far: move the start to the first day it has.
      if (patch.interval || patch.symbols) {
        const earliest = presetStart(next, null, Date.now());
        if (next.from < earliest) next.from = earliest;
      }
      return next;
    });
  }, []);
  /** Open a page at its top. */
  const [visit, setVisit] = useState(0);
  const go = (next: Page): void => {
    setPage(next);
    setVisit((count) => count + 1);
  };
  useEffect(() => {
    if (visit > 0) window.scrollTo({ top: 0 });
  }, [visit]);
  const use = (strategy: Strategy): void => {
    change({ strategy });
    go('backtest');
  };

  return (
    <TooltipProvider delayDuration={200}>
      <Tabs value={page} onValueChange={(next) => setPage(next as Page)} className="mx-auto min-h-screen max-w-[1680px] gap-4 px-4 pb-5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 pt-3">
          <div className="flex items-center gap-2.5">
            <div className="grid size-9 place-items-center rounded-lg border border-primary/40 bg-primary/15 text-primary">
              <Activity className="size-[18px]" />
            </div>
            <h1 className="text-base font-semibold text-foreground">StrategyFinder</h1>
          </div>
          <TabsList className="group-data-horizontal/tabs:h-10">
            <TabsTrigger value="backtest" className="px-3 sm:px-4">
              Backtest
            </TabsTrigger>
            <TabsTrigger value="optimise" className="px-3 sm:px-4">
              Optimise
            </TabsTrigger>
            <TabsTrigger value="strategies" className="px-3 sm:px-4">
              My strategies
            </TabsTrigger>
          </TabsList>
        </header>

        <TabsContent value="backtest" forceMount className="data-[state=inactive]:hidden">
          <BacktestPage
            setup={setup}
            onChange={change}
            run={run}
            onRun={setRun}
            saved={saved}
            onSave={(name, asNew) => setSavedId(library.save(name, setup.strategy, asNew ? undefined : saved?.id).id)}
            stored={library.stored}
            walk={run && tuned && sameTest(run.setup, tuned.setup, tuned.ranges) ? tuned.walk : null}
            onOptimise={() => go('optimise')}
          />
        </TabsContent>
        <TabsContent value="optimise" forceMount className="data-[state=inactive]:hidden">
          <OptimisePage setup={setup} result={tuned} onResult={setTuned} onUse={use} />
        </TabsContent>
        <TabsContent value="strategies" forceMount className="data-[state=inactive]:hidden">
          <StrategiesPage
            library={library}
            setup={setup}
            onOpen={(item) => {
              setSavedId(item.id);
              use(item.strategy);
            }}
          />
        </TabsContent>
        <footer className="text-[11px] leading-relaxed text-muted-foreground">
          Results include fees and slippage. Past results do not guarantee future results, and nothing here is financial advice.
        </footer>
      </Tabs>
      <BackToTop />
    </TooltipProvider>
  );
}
