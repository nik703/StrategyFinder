/** The three plain checks that say how far a backtest can be trusted, and the summary over them. */

import type { NearbyResult, WalkForwardResult } from '../engine/optimiser';
import { fmtInt, fmtPct } from './format';

export type CheckStatus = 'good' | 'mixed' | 'bad' | 'unknown';

export interface TrustCheck {
  title: string;
  status: CheckStatus;
  text: string;
}

export interface Verdict {
  status: CheckStatus;
  title: string;
  checks: [sample: TrustCheck, sensitivity: TrustCheck, unseen: TrustCheck];
}

export function sampleCheck(trades: number): TrustCheck {
  const title = 'Enough trades';
  const count = `${fmtInt(trades)} trade${trades === 1 ? '' : 's'}`;
  if (trades < 30) return { title, status: 'bad', text: `${count}: too few to tell skill from luck. Use longer dates, faster candles or more tickers to get at least 30.` };
  if (trades < 100) return { title, status: 'mixed', text: `${count}: enough for a first impression. From 100 on the numbers get steadier.` };
  return { title, status: 'good', text: `${count}: a solid number to judge by.` };
}

export function sensitivityCheck(roi: number, nearby: readonly NearbyResult[] | null): TrustCheck {
  const title = 'Small changes to the settings';
  if (nearby === null) return { title, status: 'unknown', text: 'Checking…' };
  if (roi <= 0) return { title, status: 'bad', text: 'The strategy lost money with your own settings, so there is no result to protect.' };
  if (nearby.length === 0) return { title, status: 'unknown', text: 'This strategy has no numbers to change.' };
  const sorted = nearby.map((entry) => entry.roi).sort((a, b) => a - b);
  const profitable = sorted.filter((value) => value > 0).length;
  const median = sorted[Math.floor(sorted.length / 2)];
  const worst = nearby.reduce((a, b) => (b.roi < a.roi ? b : a));
  const text =
    `${profitable} of ${nearby.length} versions with one number moved by 10–20% still made money. ` +
    `Weakest: ${fmtPct(worst.roi, true)} with ${worst.label.toLowerCase()} ${worst.value} (${worst.context}).`;
  const share = profitable / nearby.length;
  if (share < 0.6 || median < roi * 0.25) return { title, status: 'bad', text: `${text} The result depends on these exact numbers.` };
  return { title, status: share >= 0.9 && median >= roi * 0.5 ? 'good' : 'mixed', text };
}

export function unseenCheck(walk: WalkForwardResult | null): TrustCheck {
  const title = 'Prices it was not tuned on';
  if (walk === null) return { title, status: 'unknown', text: 'Not tested yet. The Optimise page tunes on one period and trades the next.' };
  const wins = walk.steps.filter((step) => step.roi > 0).length;
  const text = `${fmtPct(walk.metrics.roi, true)} on unseen prices (Buy & Hold ${fmtPct(walk.benchmark.roi, true)}), with a profit in ${wins} of ${walk.steps.length} test periods and ${fmtInt(walk.metrics.trades)} trades.`;
  if (walk.metrics.roi <= 0) return { title, status: 'bad', text };
  const tuned = walk.steps.reduce((sum, step) => sum + step.tunedCagr, 0) / walk.steps.length;
  const kept = tuned > 0 ? walk.metrics.cagr / tuned : 0;
  const good = wins >= walk.steps.length * 0.6 && kept >= 0.5 && walk.metrics.trades >= 30;
  return { title, status: good ? 'good' : 'mixed', text: `${text} It kept ${fmtPct(Math.max(0, kept) * 100, false, 0)} of the yearly return seen while tuning.` };
}

export function verdict(...checks: Verdict['checks']): Verdict {
  const has = (status: CheckStatus): boolean => checks.some((check) => check.status === status);
  if (has('bad')) return { status: 'bad', title: 'Do not rely on this result yet', checks };
  if (has('unknown')) return { status: 'unknown', title: 'Not proven yet', checks };
  if (has('mixed')) return { status: 'mixed', title: 'Promising, with open questions', checks };
  return { status: 'good', title: 'It holds up so far', checks };
}
