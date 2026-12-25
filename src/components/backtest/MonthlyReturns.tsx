/** Calendar table of monthly returns, tinted by sign and size. */

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { MonthlyRow } from '@/lib/backtestReport';
import { fmtNum, toneClass } from '@/lib/format';
import { cn } from '@/lib/utils';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One decimal, without a "-0.0". */
const cell = (value: number): string => (Math.abs(value) < 0.05 ? '0.0' : fmtNum(value, 1, true));

/** Tint strength: 10% or more in a month is the strongest. */
function tint(value: number | null): string | undefined {
  if (value === null || Math.abs(value) < 0.05) return undefined;
  const strength = Math.round(8 + Math.min(1, Math.abs(value) / 10) * 30);
  return `color-mix(in oklab, var(${value > 0 ? '--up' : '--down'}) ${strength}%, transparent)`;
}

export default function MonthlyReturns({ rows }: { rows: MonthlyRow[] }): JSX.Element {
  return (
    <Table className="num text-xs">
      <TableHeader>
        <TableRow>
          <TableHead className="h-8">Year</TableHead>
          {MONTHS.map((month) => (
            <TableHead key={month} className="h-8 text-right">
              {month}
            </TableHead>
          ))}
          <TableHead className="h-8 text-right">Year total</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {[...rows].reverse().map((row) => (
          <TableRow key={row.year}>
            <TableCell className="py-1.5 font-medium">{row.year}</TableCell>
            {row.months.map((value, index) => (
              <TableCell key={MONTHS[index]} className="py-1.5 text-right" style={{ backgroundColor: tint(value) }}>
                {value === null ? '' : cell(value)}
              </TableCell>
            ))}
            <TableCell className={cn('py-1.5 text-right font-semibold', toneClass(row.total))}>{cell(row.total)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
