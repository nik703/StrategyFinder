/** How prop firm accounts trading this strategy would have done: the challenge, the funded account, and other risks. */

import { CircleCheck, CircleDashed, CircleX, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Segmented } from '@/components/common';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cashOut, type PropOutlook, type RiskLevel, type Stage, type SurvivalRate } from '@/engine/propFirm';
import type { PropRules } from '@/engine/propLimits';
import type { CompletedRun } from '@/lib/backtestRun';
import { fmtDate, fmtDateTime, fmtInt, fmtPct, fmtUsd, toneClass } from '@/lib/format';
import { startOutlook, startRisks } from '@/lib/strategyJobs';
import { cn } from '@/lib/utils';

const HORIZONS = [30, 90, 180, 365];
const FUNDED_DAYS = HORIZONS;
/** Payouts listed for the example account. */
const MAX_PAYOUTS = 12;
const RISKS = [0.25, 0.5, 1, 1.5, 2, 3];
const DAY_OPTIONS = HORIZONS.map((days) => ({ value: String(days), label: `${days} days` }));
const MAX_BASE: Record<PropRules['maxFrom'], string> = { start: 'account size', dayEnd: 'highest value at any 00:00 UTC', peak: 'highest value so far' };
const DAY_MS = 86_400_000;

const Busy = (): JSX.Element => (
  <p className="mt-1 flex items-center gap-2 text-muted-foreground">
    <Loader2 className="size-3 animate-spin" /> Calculating…
  </p>
);

/** A column of a small table; `value` null shows a dash. */
interface Column<T> {
  head: string;
  value: (row: T) => string | null;
  tone?: (row: T) => string | false;
}

