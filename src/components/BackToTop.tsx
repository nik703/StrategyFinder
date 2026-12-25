/** Small see-through button that appears once the page is scrolled down and returns to the top. */

import { ArrowUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

/** Scroll distance, in pixels, after which the button appears. */
const SHOW_AFTER = 500;

export default function BackToTop(): JSX.Element | null {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const update = (): void => setVisible(window.scrollY > SHOW_AFTER);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);
  if (!visible) return null;
  return (
    <Button
      size="icon"
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      aria-label="Back to the top of the page"
      title="Back to top"
      className="fixed right-4 bottom-4 z-40 size-11 rounded-full opacity-50 shadow-lg hover:opacity-100 focus-visible:opacity-100"
    >
      <ArrowUp />
    </Button>
  );
}
