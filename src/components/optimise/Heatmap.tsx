/** Result of every tried combination. Two settings span the table; a third one is chosen above it. */

import { useEffect, useMemo, useState } from 'react';
import { SliderField } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { goalValue, rangeValues, type Goal, type GridCell, type SettingRange } from '@/engine/optimiser';
import { fmtNum, fmtPct } from '@/lib/format';
import { cn } from '@/lib/utils';

interface HeatmapProps {
  cells: GridCell[];
  ranges: SettingRange[];
  names: string[];
  goal: Goal;
  /** Index of the outlined cell. */
  selected: number;
  onSelect: (index: number) => void;
}

/** Row, column and (for a third setting) layer of the table are the first, second and third range. */
export default function Heatmap({ cells, ranges, names, goal, selected, onSelect }: HeatmapProps): JSX.Element {
  const sizes = useMemo(() => ranges.map((range) => rangeValues(range)), [ranges]);
  const [rows, columns, layers] = [sizes[0], sizes[1] ?? [NaN], sizes[2] ?? [NaN]];
  const [layer, setLayer] = useState(0);
  useEffect(() => setLayer(Math.max(0, selected) % layers.length), [selected, layers.length]);
  // The colour scale covers all layers, so moving the slider does not repaint the same number.
  const strongest = useMemo(() => Math.max(1e-9, ...cells.map((cell) => (cell.result ? Math.abs(goalValue(cell.result, goal)) : 0))), [cells, goal]);
  const show = (value: number): string => (goal === 'return' ? fmtPct(value, false, 0) : fmtNum(value)).replace(/^-(0(?:\.0+)?%?)$/, '$1');

  return (
    <div className="space-y-3">
      {layers.length > 1 && (
        <SliderField label={names[2]} value={layer} min={0} max={layers.length - 1} step={1} format={(index) => String(layers[index])} onChange={setLayer} className="max-w-sm" />
      )}
      <p className="text-xs text-muted-foreground">
        Down: {names[0]}
        {ranges.length > 1 && `. Across: ${names[1]}`}. Tap a cell for its details.
      </p>
      <Table className="num w-auto text-xs">
        {ranges.length > 1 && (
          <TableHeader>
            <TableRow>
              <TableHead className="h-8" />
              {columns.map((value) => (
                <TableHead key={value} className="h-8 px-1 text-center">
                  {value}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
        )}
        <TableBody>
          {rows.map((row, r) => (
            <TableRow key={row} className="border-0 hover:bg-transparent">
              <TableHead scope="row" className="sticky left-0 z-10 h-8 bg-card pr-2 text-right">
                {row}
              </TableHead>
              {columns.map((column, c) => {
                const index = (r * columns.length + c) * layers.length + layer;
                const result = cells[index]?.result;
                const value = result ? goalValue(result, goal) : null;
                return (
                  <TableCell key={column} className="p-px">
                    {value === null ? (
                      <div className="grid h-8 min-w-12 place-items-center text-muted-foreground" title="This combination makes no sense">
                        –
                      </div>
                    ) : (
                      <Button
                        variant="ghost"
                        onClick={() => onSelect(index)}
                        aria-pressed={index === selected}
                        aria-label={[`${names[0]} ${row}`, ranges.length > 1 && `${names[1]} ${column}`, show(value)].filter(Boolean).join(', ')}
                        style={{ backgroundColor: `color-mix(in oklab, var(${value >= 0 ? '--up' : '--down'}) ${Math.round(6 + (Math.abs(value) / strongest) * 44)}%, transparent)` }}
                        className={cn('h-8 w-full min-w-12 rounded-sm px-1 text-xs font-normal text-foreground', index === selected && 'ring-2 ring-foreground ring-inset')}
                      >
                        {show(value)}
                      </Button>
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
