import type { DemoPlayer } from '../../shared/schemas';

// Fictional names and prices. Never imported into a competition database.
export const demoPlayers: DemoPlayer[] = [
  { id: 'demo-qb', name: 'Alex Morgan', position: 'QB', priceCents: 7090 },
  { id: 'demo-rb', name: 'Jordan Ellis', position: 'RB', priceCents: 5200 },
  { id: 'demo-wr', name: 'Cameron Reed', position: 'WR', priceCents: 4875 },
  { id: 'demo-te', name: 'Taylor Brooks', position: 'TE', priceCents: 3125 },
];
