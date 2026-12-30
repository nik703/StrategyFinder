/** Shown over a chart while its price axis is set by hand. */

import { Maximize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function FitPriceButton({ onClick }: { onClick: () => void }): JSX.Element {
  return (
    <Button variant="secondary" size="sm" onClick={onClick} className="absolute top-2 left-2 z-10 opacity-90">
      <Maximize2 /> Auto-fit
    </Button>
  );
}
