/** Column sorting shared by the market and holdings tables. */
export type SortDirection = 'ascending' | 'descending';
export interface TableSort<K extends string> {
  key: K;
  direction: SortDirection;
}

/**
 * The sort after a heading press: the same column reverses, and a new column
 * starts A to Z for text and highest first for numbers.
 */
export function nextSort<K extends string>(
  current: TableSort<K>,
  key: K,
  text: boolean,
): TableSort<K> {
  if (current.key === key)
    return {
      key,
      direction: current.direction === 'ascending' ? 'descending' : 'ascending',
    };
  return { key, direction: text ? 'ascending' : 'descending' };
}

/**
 * Orders rows by one value. Missing values go last in either direction, and
 * ties fall back to the tie-break.
 */
export function sortRows<T>(
  rows: readonly T[],
  value: (row: T) => string | number | null | undefined,
  direction: SortDirection,
  tieBreak: (a: T, b: T) => number,
) {
  const sign = direction === 'ascending' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a),
      y = value(b);
    if (x == null || y == null)
      return x == null && y == null ? tieBreak(a, b) : x == null ? 1 : -1;
    const order =
      typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y);
    return sign * order || tieBreak(a, b);
  });
}
