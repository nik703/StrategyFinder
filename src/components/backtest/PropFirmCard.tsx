/** Whether a prop firm account trading this strategy would have passed or been breached, and how that depends on the risk. */

import { CircleCheck, CircleX, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { accountEnd, type RiskLevel, type SurvivalRate } from '@/engine/propFirm';
import { Segmented } from '@/components/common';
import type { PropRules } from '@/engine/propLimits';
import type { CompletedRun } from '@/lib/backtestRun';
import { fmtDate, fmtDateTime, fmtInt, fmtPct, fmtUsd, toneClass } from '@/lib/format';
import { startRisks, startSurvival } from '@/lib/strategyJobs';
import { cn } from '@/lib/utils';

const HORIZONS = [30, 90, 180, 365];
const RISKS = [0.25, 0.5, 1, 1.5, 2, 3];
const DAY_OPTIONS = HORIZONS.map((days) => ({ value: String(days), label: `${days} days` }));
const MAX_BASE: Record<PropRules['maxFrom'], string> = { start: 'account size', dayEnd: 'highest value at any 00:00 UTC', peak: 'highest value so far' };

const share = (rate: SurvivalRate, pct: number): string => (rate.starts > 0 ? fmtPct(pct) : '–');

const Busy = (): JSX.Element => (
  <p className="mt-1 flex items-center gap-2 text-muted-foreground">
    <Loader2 className="size-3 animate-spin" /> Calculating…
  </p>
);

export default function PropFirmCard({ run, rules }: { run: CompletedRun; rules: PropRules }): JSX.Element {
  const { report, setup } = run;
  const { capital, strategy } = setup;
  const hasTarget = rules.targetPct > 0;
  const canStick = rules.protect;
  const end = useMemo(() => accountEnd(report, capital, rules), [report, capital, rules]);
  const breach = end !== null && end.by !== 'target' ? end : null;
  const [rates, setRates] = useState<{ run: CompletedRun; results: SurvivalRate[] } | null>(null);
  const [levels, setLevels] = useState<{ run: CompletedRun; days: number; results: RiskLevel[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [risksFailed, setRisksFailed] = useState(false);
  /** Horizon of the risk table. */
  const [riskDays, setRiskDays] = useState(90);
  // Risk per trade is the loss at the stop, so without one there is nothing to vary.
  const hasStop = strategy.stop !== null || strategy.trailing !== null;

  useEffect(() => {
    setFailed(false);
    const period = { ...run.window, maxPositions: run.maxPositions, prop: rules };
    const count = startSurvival(run.assets, strategy, period, { rules, horizons: HORIZONS });
    count.result.then((results) => setRates({ run, results })).catch(() => setFailed(true));
    return count.cancel;
  }, [run, rules, strategy]);

  useEffect(() => {
    if (!hasStop) return undefined;
    setRisksFailed(false);
    const job = startRisks(run.assets, strategy, { ...run.window, maxPositions: run.maxPositions, prop: rules }, { rules, risks: RISKS, days: riskDays });
    job.result.then((results) => setLevels({ run, days: riskDays, results })).catch(() => setRisksFailed(true));
    return job.cancel;
  }, [run, rules, strategy, hasStop, riskDays]);

  const Icon = breach ? CircleX : CircleCheck;
  const intraday = setup.interval !== '1d';
  const when = (time: number): string => (intraday ? fmtDateTime(time) : fmtDate(time));
  const risksReady = levels?.run === run && levels.days === riskDays;
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className={cn('flex items-center gap-2 text-base', breach ? 'text-down' : hasTarget && !end ? 'text-foreground' : 'text-up')}>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          {breach ? `Breached on ${when(breach.time)}` : end ? `Passed on ${when(end.time)}` : hasTarget ? 'Not breached, but target not reached' : 'Not breached in this test'}
        </CardTitle>
        <CardDescription>
          {fmtUsd(capital)} account. Daily limit {rules.dailyPct}% of the value at 00:00 UTC, max limit {fmtUsd((capital * rules.maxPct) / 100)} below the {MAX_BASE[rules.maxFrom]}. {hasTarget && `Profit target ${fmtUsd((capital * rules.targetPct) / 100)}. `}Open trades count.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm text-secondary-foreground">
        {breach && (
          <p>
            The {breach.by === 'daily' ? 'daily' : 'max'} limit was hit first: the account was worth {fmtUsd(breach.value)} at the worst price of that candle, and the limit stood at {fmtUsd(breach.level)}. The account would have ended there. Everything below shows the strategy as if it had kept trading.
          </p>
        )}
        {end?.by === 'target' && <p>An account opened at the start of this test reached the target before a limit. Everything below shows the strategy as if it had kept trading.</p>}
        {report.frozenAt !== null && (end === null || end.time >= report.frozenAt) && (
          <p className="text-warn">No new trades since {when(report.frozenAt)}: too little was left above the max limit. In practice this account is finished too, without a breach.</p>
        )}
        <div>
          <h3 className="font-medium text-foreground">{hasTarget ? 'How often an account passes' : 'New accounts started on different days'}</h3>
          {failed && <p className="mt-1">This could not be calculated.</p>}
          {!failed && rates?.run !== run && <Busy />}
          {rates?.run === run && (
            <>
              <Table className="num mt-1 max-w-3xl text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead className="h-8">Within</TableHead>
                    {hasTarget && <TableHead className="h-8 text-right">Passed</TableHead>}
                    <TableHead className="h-8 text-right">Breached</TableHead>
                    {canStick && <TableHead className="h-8 text-right">Out of room</TableHead>}
                    {hasTarget && <TableHead className="h-8 text-right">Still trading</TableHead>}
                    {hasTarget && <TableHead className="h-8 text-right">Usual time to pass</TableHead>}
                    <TableHead className="h-8 text-right">Middle result</TableHead>
                    <TableHead className="h-8 text-right">Accounts</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rates.results.map((rate) => (
                    <TableRow key={rate.days}>
                      <TableCell className="py-1.5 font-medium">{rate.days} days</TableCell>
                      {hasTarget && <TableCell className={cn('py-1.5 text-right', rate.passedPct > 0 && 'text-up')}>{share(rate, rate.passedPct)}</TableCell>}
                      <TableCell className={cn('py-1.5 text-right', rate.breachedPct > 0 && 'text-down')}>{share(rate, rate.breachedPct)}</TableCell>
                      {canStick && <TableCell className={cn('py-1.5 text-right', rate.stuckPct > 0 && 'text-warn')}>{share(rate, rate.stuckPct)}</TableCell>}
                      {hasTarget && <TableCell className="py-1.5 text-right">{share(rate, Math.max(0, 100 - rate.passedPct - rate.breachedPct - rate.stuckPct))}</TableCell>}
                      {hasTarget && <TableCell className="py-1.5 text-right">{rate.passDays === null ? '–' : `${Math.max(1, Math.round(rate.passDays))} days`}</TableCell>}
                      <TableCell className={cn('py-1.5 text-right', toneClass(rate.medianReturn))}>{rate.medianReturn === null ? '–' : fmtPct(rate.medianReturn, true)}</TableCell>
                      <TableCell className="py-1.5 text-right">{fmtInt(rate.starts)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="mt-1 text-xs text-muted-foreground">
                Each account is new and starts on another day of the test. Their periods overlap, so they are not independent tries.{canStick && ' Out of room: too little left above the max limit to open another trade, so in practice these failed too.'} Middle result: the return in the middle of all accounts that were not breached.
              </p>
            </>
          )}
        </div>
        <div>
          <h3 className="font-medium text-foreground">How much to risk per trade</h3>
          {!hasStop && <p className="mt-1">Add a stop to the strategy to compare risks per trade.</p>}
          {hasStop && (
            <div className="mt-2">
              <Segmented size="sm" ariaLabel="Time for the risk comparison" options={DAY_OPTIONS} value={String(riskDays)} onChange={(days) => setRiskDays(Number(days))} />
            </div>
          )}
          {hasStop && risksFailed && <p className="mt-1">This comparison could not be calculated.</p>}
          {hasStop && !risksFailed && !risksReady && <Busy />}
          {hasStop && risksReady && (
            <>
              <Table className="num mt-1 max-w-3xl text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead className="h-8">Risk</TableHead>
                    {hasTarget && <TableHead className="h-8 text-right">Passed</TableHead>}
                    <TableHead className="h-8 text-right">Breached</TableHead>
                    {canStick && <TableHead className="h-8 text-right">Out of room</TableHead>}
                    <TableHead className="h-8 text-right">Middle result</TableHead>
                    <TableHead className="h-8 text-right">Whole test</TableHead>
                    <TableHead className="h-8 text-right">Max drawdown</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {levels.results.map(({ riskPct, survival: rate, roi, maxDrawdown }) => (
                    <TableRow key={riskPct} className={cn(setup.sizingMode !== 'full' && setup.riskPct === riskPct && 'bg-primary/10')}>
                      <TableCell className="py-1.5 font-medium">{riskPct}%</TableCell>
                      {hasTarget && <TableCell className={cn('py-1.5 text-right', rate.passedPct > 0 && 'text-up')}>{share(rate, rate.passedPct)}</TableCell>}
                      <TableCell className={cn('py-1.5 text-right', rate.breachedPct > 0 && 'text-down')}>{share(rate, rate.breachedPct)}</TableCell>
                      {canStick && <TableCell className={cn('py-1.5 text-right', rate.stuckPct > 0 && 'text-warn')}>{share(rate, rate.stuckPct)}</TableCell>}
                      <TableCell className={cn('py-1.5 text-right', toneClass(rate.medianReturn))}>{rate.medianReturn === null ? '–' : fmtPct(rate.medianReturn, true)}</TableCell>
                      <TableCell className={cn('py-1.5 text-right', toneClass(roi))}>{fmtPct(roi, true)}</TableCell>
                      <TableCell className="py-1.5 text-right">{fmtPct(-maxDrawdown)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="mt-1 text-xs text-muted-foreground">{hasTarget ? 'Passed, breached' : 'Breached'} and middle result: within {riskDays} days. Whole test and max drawdown: one account that keeps trading. Positions never exceed the account, so there is no leverage.</p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
