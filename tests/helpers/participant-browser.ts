import { expect, type Page } from '@playwright/test';
import {
  DEFAULT_PRICING,
  calculateWeeklyPrice,
} from '../../src/shared/engine/pricing';
import { DEFAULT_SCORING } from '../../src/shared/engine/scoring';
import { valuePortfolio } from '../../src/shared/portfolio';
import type {
  Market,
  Player,
  Trade,
  TradePreview,
} from '../../src/client/api/participant';

// Fictional browser-only responses. They never enter development or hosted D1.
export async function participantBrowser(page: Page) {
  const explanation = calculateWeeklyPrice({
    previousPriceCents: 6000,
    fantasyPointsNewestFirst: [25, 18, 12],
    sharesBought: 150,
    sharesSold: 50,
    startingSharesOutstanding: 500,
  });
  const players: Player[] = [
    {
      playerId: 'qb',
      name: 'Alex Rivers',
      position: 'QB',
      team: 'CHI',
      playerStatus: 'ACTIVE',
      buyEnabled: 1,
      sellEnabled: 1,
      priceCents: 6000,
      rating: 20.3,
      targetDollars: 70.9,
      changePercent: 5,
      recentPoints: 25,
      closedDemand: 0.2,
      closedVolume: 200,
      openingShares: 500,
      explanation,
    },
    {
      playerId: 'wr',
      name: 'Sam Fields',
      position: 'WR',
      team: 'GB',
      playerStatus: 'ACTIVE',
      buyEnabled: 1,
      sellEnabled: 1,
      priceCents: 4000,
      rating: 10,
      targetDollars: 40,
      changePercent: -2,
      recentPoints: 10,
      closedDemand: -0.1,
      closedVolume: 20,
      openingShares: 200,
      explanation: {},
    },
  ];
  const market: Market = {
    competitionId: 'a',
    priceVersionId: 'v1',
    periodId: 'period2',
    publishedAt: Date.now() - 86400000,
    status: 'OPEN',
    cutoff: Date.now() + 86400000,
    timeZone: 'America/Chicago',
    serverNow: Date.now(),
    scheduleExpiresAt: Date.now() + 3600000,
    week: 2,
    season: 2026,
    memberStatus: 'ACTIVE',
    pricing: DEFAULT_PRICING,
    scoring: DEFAULT_SCORING,
    prices: players,
  };
  const state = {
    market,
    admitted: true,
    cash: 1000000,
    quantity: 0,
    basis: 0,
    failOnce: false,
    staleOnce: false,
    failReads: false,
    requests: [] as Record<string, unknown>[],
    trades: [] as Trade[],
    snapshots: [] as Record<string, unknown>[],
    receipts: new Map<string, TradePreview & { tradeId: string }>(),
  };
  const portfolio = () => ({
    ...valuePortfolio({
      cashCents: state.cash,
      startingCashCents: 1000000,
      holdings: state.quantity
        ? [
            {
              playerId: 'qb',
              name: 'Alex Rivers',
              position: 'QB',
              quantity: state.quantity,
              basisCents: state.basis,
              priceCents: players[0]!.priceCents,
            },
          ]
        : [],
      realized: [],
    }),
    competitionId: 'a',
    priceVersionId: market.priceVersionId,
    asOf: Date.now(),
    member: {
      id: 'membership',
      competition_id: 'a',
      user_id: 'alice',
      status: market.memberStatus,
      starting_cash_cents: 1000000,
      cash_balance_cents: state.cash,
    },
  });
  await page.route(
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: "window.turnstile={render(element,options){options.callback('fixture-token');return 'fixture';},remove(){}};",
      }),
  );
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()),
      p = url.pathname;
    const json = (value: unknown, status = 200) =>
      route.fulfill({ status, json: value });
    if (p === '/api/auth/me')
      return json({
        user: {
          id: 'alice',
          name: 'Alice',
          username: 'alice_fpm',
          role: 'user',
        },
        csrfToken: 'fixture-csrf',
      });
    if (p === '/api/auth/config')
      return json({
        enabled: true,
        provider: 'google',
        turnstileSiteKey: 'fixture-site',
      });
    if (p === '/api/data-status') return json({ latest: null });
    if (p === '/api/competitions')
      return json({
        memberships: state.admitted
          ? [
              {
                id: 'a',
                name: 'Autumn league',
                season: 2026,
                status: market.memberStatus,
                competition_status: 'ACTIVE',
                cash_balance_cents: state.cash,
              },
            ]
          : [],
      });
    if (p === '/api/competitions/open')
      return json({
        competitions: [
          {
            id: 'a',
            name: 'Autumn league',
            league: 'NFL',
            season: 2026,
            starting_cash_cents: 1000000,
            member_status: state.admitted ? market.memberStatus : null,
          },
        ],
      });
    if (p === '/api/competitions/join') {
      expect(route.request().headers()['x-csrf-token']).toBe('fixture-csrf');
      expect(route.request().postDataJSON()).toEqual({
        competitionId: 'a',
        turnstileToken: 'fixture-token',
      });
      state.admitted = true;
      return json({ status: 'ACTIVE', startingCashCents: 1000000 });
    }
    if (state.failReads && p === '/api/competitions/a/market')
      return json(
        {
          error: {
            code: 'UNAVAILABLE',
            message: 'Market could not be refreshed.',
          },
        },
        503,
      );
    if (p === '/api/competitions/a/market')
      return json({ ...market, serverNow: Date.now() });
    if (
      p === '/api/competitions/a/portfolio' ||
      p === '/api/competitions/a/my-portfolio'
    )
      return json(portfolio());
    if (p === '/api/competitions/a/portfolio/history')
      return json({ snapshots: state.snapshots });
    if (p === '/api/competitions/a/trades')
      return json({ trades: state.trades, nextCursor: null });
    if (p === '/api/competitions/a/leaderboard')
      return json({
        priceVersionId: market.priceVersionId,
        period: market.week - 1,
        season: market.season,
        week: market.week - 1,
        window: url.searchParams.get('window'),
        rows: [
          {
            userId: 'alice',
            username: 'alice_fpm',
            totalCents: portfolio().totalValueCents,
            baselineCents: 1000000,
            baselinePeriod: 0,
            returnPercent: portfolio().seasonReturnPercent,
            gainCents: portfolio().totalGainCents,
            rank: url.searchParams.get('window') === 'four-week' ? null : 1,
            unavailableReason:
              url.searchParams.get('window') === 'four-week'
                ? 'INCOMPLETE_WINDOW'
                : null,
          },
        ],
      });
    if (p.startsWith('/api/competitions/a/players/'))
      return json({
        playerId: p.split('/').at(-1),
        priceVersionId: market.priceVersionId,
        history: [
          {
            period: 0,
            priceCents: 5800,
            targetDollars: 65,
            publishedAt: market.publishedAt - 86400000,
            explanation: {},
          },
          {
            period: market.week - 1,
            priceCents: players[0]!.priceCents,
            targetDollars: 70.9,
            publishedAt: market.publishedAt,
            explanation,
          },
        ],
        observations: [],
        game: {
          homeTeam: 'CHI',
          awayTeam: 'GB',
          kickoffAt: new Date(market.cutoff).toISOString(),
          status: 'SCHEDULED',
        },
      });
    if (p.includes('/trades/')) {
      const body = route.request().postDataJSON();
      expect(route.request().headers()['x-csrf-token']).toBe('fixture-csrf');
      const side = p.endsWith('/preview')
        ? body.side
        : p.endsWith('/buy')
          ? 'BUY'
          : 'SELL';
      const amount = body.quantity * players[0]!.priceCents;
      const preview: TradePreview = {
        allowed: true,
        violations: [],
        side,
        playerId: body.playerId,
        priceVersionId: market.priceVersionId,
        quantity: body.quantity,
        priceCents: players[0]!.priceCents,
        amountCents: amount,
        remainingCashCents: state.cash + (side === 'BUY' ? -amount : amount),
        resultingQuantity:
          state.quantity + (side === 'BUY' ? body.quantity : -body.quantity),
        resultingBasisCents: state.basis + amount,
        basisDeltaCents: amount,
        realizedGainCents: 0,
        portfolioValueCents: portfolio().totalValueCents,
        positionValueCents: amount,
      };
      if (p.endsWith('/preview')) {
        if (body.quantity > 33) {
          preview.allowed = false;
          preview.violations = [
            {
              code: 'CONCENTRATION_LIMIT',
              message:
                'The resulting position exceeds the concentration limit.',
            },
          ];
        }
        return json(preview);
      }
      state.requests.push(body);
      if (state.staleOnce) {
        state.staleOnce = false;
        market.priceVersionId = 'v2';
        return json(
          {
            error: {
              code: 'STALE_PRICE',
              message: 'Prices changed. Request a new preview.',
            },
          },
          409,
        );
      }
      if (state.receipts.has(body.idempotencyKey))
        return json(state.receipts.get(body.idempotencyKey));
      state.cash = preview.remainingCashCents!;
      state.quantity = preview.resultingQuantity!;
      state.basis = preview.resultingBasisCents!;
      const receipt = { ...preview, tradeId: `trade-${state.trades.length}` };
      state.receipts.set(body.idempotencyKey, receipt);
      state.trades.unshift({
        id: receipt.tradeId,
        playerId: 'qb',
        side,
        quantity: body.quantity,
        priceCents: preview.priceCents!,
        amountCents: amount,
        executedAt: Date.now(),
        realizedGainCents: 0,
      });
      if (state.failOnce) {
        state.failOnce = false;
        return route.abort('failed');
      }
      return json(receipt);
    }
    return json(
      { error: { code: 'NOT_FOUND', message: 'Fixture endpoint not found' } },
      404,
    );
  });
  return {
    state,
    portfolio,
    publish() {
      market.priceVersionId = 'v2';
      market.week = 3;
      market.periodId = 'period3';
      market.publishedAt = Date.now();
      players[0]!.priceCents = 6600;
      players[0]!.changePercent = 10;
      state.snapshots = [
        {
          period: 2,
          week: 2,
          priceVersionId: 'v2',
          totalCents: portfolio().totalValueCents,
          cashCents: state.cash,
          holdingsValueCents: state.quantity * 6600,
          seasonReturnPercent: portfolio().seasonReturnPercent,
        },
      ];
    },
  };
}
