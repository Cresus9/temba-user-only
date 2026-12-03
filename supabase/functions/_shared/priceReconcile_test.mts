import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuote, reconcileCharge } from './priceReconcile.ts';

const quote = (S: number, R: number) => ({ total: S, regular_total: R, stamped: 2, tickets: 2 });

test('no quote = today\'s behavior', () => {
  assert.deepEqual(reconcileCharge({ clientAmount: 5000, mode: undefined, quote: null }), { ok: true, charge: 5000, adjusted: false, reason: 'no_quote' });
});
test('parseQuote refuses missing or partly stamped data', () => {
  assert.equal(parseQuote(null), null);
  assert.equal(parseQuote({ total: 1, regular_total: 1, stamped: 1, tickets: 2 }), null);
  assert.equal(parseQuote({ total: 0, regular_total: 0, stamped: 0, tickets: 0 }), null);
  assert.deepEqual(parseQuote({ total: '7000', regular_total: 10000, stamped: 2, tickets: 2 }), quote(7000, 10000));
});
test('no promo: exactly today\'s behaviour, never a new rejection', () => {
  const q = quote(10000, 10000);
  assert.equal(reconcileCharge({ clientAmount: 10000, mode: undefined, quote: q }).ok, true);
  assert.equal(reconcileCharge({ clientAmount: 12000, mode: 'effective', quote: q }).ok, true);
  assert.deepEqual(reconcileCharge({ clientAmount: 9000, mode: undefined, quote: q }), { ok: true, charge: 9000, adjusted: false, reason: 'no_promo' });
});
test('credits count toward what the client believes', () => {
  // promo 7000 (regular 10000), client pays 5000 + 2000 credits
  assert.deepEqual(reconcileCharge({ clientAmount: 5000, credits: 2000, mode: 'effective', quote: quote(7000, 10000) }), { ok: true, charge: 5000, adjusted: false, reason: 'strict' });
  // legacy: 8000 + 2000 credits = regular -> charge 8000 - 3000
  assert.equal((reconcileCharge({ clientAmount: 8000, credits: 2000, mode: undefined, quote: quote(7000, 10000) }) as any).charge, 5000);
  // legacy adjust that would go to zero is refused
  assert.equal(reconcileCharge({ clientAmount: 3000, credits: 7000, mode: undefined, quote: quote(7000, 10000) }).ok, false);
});
test('new client with promo charges what it sent', () => {
  const r = reconcileCharge({ clientAmount: 7000, mode: 'effective', quote: quote(7000, 10000) });
  assert.deepEqual(r, { ok: true, charge: 7000, adjusted: false, reason: 'strict' });
});
test('new client below the server price is refused', () => {
  const r = reconcileCharge({ clientAmount: 6000, mode: 'effective', quote: quote(7000, 10000) });
  assert.deepEqual(r, { ok: false, code: 'PRICE_CHANGED', expected_min: 7000 });
});
test('new client that still shows the old regular price is not overcharged beyond what it showed', () => {
  // Stale screen showed R=10000; strict mode charges as sent (the buyer approved it).
  assert.equal((reconcileCharge({ clientAmount: 10000, mode: 'effective', quote: quote(7000, 10000) }) as any).charge, 10000);
});
test('legacy client sees regular price: charged the promo price', () => {
  const r = reconcileCharge({ clientAmount: 10000, mode: undefined, quote: quote(7000, 10000) });
  assert.deepEqual(r, { ok: true, charge: 7000, adjusted: true, reason: 'legacy_adjusted' });
});
test('legacy client with add-ons keeps the add-ons', () => {
  const r = reconcileCharge({ clientAmount: 12000, mode: undefined, quote: quote(7000, 10000) });
  assert.equal((r as any).charge, 9000);
});
test('legacy client already at the promo price is charged as sent', () => {
  const r = reconcileCharge({ clientAmount: 7000, mode: undefined, quote: quote(7000, 10000) });
  assert.deepEqual(r, { ok: true, charge: 7000, adjusted: false, reason: 'as_sent' });
});
test('legacy client far below the server price is refused', () => {
  assert.equal(reconcileCharge({ clientAmount: 3000, mode: undefined, quote: quote(7000, 10000) }).ok, false);
});
test('tolerance of 5 XOF', () => {
  assert.equal(reconcileCharge({ clientAmount: 6995, mode: 'effective', quote: quote(7000, 10000) }).ok, true);
  assert.equal(reconcileCharge({ clientAmount: 6994, mode: 'effective', quote: quote(7000, 10000) }).ok, false);
});
