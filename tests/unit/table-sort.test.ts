import { expect, it } from 'vitest';
import { nextSort, sortRows } from '../../src/client/table-sort';

const rows = [
  { name: 'b', value: 2 },
  { name: 'a', value: null },
  { name: 'c', value: 2 },
  { name: 'd', value: 5 },
];
const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name);

it('keeps missing values last in both directions and breaks ties by name', () => {
  const names = (direction: 'ascending' | 'descending') =>
    sortRows(rows, (r) => r.value, direction, byName).map((r) => r.name);
  expect(names('descending')).toEqual(['d', 'b', 'c', 'a']);
  expect(names('ascending')).toEqual(['b', 'c', 'd', 'a']);
});

it('reverses the same column and starts a new one by its kind', () => {
  const start = { key: 'price', direction: 'descending' } as const;
  expect(nextSort(start, 'price', false)).toEqual({
    key: 'price',
    direction: 'ascending',
  });
  expect(nextSort(start, 'name', true)).toEqual({
    key: 'name',
    direction: 'ascending',
  });
  expect(nextSort(start, 'value', false)).toEqual({
    key: 'value',
    direction: 'descending',
  });
});
