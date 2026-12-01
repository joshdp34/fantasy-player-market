import {
  demoMarketResponseSchema,
  dataStatusSchema,
} from '../../shared/schemas';

export async function fetchDemoMarket(signal: AbortSignal) {
  const response = await fetch('/api/dev/players', { signal });
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error('The market could not be loaded. Please try again.');
  return demoMarketResponseSchema.parse(await response.json());
}

export async function fetchDataStatus(signal: AbortSignal) {
  const response = await fetch('/api/data-status', { signal });
  if (!response.ok) throw new Error('NFL data status unavailable');
  return dataStatusSchema.parse(await response.json());
}
