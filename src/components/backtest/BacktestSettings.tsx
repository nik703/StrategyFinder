/** The Backtest page's settings: market, timeframe, dates, money and costs. */

import { ChevronDown, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { FieldLabel, NumberField, Segmented, SelectField, SliderField, type ChoiceOption } from '@/components/common';
import TickerInput from '@/components/TickerInput';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { TICKER_PATTERN } from '@/data/candles';
import { MIN_PAYOUT, type PayoutRule, type PropRules } from '@/engine/propLimits';
import { propFirmStrategy } from '@/engine/ruleCatalog';
import { breakoutTurbo, DEFAULT_PROP, MAX_SYMBOLS, presetStart, toDay, type BacktestSetup, type SizingMode } from '@/lib/backtestSetup';
import { fmtUsd } from '@/lib/format';
import { isCrypto, PRESET_TICKERS } from '@/lib/markets';
import { cn } from '@/lib/utils';
import { INTERVALS, MIN_BORROW_PCT_YEAR, MIN_FUNDING_PCT_8H, MIN_SLIPPAGE_ATR_MULT, type Interval } from '@/types/trading';

const INTERVAL_LABEL: Record<Interval, string> = { '15m': '15 minutes', '30m': '30 minutes', '1h': '1 hour', '4h': '4 hours', '1d': '1 day' };
const INTERVAL_OPTIONS: ChoiceOption<Interval>[] = INTERVALS.map((value) => ({ value, label: INTERVAL_LABEL[value] }));
const SIZING_OPTIONS: ChoiceOption<SizingMode>[] = [
  { value: 'full', label: 'As much as fits' },
  { value: 'compound', label: 'Risk % of the account' },
  { value: 'fixed', label: 'Risk % of the start' },
];
type StepCount = '0' | '1' | '2';
const ACCOUNT_TYPES: ChoiceOption<StepCount>[] = [
  { value: '0', label: 'Direct' },
  { value: '1', label: '1-step' },
  { value: '2', label: '2-step' },
];
/** Common targets; every firm sets its own. */
const DEFAULT_TARGETS: Record<StepCount, number[]> = { 0: [], 1: [10], 2: [8, 5] };
const MAX_LOSS_OPTIONS: ChoiceOption<PropRules['maxFrom']>[] = [
  { value: 'start', label: 'Fixed, from the start' },
  { value: 'dayEnd', label: 'End-of-day trailing' },
  { value: 'peak', label: 'Live trailing' },
];
type PayoutChoice = 'none' | 'all' | 'fixed';
const PAYOUT_OPTIONS: ChoiceOption<PayoutChoice>[] = [
  { value: 'none', label: 'No payouts' },
  { value: 'all', label: 'All profit' },
  { value: 'fixed', label: 'Fixed amount' },
];
const DEFAULT_PAYOUT: PayoutRule = { trigger: 1000, amount: null, sharePct: 80, closeTrades: false };
const MAX_LOSS_TEXT: Record<PropRules['maxFrom'], string> = {
  start: 'counted from the account size',
  dayEnd: 'counted from the highest account value at any 00:00 UTC',
  peak: 'counted from the highest account value so far',
};
const PERIODS: { label: string; years: number | null }[] = [
  { label: '1 year', years: 1 },
  { label: '3 years', years: 3 },
  { label: '5 years', years: 5 },
  { label: '10 years', years: 10 },
  { label: 'Max', years: null },
];

interface BacktestSettingsProps {
  setup: BacktestSetup;
  onChange: (patch: Partial<BacktestSetup>) => void;
  disabled: boolean;
}

export default function BacktestSettings({ setup, onChange, disabled }: BacktestSettingsProps): JSX.Element {
  const listId = useId();
  const fromId = useId();
  const toId = useId();
  const demoId = useId();
  const propId = useId();
  const closeId = useId();
  const protectId = useId();
  const closeForPayoutId = useId();
  const [costsOpen, setCostsOpen] = useState(false);
  const [several, setSeveral] = useState(setup.symbols.length > 1);
  const [draft, setDraft] = useState('');
  const { symbols, prop } = setup;
  const payout = prop?.payout ?? null;
  const setPayout = (patch: Partial<PayoutRule> | null): void => {
    if (prop) onChange({ prop: { ...prop, payout: patch && { ...(payout ?? DEFAULT_PAYOUT), ...patch } } });
  };
  const shorts = setup.strategy.short !== null;
  const now = Date.now();
  const add = (ticker: string): void => {
    setDraft('');
    if (!symbols.includes(ticker)) onChange({ symbols: [...symbols.filter(Boolean), ticker] });
  };

  return (
    <div className="space-y-4">
      <datalist id={listId}>
        {PRESET_TICKERS.map((ticker) => (
          <option key={ticker} value={ticker} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <FieldLabel>Test on</FieldLabel>
          <Segmented
            ariaLabel="Number of tickers"
            options={[
              { value: 'one', label: 'One ticker' },
              { value: 'several', label: 'Several, one account' },
            ]}
            value={several ? 'several' : 'one'}
            onChange={(value) => {
              setSeveral(value === 'several');
              if (value === 'one') onChange({ symbols: symbols.slice(0, 1) });
            }}
            disabled={disabled}
          />
        </div>
        <SelectField label="Candles" value={setup.interval} options={INTERVAL_OPTIONS} onChange={(interval) => onChange({ interval })} disabled={disabled} />
      </div>
      <div>
        <FieldLabel>{several ? 'Tickers' : 'Ticker'}</FieldLabel>
        <div className="flex flex-wrap items-center gap-1.5">
          {several ? (
            <>
              {symbols.filter(Boolean).map((symbol) => (
                <Button key={symbol} variant="outline" disabled={disabled} onClick={() => onChange({ symbols: symbols.filter((entry) => entry !== symbol) })} aria-label={`Remove ${symbol}`} className="num h-9 border-primary bg-primary/15 text-foreground">
                  {symbol} <X />
                </Button>
              ))}
              {symbols.length < MAX_SYMBOLS && (
                <>
                  <TickerInput value={draft} onChange={setDraft} onCommit={add} disabled={disabled} listId={listId} ariaLabel="Add a ticker" placeholder="Add ticker" className="w-[130px]" />
                  <Button variant="outline" size="icon" className="size-9" onClick={() => add(draft)} disabled={disabled || !TICKER_PATTERN.test(draft)} aria-label="Add this ticker">
                    <Plus />
                  </Button>
                </>
              )}
            </>
          ) : (
            <TickerInput value={symbols[0] ?? ''} onChange={(symbol) => onChange({ symbols: [symbol] })} disabled={disabled} listId={listId} ariaLabel="Ticker" className="w-[130px]" />
          )}
          {PRESET_TICKERS.filter((ticker) => !several || !symbols.includes(ticker)).map((ticker) => (
            <Button
              key={ticker}
              variant="outline"
              disabled={disabled || (several && symbols.length >= MAX_SYMBOLS)}
              aria-pressed={!several && symbols[0] === ticker}
              onClick={() => (several ? add(ticker) : onChange({ symbols: [ticker] }))}
              className={cn('num h-9', !several && symbols[0] === ticker && 'border-primary bg-primary/15 text-foreground')}
            >
              {several && <Plus />} {ticker}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <FieldLabel htmlFor={fromId}>From</FieldLabel>
          <Input id={fromId} type="date" value={setup.from} max={setup.to} disabled={disabled} onChange={(event) => onChange({ from: event.target.value })} className="num h-9 w-[150px]" />
        </div>
        <div>
          <FieldLabel htmlFor={toId}>To</FieldLabel>
          <Input id={toId} type="date" value={setup.to} max={toDay(now)} disabled={disabled} onChange={(event) => onChange({ to: event.target.value })} className="num h-9 w-[150px]" />
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Period up to the end date">
          {PERIODS.map(({ label, years }) => (
            <Button key={label} variant="outline" disabled={disabled || setup.to === ''} onClick={() => onChange({ from: presetStart(setup, years, now) })} className="h-9">
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <NumberField label={prop ? 'Account size' : 'Starting capital'} prefix="$" value={setup.capital} min={100} max={1_000_000_000} step={1000} onChange={(capital) => onChange({ capital })} disabled={disabled} className="w-[150px]" />
        <SelectField label="Position size" value={setup.sizingMode} options={SIZING_OPTIONS} onChange={(sizingMode) => onChange({ sizingMode })} disabled={disabled} triggerClassName="min-w-[190px]" />
        {several && (
          <NumberField label="Most positions at once" value={setup.maxPositions} min={1} max={MAX_SYMBOLS} step={1} onChange={(value) => onChange({ maxPositions: Math.round(value) })} disabled={disabled} className="w-[170px]" />
        )}
        {setup.sizingMode !== 'full' && (
          <SliderField
            label="Risk per trade"
            value={setup.riskPct}
            min={0.25}
            max={5}
            step={0.25}
            format={(value) => `${value}%`}
            onChange={(riskPct) => onChange({ riskPct })}
            disabled={disabled}
            title="Share of the account lost when a trade is stopped out"
          />
        )}
      </div>

      {several && (
        <p className="text-sm text-muted-foreground">
          All tickers share one account. Each position gets at most 1/{setup.maxPositions} of it, and when too many signals come at once, the tickers listed first win.
        </p>
      )}

      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Switch id={propId} checked={prop !== null} disabled={disabled} onCheckedChange={(on) => onChange({ prop: on ? DEFAULT_PROP : null })} />
          <Label htmlFor={propId} className="text-sm font-normal text-secondary-foreground">
            Prop firm account (perps)
          </Label>
        </div>
        {prop && (
          <>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
              <SelectField label="Account type" value={String(prop.targets.length) as StepCount} options={ACCOUNT_TYPES} onChange={(steps) => onChange({ prop: { ...prop, targets: DEFAULT_TARGETS[steps] } })} disabled={disabled} triggerClassName="min-w-[130px]" />
              <NumberField label="Daily drawdown" suffix="%" value={prop.dailyPct} min={0.1} max={99} step={0.5} onChange={(dailyPct) => onChange({ prop: { ...prop, dailyPct } })} disabled={disabled} className="w-[130px]" />
              <NumberField label="Max drawdown" suffix="%" value={prop.maxPct} min={0.1} max={99} step={0.5} onChange={(maxPct) => onChange({ prop: { ...prop, maxPct } })} disabled={disabled} className="w-[130px]" />
              <SelectField label="Max drawdown type" value={prop.maxFrom} options={MAX_LOSS_OPTIONS} onChange={(maxFrom) => onChange({ prop: { ...prop, maxFrom } })} disabled={disabled} triggerClassName="min-w-[190px]" />
              {prop.targets.map((target, step) => (
                // Steps have no identity of their own: the index is the step.
                <NumberField key={step} label={prop.targets.length > 1 ? `Step ${step + 1} target` : 'Account target'} suffix="%" value={target} min={0.5} max={1000} step={0.5} onChange={(value) => onChange({ prop: { ...prop, targets: prop.targets.map((entry, i) => (i === step ? value : entry)) } })} disabled={disabled} className="w-[130px]" />
              ))}
              <Button variant="outline" className="h-9" disabled={disabled} onClick={() => onChange({ strategy: propFirmStrategy(), interval: '4h', sizingMode: 'compound', riskPct: 1 })}>
                Use the starter strategy
              </Button>
              <Button
                variant="outline"
                className="h-9"
                disabled={disabled}
                onClick={() => {
                  setSeveral(true);
                  onChange(breakoutTurbo());
                }}
              >
                Breakout Turbo 25K
              </Button>
            </div>
            {prop.maxFrom === 'start' ? (
              <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
                <SelectField
                  label="Payouts when funded"
                  value={payout === null ? 'none' : payout.amount === null ? 'all' : 'fixed'}
                  options={PAYOUT_OPTIONS}
                  onChange={(choice) => setPayout(choice === 'none' ? null : { amount: choice === 'all' ? null : (payout?.trigger ?? DEFAULT_PAYOUT.trigger) / 2 })}
                  disabled={disabled}
                  triggerClassName="min-w-[150px]"
                />
                {payout && (
                  <>
                    <NumberField label="Request at profit" prefix="$" value={payout.trigger} min={1} max={1_000_000_000} step={50} onChange={(trigger) => setPayout({ trigger })} disabled={disabled} className="w-[150px]" />
                    {payout.amount !== null && <NumberField label="Take out" prefix="$" value={payout.amount} min={1} max={1_000_000_000} step={50} onChange={(amount) => setPayout({ amount })} disabled={disabled} className="w-[130px]" />}
                    <NumberField label="Your share" suffix="%" value={payout.sharePct} min={1} max={100} step={5} onChange={(sharePct) => setPayout({ sharePct })} disabled={disabled} className="w-[130px]" />
                    <div className="flex h-9 items-center gap-2">
                      <Switch id={closeForPayoutId} checked={payout.closeTrades} disabled={disabled} onCheckedChange={(closeTrades) => setPayout({ closeTrades })} />
                      <Label htmlFor={closeForPayoutId} className="text-sm font-normal text-secondary-foreground">
                        Close open trades to request it
                      </Label>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Payouts are only calculated with a fixed max drawdown.</p>
            )}
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <div className="flex items-center gap-2">
                <Switch id={closeId} checked={prop.closeDaily} disabled={disabled} onCheckedChange={(closeDaily) => onChange({ prop: { ...prop, closeDaily } })} />
                <Label htmlFor={closeId} className="text-sm font-normal text-secondary-foreground">
                  Close all trades before 00:00 UTC
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch id={protectId} checked={prop.protect} disabled={disabled} onCheckedChange={(protect) => onChange({ prop: { ...prop, protect } })} />
                <Label htmlFor={protectId} className="text-sm font-normal text-secondary-foreground">
                  Tighten stops to stay above the limits
                </Label>
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              Reaching a limit is a breach, open trades included. You may lose {fmtUsd((setup.capital * prop.maxPct) / 100)} in total, {MAX_LOSS_TEXT[prop.maxFrom]}. The daily limit restarts at 00:00 UTC from the account value at that moment.
              {prop.targets.length > 0 ? ` ${prop.targets.length > 1 ? 'A step' : 'The account'} passes when a candle closes with ${prop.targets.map((target) => fmtUsd((setup.capital * target) / 100)).join(', then ')} profit, open trades included. ${prop.targets.length > 1 ? 'Each step and the funded account start' : 'The funded account starts'} at the next 00:00 UTC with a full balance and the same limits.` : ' The account is funded from the first day, so there is no profit target.'}
              {payout && prop.maxFrom === 'start' && ` A payout leaves your balance at once and must give you at least $${MIN_PAYOUT} after the split. The max drawdown limit stays where it is, and that day's limit moves down by the same amount. Profit you leave in is extra room above the max limit. ${payout.closeTrades ? 'Open trades are closed to request it.' : 'The request waits until no trade is open.'}`}
              {prop.protect && ' Stops are set at each candle so that all of them together end 0.5% of the account size above the nearest limit; only a price gap can go past that. An account with too little room left stops trading.'} The starter strategy replaces your rules and sets 4-hour candles and 1% risk per trade. Breakout Turbo 25K fills in the limits of that account, four coins, and the strategy that passed it most often in tests, at 0.5% risk.
            </p>
          </>
        )}
      </div>

      <Collapsible open={costsOpen} onOpenChange={setCostsOpen}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className="h-auto max-w-full flex-wrap justify-start gap-x-2 gap-y-1 px-1 py-1 text-left">
            <ChevronDown className={cn('transition-transform', !costsOpen && '-rotate-90')} />
            <span className="text-secondary-foreground">Costs and demo data</span>
            <span className="num text-xs font-normal whitespace-normal text-muted-foreground">
              {setup.feePct}% fee, at least {setup.slippagePct}% slippage{setup.demoData ? ', demo prices' : ''}
            </span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-3">
          <NumberField label="Fee per order" suffix="%" value={setup.feePct} min={0} max={5} step={0.01} onChange={(feePct) => onChange({ feePct })} disabled={disabled} className="w-[120px]" />
          <NumberField label="Minimum slippage" suffix="%" value={setup.slippagePct} min={0} max={5} step={0.01} onChange={(slippagePct) => onChange({ slippagePct })} disabled={disabled} className="w-[140px]" />
          <SliderField
            label="Volatility slippage"
            value={setup.slippageAtrMult}
            min={MIN_SLIPPAGE_ATR_MULT}
            max={0.2}
            step={0.01}
            format={(value) => `${value.toFixed(2)} × ATR`}
            onChange={(slippageAtrMult) => onChange({ slippageAtrMult })}
            disabled={disabled}
            title="Each fill slips by the larger of the minimum and this multiple of the average candle range (ATR 14)"
          />
          {(shorts || prop !== null) && symbols.some(isCrypto) && (
            <NumberField label="Funding per 8 hours" suffix="%" value={setup.fundingPct8h} min={MIN_FUNDING_PCT_8H} max={1} step={0.005} onChange={(fundingPct8h) => onChange({ fundingPct8h })} disabled={disabled} className="w-[150px]" />
          )}
          {shorts && symbols.some((symbol) => symbol !== '' && !isCrypto(symbol)) && (
            <NumberField label="Short borrow per year" suffix="%" value={setup.borrowPctYear} min={MIN_BORROW_PCT_YEAR} max={100} step={0.25} onChange={(borrowPctYear) => onChange({ borrowPctYear })} disabled={disabled} className="w-[160px]" />
          )}
          <div className="flex h-9 items-center gap-2">
            <Switch id={demoId} checked={setup.demoData} disabled={disabled} onCheckedChange={(demoData) => onChange({ demoData })} />
            <Label htmlFor={demoId} className="text-sm font-normal text-secondary-foreground">
              Demo data (made-up prices)
            </Label>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
