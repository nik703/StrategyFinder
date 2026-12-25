/** The Backtest page's settings: market, timeframe, dates, money and costs. */

import { ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';
import { FieldLabel, NumberField, SelectField, SliderField, type ChoiceOption } from '@/components/common';
import TickerInput from '@/components/TickerInput';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { presetStart, toDay, type BacktestSetup } from '@/lib/backtestSetup';
import { financingFor, PRESET_TICKERS, type RunConfig } from '@/lib/config';
import { cn } from '@/lib/utils';
import { INTERVALS, MIN_BORROW_PCT_YEAR, MIN_FUNDING_PCT_8H, MIN_SLIPPAGE_ATR_MULT, type Interval, type TradeMode } from '@/types/trading';

const INTERVAL_LABEL: Record<Interval, string> = { '15m': '15 minutes', '30m': '30 minutes', '1h': '1 hour', '4h': '4 hours', '1d': '1 day' };
const INTERVAL_OPTIONS: ChoiceOption<Interval>[] = INTERVALS.map((value) => ({ value, label: INTERVAL_LABEL[value] }));
const DIRECTION_OPTIONS: ChoiceOption<TradeMode>[] = [
  { value: 'long-only', label: 'Long only' },
  { value: 'long-short', label: 'Long and short' },
  { value: 'asymmetric', label: 'Short in bear markets' },
];
const SIZING_OPTIONS: ChoiceOption<RunConfig['sizingMode']>[] = [
  { value: 'full', label: '100% of the account' },
  { value: 'compound', label: 'Risk % of the account' },
  { value: 'fixed', label: 'Risk % of the start' },
];
const PERIODS: { label: string; years: number | null }[] = [
  { label: '1 year', years: 1 },
  { label: '3 years', years: 3 },
  { label: '5 years', years: 5 },
  { label: '10 years', years: 10 },
  { label: 'Max', years: null },
];

interface BacktestSettingsProps {
  setup: BacktestSetup;
  onConfig: (patch: Partial<RunConfig>) => void;
  onDates: (dates: Partial<Pick<BacktestSetup, 'from' | 'to'>>) => void;
  disabled: boolean;
}

export default function BacktestSettings({ setup, onConfig, onDates, disabled }: BacktestSettingsProps): JSX.Element {
  const { config } = setup;
  const listId = useId();
  const fromId = useId();
  const toId = useId();
  const demoId = useId();
  const [costsOpen, setCostsOpen] = useState(false);
  const financing = financingFor(config);
  const now = Date.now();

  return (
    <div className="space-y-4">
      <datalist id={listId}>
        {PRESET_TICKERS.map((ticker) => (
          <option key={ticker} value={ticker} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <FieldLabel>Ticker</FieldLabel>
          <div className="flex flex-wrap items-center gap-1.5">
            <TickerInput value={config.symbol} onChange={(symbol) => onConfig({ symbol })} disabled={disabled} listId={listId} ariaLabel="Ticker" className="w-[130px]" />
            {PRESET_TICKERS.map((ticker) => (
              <Button
                key={ticker}
                variant="outline"
                disabled={disabled}
                aria-pressed={config.symbol === ticker}
                onClick={() => onConfig({ symbol: ticker })}
                className={cn('num h-9', config.symbol === ticker && 'border-primary bg-primary/15 text-foreground')}
              >
                {ticker}
              </Button>
            ))}
          </div>
        </div>
        <SelectField label="Candles" value={config.interval} options={INTERVAL_OPTIONS} onChange={(interval) => onConfig({ interval })} disabled={disabled} />
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <FieldLabel htmlFor={fromId}>From</FieldLabel>
          <Input id={fromId} type="date" value={setup.from} max={setup.to} disabled={disabled} onChange={(event) => onDates({ from: event.target.value })} className="num h-9 w-[150px]" />
        </div>
        <div>
          <FieldLabel htmlFor={toId}>To</FieldLabel>
          <Input id={toId} type="date" value={setup.to} max={toDay(now)} disabled={disabled} onChange={(event) => onDates({ to: event.target.value })} className="num h-9 w-[150px]" />
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Period up to the end date">
          {PERIODS.map(({ label, years }) => (
            <Button key={label} variant="outline" disabled={disabled || setup.to === ''} onClick={() => onDates({ from: presetStart(setup, years, now) })} className="h-9">
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <NumberField label="Starting capital" prefix="$" value={config.capital} min={100} max={1_000_000_000} step={1000} onChange={(capital) => onConfig({ capital })} disabled={disabled} className="w-[150px]" />
        <SelectField label="Direction" value={config.tradeMode} options={DIRECTION_OPTIONS} onChange={(tradeMode) => onConfig({ tradeMode })} disabled={disabled} triggerClassName="min-w-[190px]" />
        <SelectField label="Position size" value={config.sizingMode} options={SIZING_OPTIONS} onChange={(sizingMode) => onConfig({ sizingMode })} disabled={disabled} triggerClassName="min-w-[190px]" />
        {config.sizingMode !== 'full' && (
          <SliderField
            label="Risk per trade"
            value={config.riskPct}
            min={0.25}
            max={5}
            step={0.25}
            format={(value) => `${value}%`}
            onChange={(riskPct) => onConfig({ riskPct })}
            disabled={disabled}
            title="Share of the account lost when a trade is stopped out"
          />
        )}
      </div>

      <Collapsible open={costsOpen} onOpenChange={setCostsOpen}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className="h-auto max-w-full flex-wrap justify-start gap-x-2 gap-y-1 px-1 py-1 text-left">
            <ChevronDown className={cn('transition-transform', !costsOpen && '-rotate-90')} />
            <span className="text-secondary-foreground">Costs and demo data</span>
            <span className="num text-xs font-normal whitespace-normal text-muted-foreground">
              {config.feePct}% fee, at least {config.slippagePct}% slippage{config.demoData ? ', demo prices' : ''}
            </span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-3">
          <NumberField label="Fee per order" suffix="%" value={config.feePct} min={0} max={5} step={0.01} onChange={(feePct) => onConfig({ feePct })} disabled={disabled} className="w-[120px]" />
          <NumberField label="Minimum slippage" suffix="%" value={config.slippagePct} min={0} max={5} step={0.01} onChange={(slippagePct) => onConfig({ slippagePct })} disabled={disabled} className="w-[140px]" />
          <SliderField
            label="Volatility slippage"
            value={config.slippageAtrMult}
            min={MIN_SLIPPAGE_ATR_MULT}
            max={0.2}
            step={0.01}
            format={(value) => `${value.toFixed(2)} × ATR`}
            onChange={(slippageAtrMult) => onConfig({ slippageAtrMult })}
            disabled={disabled}
            title="Each fill slips by the larger of the minimum and this multiple of the average candle range (ATR 14)"
          />
          {financing === 'funding' && (
            <NumberField label="Funding per 8 hours" suffix="%" value={config.fundingPct8h} min={MIN_FUNDING_PCT_8H} max={1} step={0.005} onChange={(fundingPct8h) => onConfig({ fundingPct8h })} disabled={disabled} className="w-[150px]" />
          )}
          {financing === 'borrow' && (
            <NumberField label="Short borrow per year" suffix="%" value={config.borrowPctYear} min={MIN_BORROW_PCT_YEAR} max={100} step={0.25} onChange={(borrowPctYear) => onConfig({ borrowPctYear })} disabled={disabled} className="w-[160px]" />
          )}
          <div className="flex h-9 items-center gap-2">
            <Switch id={demoId} checked={config.demoData} disabled={disabled} onCheckedChange={(demoData) => onConfig({ demoData })} />
            <Label htmlFor={demoId} className="text-sm font-normal text-secondary-foreground">
              Demo data (made-up prices)
            </Label>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
