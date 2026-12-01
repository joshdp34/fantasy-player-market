/** JSON request helper for account and administrator screens. */
export async function api<T>(
  path: string,
  signal?: AbortSignal,
  body?: unknown,
  csrf?: string | null,
): Promise<T> {
  const response = await fetch(path, {
    signal,
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf ?? '',
          },
          body: JSON.stringify(body),
        }),
  });
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      data.error?.message ?? 'The request could not be completed.',
    );
  return data as T;
}

export const dollars = (value: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(
    value / 100,
  );
