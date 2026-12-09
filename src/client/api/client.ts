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

export async function fetchDataStatus(signal: AbortSignal, league = 'NFL') {
  const response = await fetch(
    league === 'NFL' ? '/api/data-status' : `/api/data-status?league=${league}`,
    { signal },
  );
  if (!response.ok) throw new Error('Data status unavailable');
  return dataStatusSchema.parse(await response.json());
}
