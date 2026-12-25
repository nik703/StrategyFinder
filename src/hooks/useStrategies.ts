import { useCallback, useState } from 'react';
import { loadStrategies, storeStrategies, uniqueName, type SavedStrategy } from '@/lib/savedStrategies';
import type { Strategy } from '@/types/strategy';

export interface StrategyLibrary {
  items: SavedStrategy[];
  /** False once the browser refused to store something: the list then lasts for this visit only. */
  stored: boolean;
  /** Save under a free name; with an id, replace that strategy. */
  save: (name: string, strategy: Strategy, id?: string) => SavedStrategy;
  remove: (id: string) => void;
}

export function useStrategies(): StrategyLibrary {
  const [items, setItems] = useState(loadStrategies);
  const [stored, setStored] = useState(true);

  /** Start from what is stored now: another tab may have saved something meanwhile. */
  const update = useCallback(
    (change: (current: SavedStrategy[]) => SavedStrategy[]) => {
      const next = change(stored ? loadStrategies() : items);
      setItems(next);
      setStored(storeStrategies(next));
    },
    [items, stored],
  );
  const save = useCallback(
    (name: string, strategy: Strategy, id: string = crypto.randomUUID()): SavedStrategy => {
      const others = (stored ? loadStrategies() : items).filter((item) => item.id !== id);
      const saved = { id, name: uniqueName(name, others), strategy, updatedAt: Date.now() };
      update((current) => [saved, ...current.filter((item) => item.id !== id)]);
      return saved;
    },
    [items, stored, update],
  );
  const remove = useCallback((id: string) => update((current) => current.filter((item) => item.id !== id)), [update]);
  return { items, stored, save, remove };
}
