/** The user's saved strategies: open, rename, duplicate, delete and compare them. */

import { Copy, FolderOpen, Loader2, Pencil, Play, Trash2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import CompareChart, { type CompareLine } from '@/components/strategies/CompareChart';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { rulesFormula } from '@/engine/ruleCatalog';
import type { StrategyLibrary } from '@/hooks/useStrategies';
import { runSetup, type CompletedRun } from '@/lib/backtestRun';
import type { BacktestSetup } from '@/lib/backtestSetup';
import { fmtDate, fmtInt, fmtNum, fmtPct, toneClass } from '@/lib/format';
import { MAX_NAME, type SavedStrategy } from '@/lib/savedStrategies';
import { cn } from '@/lib/utils';
import type { Strategy } from '@/types/strategy';

/** One line colour each, kept apart from Buy & Hold's. */
const COLORS = ['chart-1', 'chart-4', 'chart-5', 'chart-3'];

const summary = ({ long, short }: Strategy): string =>
  [long && `Buy: ${rulesFormula(long.entry)}`, short && `Short: ${rulesFormula(short.entry)}`].filter(Boolean).join('. ');

interface Comparison {
  setup: BacktestSetup;
  runs: { name: string; run: CompletedRun }[];
  lines: CompareLine[];
}

export default function StrategiesPage({ library, setup, onOpen }: { library: StrategyLibrary; setup: BacktestSetup; onOpen: (item: SavedStrategy) => void }): JSX.Element {
  const { items, save, remove } = library;
  const [picked, setPicked] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<{ item: SavedStrategy; name: string } | null>(null);
  const [deleting, setDeleting] = useState<SavedStrategy | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const chosen = items.filter((item) => picked.includes(item.id));

  const compare = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    setComparison(null);
    try {
      const runs: Comparison['runs'] = [];
      for (const item of chosen) runs.push({ name: item.name, run: await runSetup({ ...setup, strategy: item.strategy }) });
      const lines = runs.map(({ name, run }, i): CompareLine => ({ name, token: COLORS[i], time: run.report.time, values: run.report.equity }));
      const { time, benchmarkEquity } = runs[0].run.report;
      setComparison({ setup, runs, lines: [...lines, { name: 'Buy & Hold', token: 'bench', time, values: benchmarkEquity }] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The comparison failed.');
    } finally {
      setLoading(false);
    }
  };
  const rename = (): void => {
    if (renaming && renaming.name.trim()) save(renaming.name, renaming.item.strategy, renaming.item.id);
    setRenaming(null);
  };

  return (
    <div className="space-y-4">
      <Card className="gap-4">
        <CardHeader>
          <CardTitle>My strategies</CardTitle>
          <CardDescription>Saved in this browser only. Clearing its data removes them.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {items.length === 0 && <p className="text-sm text-muted-foreground">Nothing saved yet. Name a strategy on the Backtest page and press Save.</p>}
          {items.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 pb-3 last:border-0">
              <Checkbox
                checked={picked.includes(item.id)}
                disabled={loading || (!picked.includes(item.id) && chosen.length >= COLORS.length)}
                onCheckedChange={(on) => setPicked(on === true ? [...chosen.map((entry) => entry.id), item.id] : picked.filter((id) => id !== item.id))}
                aria-label={`Compare ${item.name}`}
              />
              <div className="min-w-0 flex-1 basis-[200px]">
                <div className="font-medium break-words">{item.name}</div>
                <p className="num text-xs break-words text-muted-foreground">
                  {summary(item.strategy)}. Saved {fmtDate(item.updatedAt)}
                </p>
              </div>
              <div className="flex gap-1">
                <Button variant="outline" size="sm" onClick={() => onOpen(item)}>
                  <FolderOpen /> Open
                </Button>
                <Button variant="ghost" size="icon-sm" onClick={() => setRenaming({ item, name: item.name })} aria-label={`Rename ${item.name}`} title="Rename">
                  <Pencil />
                </Button>
                <Button variant="ghost" size="icon-sm" onClick={() => save(item.name, item.strategy)} aria-label={`Duplicate ${item.name}`} title="Duplicate">
                  <Copy />
                </Button>
                <Button variant="ghost" size="icon-sm" onClick={() => setDeleting(item)} aria-label={`Delete ${item.name}`} title="Delete">
                  <Trash2 />
                </Button>
              </div>
            </div>
          ))}
          {items.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button onClick={() => void compare()} disabled={loading || chosen.length < 2}>
                {loading ? <Loader2 className="animate-spin" /> : <Play className="fill-current" />} Compare
              </Button>
              <span className="text-sm text-muted-foreground">
                {chosen.length < 2 ? `Tick two to ${COLORS.length} strategies. ` : ''}Uses the Backtest page&apos;s markets and dates: {setup.symbols.join(', ')}, {setup.interval}, {setup.from} to {setup.to}.
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      {error && (
        <Alert variant="destructive" className="border-down/40 bg-down/10">
          <TriangleAlert />
          <AlertDescription className="text-current">{error}</AlertDescription>
        </Alert>
      )}
      {comparison && (
        <Card className="gap-3">
          <CardHeader>
            <CardTitle className="text-sm">Side by side</CardTitle>
            <CardDescription>
              {comparison.setup.symbols.join(', ')}, {comparison.setup.interval}, {comparison.setup.from} to {comparison.setup.to}, {comparison.runs[0].run.source}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Table className="num text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead className="h-8">Strategy</TableHead>
                  {['Return', 'Per year', 'Max drawdown', 'Sharpe', 'Win rate', 'Profit factor', 'Trades'].map((title) => (
                    <TableHead key={title} className="h-8 text-right">
                      {title}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...comparison.runs.map(({ name, run }) => ({ name, metrics: run.report.metrics })), { name: 'Buy & Hold', metrics: comparison.runs[0].run.report.benchmark }].map(({ name, metrics }, i) => {
                  const hold = i === comparison.runs.length;
                  return (
                    <TableRow key={name}>
                      <TableCell className="py-1.5 font-medium">{name}</TableCell>
                      <TableCell className={cn('py-1.5 text-right', toneClass(metrics.roi))}>{fmtPct(metrics.roi, true)}</TableCell>
                      <TableCell className="py-1.5 text-right">{fmtPct(metrics.cagr, true)}</TableCell>
                      <TableCell className="py-1.5 text-right">{fmtPct(-metrics.maxDrawdown)}</TableCell>
                      <TableCell className="py-1.5 text-right">{fmtNum(metrics.sharpe)}</TableCell>
                      <TableCell className="py-1.5 text-right">{hold || metrics.trades === 0 ? '–' : fmtPct(metrics.winRate)}</TableCell>
                      <TableCell className="py-1.5 text-right">{hold || metrics.trades === 0 ? '–' : fmtNum(metrics.profitFactor)}</TableCell>
                      <TableCell className="py-1.5 text-right">{hold ? '–' : fmtInt(metrics.trades)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <CompareChart lines={comparison.lines} intraday={comparison.setup.interval !== '1d'} />
          </CardContent>
        </Card>
      )}

      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename strategy</DialogTitle>
            <DialogDescription>Choose a new name for this strategy.</DialogDescription>
          </DialogHeader>
          <Input
            value={renaming?.name ?? ''}
            maxLength={MAX_NAME}
            aria-label="Strategy name"
            onChange={(event) => setRenaming((current) => current && { ...current, name: event.target.value })}
            onKeyDown={(event) => event.key === 'Enter' && rename()}
          />
          <DialogFooter>
            <Button onClick={rename} disabled={!renaming?.name.trim()}>
              Rename
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleting?.name}?</DialogTitle>
            <DialogDescription>This cannot be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (deleting) remove(deleting.id);
                setDeleting(null);
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
