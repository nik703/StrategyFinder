/** Whether a prop firm account trading this strategy would have been breached, and how that depends on the risk. */

import { CircleCheck, CircleX, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { firstBreach, survival, type PropRules, type RiskLevel, type SurvivalRate } from '@/engine/propFirm';
import type { CompletedRun } from '@/lib/backtestRun';
import { fmtDate, fmtDateTime, fmtInt, fmtPct, fmtUsd, toneClass } from '@/lib/format';
import { startRisks } from '@/lib/strategyJobs';
import { cn } from '@/lib/utils';

const HORIZONS = [30, 90];
const RISKS = [0.25, 0.5, 1, 1.5, 2, 3];
/** Horizon of the risk table, in days. */
const RISK_DAYS = 90;

function rateText({ days, starts, breachedPct, dailyPct, medianReturn }: SurvivalRate): string {
  if (starts === 0) return `The test is shorter than ${days} days, so there is nothing to count.`;
  const breached = breachedPct === 0 ? 'none was breached' : `${fmtPct(breachedPct)} were breached (${fmtPct(dailyPct)} by the daily limit)`;
  return `Of ${fmtInt(starts)} accounts, ${breached}.${medianReturn === null ? '' : ` Middle result${breachedPct === 0 ? '' : ' of the others'}: ${fmtPct(medianReturn, true)}.`}`;
}

export default function PropFirmCard({ run, rules }: { run: CompletedRun; rules: PropRules }): JSX.Element {
  const { report, setup } = run;
  const { capital, strategy } = setup;
  const compounding = setup.sizingMode !== 'fixed';
  const breach = useMemo(() => firstBreach(report, capital, rules, 0, report.time.length, compounding), [report, capital, rules, compounding]);
  const rates = useMemo(() => HORIZONS.map((days) => survival(report, capital, rules, days, compounding)), [report, capital, rules, compounding]);
  const [levels, setLevels] = useState<{ run: CompletedRun; results: RiskLevel[] } | null>(null);
  const [failed, setFailed] = useState(false);
  // Risk per trade is the loss at the stop, so without one there is nothing to vary.
  const hasStop = strategy.stop !== null || strategy.trailing !== null;

  useEffect(() => {
    if (!hasStop) return undefined;
    setFailed(false);
    const job = startRisks(run.assets, strategy, { ...run.window, maxPositions: run.maxPositions }, { rules, risks: RISKS, days: RISK_DAYS });
    job.result.then((results) => setLevels({ run, results })).catch(() => setFailed(true));
    return job.cancel;
  }, [run, rules, strategy, hasStop]);

  const Icon = breach ? CircleX : CircleCheck;
  const intraday = setup.interval !== '1d';
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className={cn('flex items-center gap-2 text-base', breach ? 'text-down' : 'text-up')}>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          {breach ? `Breached on ${intraday ? fmtDateTime(breach.time) : fmtDate(breach.time)}` : 'Not breached in this test'}
        </CardTitle>
        <CardDescription>
          {fmtUsd(capital)} account. Daily limit {rules.dailyPct}% of the value at 00:00 UTC, max limit {rules.maxPct}% of the {rules.trailing ? 'highest value' : 'starting balance'}. Open trades count.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm text-secondary-foreground">
        {breach && (
          <p>
            The {breach.limit === 'daily' ? 'daily' : 'max'} limit was hit first: the worst price of that candle meant a loss of {fmtPct(breach.lossPct)}. The account would have ended there. Everything below shows the strategy as if it had kept trading.
          </p>
        )}
        <div>
          <h3 className="font-medium text-foreground">If you had started on any day of the test</h3>
          <ul className="mt-1 space-y-1">
            {rates.map((rate) => (
              <li key={rate.days}>
                <span className="font-medium text-foreground">Within {rate.days} days:</span> {rateText(rate)}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="font-medium text-foreground">How much to risk per trade</h3>
          {!hasStop && <p className="mt-1">Add a stop to the strategy to compare risks per trade.</p>}
          {hasStop && failed && <p className="mt-1">This comparison could not be calculated.</p>}
          {hasStop && !failed && levels?.run !== run && (
            <p className="mt-1 flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-3 animate-spin" /> Calculating…
            </p>
          )}
          {hasStop && levels?.run === run && (
            <>
              <Table className="num mt-1 max-w-3xl text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead className="h-8">Risk</TableHead>
                    <TableHead className="h-8 text-right">Breached in {RISK_DAYS} days</TableHead>
                    <TableHead className="h-8 text-right">Middle result</TableHead>
                    <TableHead className="h-8 text-right">Whole test</TableHead>
                    <TableHead className="h-8 text-right">Max drawdown</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {levels.results.map(({ riskPct, survival: rate, roi, maxDrawdown }) => (
                    <TableRow key={riskPct} className={cn(setup.sizingMode !== 'full' && setup.riskPct === riskPct && 'bg-primary/10')}>
                      <TableCell className="py-1.5 font-medium">{riskPct}%</TableCell>
                      <TableCell className={cn('py-1.5 text-right', rate.breachedPct > 0 && 'text-down')}>{rate.starts > 0 ? fmtPct(rate.breachedPct) : '–'}</TableCell>
                      <TableCell className={cn('py-1.5 text-right', toneClass(rate.medianReturn))}>{rate.medianReturn === null ? '–' : fmtPct(rate.medianReturn, true)}</TableCell>
                      <TableCell className={cn('py-1.5 text-right', toneClass(roi))}>{fmtPct(roi, true)}</TableCell>
                      <TableCell className="py-1.5 text-right">{fmtPct(-maxDrawdown)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="mt-1 text-xs text-muted-foreground">Middle result: the {RISK_DAYS}-day return in the middle of all accounts that were not breached. Positions never exceed the account, so there is no leverage.</p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
