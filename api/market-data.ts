/** Vercel entry point of the shared market-data proxy: GET /api/market-data. */
// Vercel compiles functions file by file to native ES modules, so relative imports need the .js extension.
import { handleMarketData } from '../server/marketData.js';

export function GET(request: Request): Promise<Response> {
  return handleMarketData(request);
}

export function OPTIONS(request: Request): Promise<Response> {
  return handleMarketData(request);
}
