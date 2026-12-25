# CLAUDE.md – StrategyFinder conventions

StrategyFinder's UI is built on **shadcn/ui** (Radix primitives, `radix-nova` style) with
**Tailwind CSS v4** and **lucide-react** icons. Follow these rules for every change to the frontend.

## 1. Use shadcn/ui primitives and lucide-react icons

- Build UI from the primitives in `@/components/ui/*` (`Button`, `Card`, `Badge`, `Table`, `Tabs`,
  `Progress`, `Slider`, `Switch`, `Select`, `Dialog`, `Tooltip`, `Alert`, `Separator`, `Collapsible`,
  `Input`, `Label`, `Checkbox`, `ToggleGroup`, …), imported through the `@/` alias:

  ```tsx
  import { Button } from '@/components/ui/button';
  import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
  ```

- Use icons from `lucide-react` only. Do not add other icon sets or inline SVG icons.
- App-level building blocks composed from those primitives (`SelectField`, `SliderField`,
  `NumberField`, `Segmented`, `InfoTip`, `LineKey`) live in `src/components/common.tsx`.
  Reuse them before writing a new wrapper.

## 2. Check `src/components/ui/` first, then add missing primitives with the CLI

- Before building a control, check whether `src/components/ui/` already has it.
- If it does not, install it with the shadcn CLI instead of hand-writing one:

  ```bash
  npx shadcn@latest add <component>
  ```

- Do **not** use raw `<button>`, `<input>`, `<select>`, `<textarea>`, `<table>` or `<dialog>`
  elements, and do not write custom tab, modal, dropdown, tooltip or toggle wrappers. Use `Button`,
  `Input`, `Select`, `Table`, `Dialog`, `Tabs`, `Tooltip`, `ToggleGroup`, etc.
- Files in `src/components/ui/` are generated. Prefer styling through `className` at the call site
  over editing them. If a primitive must change, keep the change small and note why.
- The project runs **React 18**, but the shadcn CLI generates React 19 style components (no
  `forwardRef`). A primitive that is used as an `asChild` target (`Button`) or receives a ref from Radix
  (`DialogOverlay`) has been wrapped in `React.forwardRef` locally. Re-apply that wrapper if the CLI
  overwrites one of them, and add it to any new primitive that shows React's "Function components
  cannot be given refs" warning in the console.

## 3. Use semantic Tailwind tokens, not hard-coded colours

- Colours come from the theme tokens defined in `src/index.css`: `bg-background`, `bg-card`,
  `bg-popover`, `bg-muted`, `bg-primary`, `text-foreground`, `text-muted-foreground`,
  `text-secondary-foreground`, `text-primary`, `border-border`, `border-input`, `ring-ring`, the
  `chart-1` … `chart-5` series colours, and the app-specific `up` (profit), `down` (loss), `warn` and
  `bench` (Buy & Hold) tokens.
- Do not use hex/rgb values or raw Tailwind palette classes (`bg-slate-900`, `text-gray-400`, …) in
  components. Add a new token to `index.css` (both `:root` and `.dark`, plus the `@theme inline`
  mapping) if one is genuinely missing.
- In SVG and inline styles use `var(--token)`. Canvas charts (lightweight-charts) cannot read CSS variables:
  resolve tokens with `canvasColor` from `@/lib/theme`.

## Scope boundaries

Trading logic lives in `src/engine/` and never in components. The UI calls `runAccount`
(`src/engine/account.ts`), `src/engine/optimiser.ts` and `src/engine/nextSignal.ts` and only shows
their outputs. `src/engine/portfolio.ts` must keep giving the same result as the one-market
simulation in `src/engine/backtester.ts`, and the Pine export (`src/engine/strategyPine.ts`) must
follow both; tests compare them. A new condition is added to `src/engine/ruleCatalog.ts`,
`strategyAst.ts`, `describe.ts` and `pine.ts`. Saved strategies must stay readable: raise
`STRATEGY_VERSION` and migrate when `src/types/strategy.ts` changes shape.

## Checks before committing

```bash
npm run typecheck   # tsc --noEmit for the app and the tests
npm run build
npm test
```
