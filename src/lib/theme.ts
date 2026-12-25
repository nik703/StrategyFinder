/**
 * Theme tokens for canvas drawing. lightweight-charts paints on a <canvas>, which cannot read CSS variables,
 * so charts resolve the shadcn/ui theme tokens (`--primary`, `--muted-foreground`, …) defined in
 * `index.css` to concrete colours at render time. DOM elements should use the Tailwind classes
 * (`text-muted-foreground`, `bg-card`, …) or `var(--token)` directly instead.
 */

/** Current value of a theme token (without the leading `--`), or `fallback` outside a browser. */
export function themeColor(token: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  return value || fallback;
}

/**
 * A theme token as `rgba(…)`, for canvas libraries that only parse sRGB colours (the light theme's
 * tokens are oklch). The browser does the conversion.
 */
export function canvasColor(token: string, fallback: string, alpha = 1): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallback;
  ctx.fillStyle = themeColor(token, fallback);
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