function RateTable<T>({ rows, columns, rowKey, isActive }: { rows: T[]; columns: Column<T>[]; rowKey: (row: T) => number; isActive?: (row: T) => boolean }): JSX.Element {
  return (
    <Table className="num mt-1 max-w-3xl text-xs">
      <TableHeader>
        <TableRow>
          {columns.map(({ head }, i) => (
            <TableHead key={head} className={cn('h-8', i > 0 && 'text-right')}>
              {head}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={rowKey(row)} className={cn(isActive?.(row) && 'bg-primary/10')}>
            {columns.map(({ head, value, tone }, i) => (
              <TableCell key={head} className={cn('py-1.5', i === 0 ? 'font-medium' : 'text-right', tone?.(row))}>
                {value(row) ?? '–'}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

interface PaidOut {
  time: number;
  amount: number;
  balance: number;
  own: number;
  total: number;
}
const PAYOUT_COLUMNS: Column<PaidOut>[] = [
  { head: 'Payout', value: ({ time }) => fmtDate(time) },
  { head: 'From account', value: ({ amount }) => fmtUsd(amount) },
  { head: 'To you', value: ({ own }) => fmtUsd(own), tone: () => 'text-up' },
  { head: 'Balance after', value: ({ balance }) => fmtUsd(balance) },
  { head: 'Cashed out in total', value: ({ total }) => fmtUsd(total) },
];

type RateColumn = Column<SurvivalRate>;
const share = (head: string, pick: (rate: SurvivalRate) => number | null, tone?: string): RateColumn => ({
  head,
  value: (rate) => {
    const pct = pick(rate);
    return rate.starts > 0 && pct !== null ? fmtPct(pct) : null;
  },
  tone: (rate) => tone !== undefined && (pick(rate) ?? 0) > 0 && tone,
});
const BREACHED = share('Breached', (rate) => rate.breachedPct, 'text-down');
const OUT_OF_ROOM = share('Out of room', (rate) => rate.stuckPct, 'text-warn');
const TYPICAL: RateColumn = { head: 'Typical result', value: ({ medianReturn }) => (medianReturn === null ? null : fmtPct(medianReturn, true)), tone: ({ medianReturn }) => toneClass(medianReturn) };
const ACCOUNTS: RateColumn = { head: 'Accounts', value: ({ starts }) => fmtInt(starts) };
const CASH: RateColumn[] = [
  share('Got a payout', ({ payout }) => payout?.paidPct ?? null, 'text-up'),
  { head: 'Typical cash', value: ({ payout }) => (payout ? fmtUsd(payout.medianCash) : null) },
  { head: 'Average cash', value: ({ payout }) => (payout ? fmtUsd(payout.averageCash) : null) },
];
const remaining = ({ passedPct, breachedPct, stuckPct }: SurvivalRate): number => Math.max(0, 100 - passedPct - breachedPct - stuckPct);

export default function PropFirmCard({ run, rules }: { run: CompletedRun; rules: PropRules }): JSX.Element {
  const { setup } = run;
  const { capital, strategy } = setup;
  const { targets } = rules;
  const isChallenge = targets.length > 0;
  const payout = rules.maxFrom === 'start' ? rules.payout : null;
  const twoSteps = targets.length > 1;
  const [loaded, setLoaded] = useState<{ run: CompletedRun; outlook: PropOutlook } | null>(null);
  const [levels, setLevels] = useState<{ run: CompletedRun; days: number; results: RiskLevel[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [risksFailed, setRisksFailed] = useState(false);
  /** Horizon of the risk table. */
  const [riskDays, setRiskDays] = useState(90);
  // Risk per trade is the loss at the stop, so without one there is nothing to vary.
  const hasStop = strategy.stop !== null || strategy.trailing !== null;

  useEffect(() => {
    setFailed(false);
    const job = startOutlook(run.assets, strategy, { ...run.window, maxPositions: run.maxPositions, prop: rules }, { rules, horizons: HORIZONS, fundedDays: isChallenge ? FUNDED_DAYS : HORIZONS });
    job.result.then((outlook) => setLoaded({ run, outlook })).catch(() => setFailed(true));
    return job.cancel;
  }, [run, rules, strategy, isChallenge]);

  useEffect(() => {
    if (!hasStop) return undefined;
    setRisksFailed(false);
    const job = startRisks(run.assets, strategy, { ...run.window, maxPositions: run.maxPositions, prop: rules }, { rules, risks: RISKS, days: riskDays });
    job.result.then((results) => setLevels({ run, days: riskDays, results })).catch(() => setRisksFailed(true));
    return job.cancel;
  }, [run, rules, strategy, hasStop, riskDays]);

  const when = (time: number): string => (setup.interval !== '1d' ? fmtDateTime(time) : fmtDate(time));
  const outlook = loaded?.run === run ? loaded.outlook : null;
  const risksReady = levels?.run === run && levels.days === riskDays;
  const canStick = rules.protect ? [OUT_OF_ROOM] : [];

  /** What happened to one account of the first challenge. */
  const story = ({ start, end, stuckAt, returnPct }: Stage): string => {
    if (end?.by === 'target') return `passed on ${when(end.time)}, after ${fmtInt(Math.floor(end.time / DAY_MS) + 1 - start / DAY_MS)} days.`;
    if (end) return `breached on ${when(end.time)}. The ${end.by} limit was hit: the account was worth ${fmtUsd(end.value)} at the worst price of that candle, and the limit stood at ${fmtUsd(end.level)}.`;
    if (stuckAt !== null) return `no new trades since ${when(stuckAt)}: too little was left above the max limit, so in practice it failed.`;
    return `still trading at the end of the test, with a balance of ${fmtUsd(capital * (1 + returnPct / 100))}.`;
  };
  const paid = outlook?.funded?.payouts ?? [];
  const totals = paid.map((entry, i): PaidOut => ({ ...entry, own: cashOut([entry], payout?.sharePct ?? 0), total: cashOut(paid.slice(0, i + 1), payout?.sharePct ?? 0) }));
  const cash = cashOut(paid, payout?.sharePct ?? 0);
  const stages = outlook ? [...outlook.steps.map((stage, i) => ({ name: twoSteps ? `Step ${i + 1}` : 'Challenge', stage })), ...(outlook.funded ? [{ name: 'Funded account', stage: outlook.funded }] : [])] : [];
  const lastStep = outlook?.steps[outlook.steps.length - 1];
  const passed = isChallenge && outlook !== null && outlook.steps.length === targets.length && lastStep?.end?.by === 'target';
  // The headline is about the challenge, or about the funded account when there is none.
  const main = isChallenge ? lastStep : outlook?.funded;
  const lost = main?.end ? main.end.by !== 'target' : (main?.stuckAt ?? null) !== null;
  const inStep = twoSteps && outlook ? ` in step ${outlook.steps.length}` : '';
  const headline = !main ? 'Prop firm account' : lost ? (main.end ? `Breached${inStep} on ${when(main.end.time)}` : `Out of room${inStep} since ${when(main.stuckAt!)}`) : passed ? `Passed on ${when(main.end!.time)}` : isChallenge ? `Not passed${twoSteps && outlook ? `: step ${Math.min(outlook.steps.length + (main.end ? 1 : 0), targets.length)} not finished` : ', target not reached'}` : 'Not breached in this test';
  const good = passed || (!isChallenge && main !== undefined && main !== null && !lost);
  const Icon = lost ? CircleX : good ? CircleCheck : CircleDashed;

  const challengeColumns: RateColumn[] = [
    { head: 'Within', value: ({ days }) => `${days} days` },
    ...(twoSteps ? targets.map((_, i) => share(`Step ${i + 1}`, ({ stepPct }) => stepPct[i])) : []),
    share(twoSteps ? 'Passed both' : 'Passed', (rate) => rate.passedPct, 'text-up'),
    BREACHED,
    ...canStick,
    share('Still trading', remaining),
    { head: 'Usual time to pass', value: ({ passDays }) => (passDays === null ? null : `${Math.round(passDays)} days`) },
    ACCOUNTS,
  ];
  const fundedColumns: RateColumn[] = [{ head: 'Within', value: ({ days }) => `${days} days` }, share('Survived', remaining), BREACHED, ...canStick, ...(payout ? CASH : [TYPICAL]), ACCOUNTS];
  const riskRates = [...(isChallenge ? [share(twoSteps ? 'Passed both' : 'Passed', (rate) => rate.passedPct, 'text-up')] : []), BREACHED, ...canStick, ...(isChallenge ? [] : payout ? CASH : [TYPICAL])];
  const riskColumns: Column<RiskLevel>[] = [
    { head: 'Risk', value: ({ riskPct }) => `${riskPct}%` },
    ...riskRates.map(({ head, value, tone }): Column<RiskLevel> => ({ head, value: (level) => value(level.survival), tone: (level) => tone?.(level.survival) ?? false })),
    { head: 'Whole test', value: ({ roi }) => fmtPct(roi, true), tone: ({ roi }) => toneClass(roi) },
    { head: 'Max drawdown', value: ({ maxDrawdown }) => fmtPct(-maxDrawdown) },
  ];

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className={cn('flex items-center gap-2 text-base', lost ? 'text-down' : good && 'text-up')}>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          {headline}
        </CardTitle>
        <CardDescription>
          {isChallenge ? `${targets.length}-step` : 'Direct'} {fmtUsd(capital)} account. Daily limit {rules.dailyPct}% of the value at 00:00 UTC, max limit {fmtUsd((capital * rules.maxPct) / 100)} below the {MAX_BASE[rules.maxFrom]}.{' '}
          {isChallenge && `Profit target ${targets.map((target) => fmtUsd((capital * target) / 100)).join(', then ')}. `}Open trades count.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm text-secondary-foreground">
        {failed && <p>This could not be calculated.</p>}
        {!failed && !outlook && <Busy />}
        {outlook && (
          <>
            <div>
              <h3 className="font-medium text-foreground">An account opened at the start of this test</h3>
              <ul className="mt-1 space-y-1">
                {stages.map(({ name, stage }) => (
                  <li key={name}>
                    <span className="font-medium text-foreground">{name}:</span> {story(stage)}
                  </li>
                ))}
              </ul>
              {payout && outlook.funded && (
                <div className="mt-2 rounded-lg border border-border p-3">
                  <p className="text-xs text-muted-foreground">Cashed out by this account, your {payout.sharePct}%</p>
                  <p className={cn('num text-xl font-semibold', cash > 0 && 'text-up')}>{fmtUsd(cash)}</p>
                  <p className="text-xs text-muted-foreground">
                    {paid.length === 0 ? 'No payout was possible.' : `${fmtInt(paid.length)} ${paid.length === 1 ? 'payout' : 'payouts'}, ${fmtUsd(cash / (payout.sharePct / 100))} taken from the account before the split.`}
                  </p>
                  {paid.length > 0 && <RateTable rows={totals.slice(-MAX_PAYOUTS)} columns={PAYOUT_COLUMNS} rowKey={({ time }) => time} />}
                  {paid.length > MAX_PAYOUTS && <p className="mt-1 text-xs text-muted-foreground">Only the last {MAX_PAYOUTS} payouts are listed.</p>}
                </div>
              )}
              <p className="mt-1 text-xs text-muted-foreground">The other results on this page show one account that never stops trading.</p>
            </div>
            {isChallenge && (
              <div>
                <h3 className="font-medium text-foreground">How often an account passes</h3>
                <RateTable rows={outlook.challenge} columns={challengeColumns} rowKey={({ days }) => days} />
                <p className="mt-1 text-xs text-muted-foreground">
                  {twoSteps && 'Step 1 and Step 2: of the accounts that began that step, how many passed it in time. Passed both, breached and still trading: of all accounts, with the days counted over both steps. '}Each account starts on another day of the test. Their periods overlap, so they are not independent tries.
                  {rules.protect && ' Out of room: too little left above the max limit to open another trade, so in practice these failed too.'}
                </p>
              </div>
            )}
            <div>
              <h3 className="font-medium text-foreground">{isChallenge ? 'After passing: the funded account' : 'How a funded account does'}</h3>
              <RateTable rows={outlook.fundedRates} columns={fundedColumns} rowKey={({ days }) => days} />
              <p className="mt-1 text-xs text-muted-foreground">
                {isChallenge ? 'Only accounts that passed within a year, each going on from the day after it passed. ' : 'Each account starts on another day of the test. Their periods overlap, so they are not independent tries. '}{payout ? `Cash is your ${payout.sharePct}% of the payouts within that time, over all accounts, breached ones included. Typical: the account in the middle. ` : ''}{!payout && 'Typical result: the one in the middle of all accounts that were not breached, before the firm takes its share and without withdrawals.'}
                {!isChallenge && rules.protect && ' Out of room: too little left above the max limit to open another trade, so in practice these failed too.'}
              </p>
            </div>
          </>
        )}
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
              <RateTable rows={levels.results} columns={riskColumns} rowKey={({ riskPct }) => riskPct} isActive={({ riskPct }) => setup.sizingMode !== 'full' && setup.riskPct === riskPct} />
              <p className="mt-1 text-xs text-muted-foreground">
                {isChallenge ? 'Passed and breached: the challenge' : payout ? 'Breached and cash' : 'Breached and typical result'} within {riskDays} days. Whole test and max drawdown: one account that keeps trading. Positions never exceed the account, so there is no leverage.
              </p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
