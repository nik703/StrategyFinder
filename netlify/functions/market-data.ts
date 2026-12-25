/** Netlify entry point of the shared market-data proxy (`/api/market-data` is rewritten here, see netlify.toml). */
import { handleMarketData } from '../../server/marketData';

export default (request: Request): Promise<Response> => handleMarketData(request);
