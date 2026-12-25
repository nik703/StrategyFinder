/** Free-text ticker field with suggestions (`listId` names a <datalist> on the page). */

import { Input } from '@/components/ui/input';
import { TICKER_PATTERN } from '@/data/candles';
import { cn } from '@/lib/utils';

export default function TickerInput({
  value,
  onChange,
  disabled,
  listId,
  ariaLabel,
  className,
  placeholder = 'Ticker',
  onCommit,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  listId: string;
  ariaLabel: string;
  className?: string;
  placeholder?: string;
  /** Called with a valid ticker when the user presses Enter. */
  onCommit?: (ticker: string) => void;
}): JSX.Element {
  const invalid = value.trim() !== '' && !TICKER_PATTERN.test(value.trim().toUpperCase());
  return (
    <Input
      type="text"
      value={value}
      list={listId}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-invalid={invalid}
      spellCheck={false}
      autoCapitalize="characters"
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value.toUpperCase().replace(/\s+/g, ''))}
      onKeyDown={(event) => {
        const ticker = value.trim().toUpperCase();
        if (event.key === 'Enter' && onCommit && TICKER_PATTERN.test(ticker)) {
          event.preventDefault();
          onCommit(ticker);
        }
      }}
      title={onCommit ? 'Press Enter to save this ticker for next time' : undefined}
      className={cn('num h-9', className)}
    />
  );
}
