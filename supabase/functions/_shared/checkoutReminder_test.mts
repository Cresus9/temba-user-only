import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buyerKeys, parseConfig, planReminders, reminderUrl, formatEventDay, emailHtml, emailText, emailSubject, pushCopy,
  unsubSignature, verifyUnsub, unsubscribeLinks, b64urlDecode, isQuietHour, maskEmail, DEFAULT_CONFIG,
  type Candidate, type ReminderConfig,
} from './checkoutReminder.ts';

const NOW = new Date('2026-12-15T12:00:00Z'); // 12:00 in Ouagadougou (UTC+0)
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60000).toISOString();
const cand = (o: Partial<Candidate> = {}): Candidate => ({
  order_id: 'o1', user_id: null, event_id: 'ev1', created_at: minutesAgo(45), status: 'CANCELLED', total: 5000,
  email: 'a@example.com', event_title: 'Festival de la Zone 1', event_slug: 'zone-1', event_image: null,
  event_day: '2026-12-19', event_venue: 'Place de la Nation', event_city: 'Ouagadougou',
  has_push_token: false, covered_by_app_pipeline: false, push_allowed: true, ...o,
});
const ON: ReminderConfig = { ...DEFAULT_CONFIG, emailEnabled: true, pushEnabled: true, dryRun: false };

test('config defaults: everything OFF and dry-run ON when settings are missing or malformed', () => {
  assert.deepEqual(parseConfig([]), DEFAULT_CONFIG);
  assert.equal(DEFAULT_CONFIG.emailEnabled, false);
  assert.equal(DEFAULT_CONFIG.pushEnabled, false);
  assert.equal(DEFAULT_CONFIG.dryRun, true);
  const bad = parseConfig([{ key: 'checkout_reminder_email_enabled', value: 'yes' }, { key: 'checkout_reminder_dry_run', value: 'maybe' }]);
  assert.equal(bad.emailEnabled, false);
  assert.equal(bad.dryRun, true);
});
test('config reads jsonb values and clamps the window', () => {
  const c = parseConfig([
    { key: 'checkout_reminder_email_enabled', value: true }, { key: 'checkout_reminder_dry_run', value: false },
    { key: 'checkout_reminder_min_minutes', value: 5 }, { key: 'checkout_reminder_max_minutes', value: 20 },
  ]);
  assert.equal(c.emailEnabled, true);
  assert.equal(c.dryRun, false);
  assert.equal(c.minMinutes, 15);
  assert.ok(c.maxMinutes >= c.minMinutes + 15);
});
test('guest with a real email gets exactly one email', () => {
  const { send, skipped } = planReminders([cand()], ON, NOW);
  assert.equal(send.length, 1);
  assert.equal(send[0].channel, 'email');
  assert.equal(send[0].to, 'a@example.com');
  assert.equal(skipped.length, 0);
});
test('age window is 30 to 90 minutes (upper bound exclusive)', () => {
  for (const [m, ok] of [[29, false], [30, true], [89, true], [90, false], [200, false]] as const) {
    assert.equal(planReminders([cand({ created_at: minutesAgo(m) })], ON, NOW).send.length, ok ? 1 : 0, 'age ' + m);
  }
});
test('kill switch: nothing planned when both channels are off', () => {
  const off = { ...ON, emailEnabled: false, pushEnabled: false };
  const r = planReminders([cand(), cand({ order_id: 'o2', email: 'b@example.com' })], off, NOW);
  assert.equal(r.send.length, 0);
  assert.equal(r.skipped.length, 2);
});
test('checkouts already handled by the app push pipeline are skipped (no double ping)', () => {
  const r = planReminders([cand({ user_id: 'u1', has_push_token: true, covered_by_app_pipeline: true })], ON, NOW);
  assert.equal(r.send.length, 0);
  assert.equal(r.skipped[0].reason, 'handled_by_app_push_pipeline');
});
test('one reminder per buyer per run: the newest order wins', () => {
  const older = cand({ order_id: 'old', created_at: minutesAgo(80) });
  const newer = cand({ order_id: 'new', created_at: minutesAgo(40) });
  const r = planReminders([older, newer], ON, NOW);
  assert.deepEqual(r.send.map((s) => s.order_id), ['new']);
  assert.equal(r.skipped[0].reason, 'buyer_already_planned_this_run');
});
test('same account on two events still counts as one buyer (24h rule)', () => {
  const r = planReminders([cand({ user_id: 'u1', order_id: 'a', event_id: 'e1' }), cand({ user_id: 'u1', order_id: 'b', event_id: 'e2', created_at: minutesAgo(50) })], ON, NOW);
  assert.equal(r.send.length, 1);
});
test('email addresses are compared case-insensitively', () => {
  const r = planReminders([cand({ order_id: 'a', email: 'Jean@Example.com' }), cand({ order_id: 'b', email: 'jean@example.com', created_at: minutesAgo(50) })], ON, NOW);
  assert.equal(r.send.length, 1);
  assert.equal(r.send[0].to, 'jean@example.com');
});
test('app user with a push token gets push; without a token they get email', () => {
  assert.equal(planReminders([cand({ user_id: 'u1', has_push_token: true })], ON, NOW).send[0].channel, 'push');
  assert.equal(planReminders([cand({ user_id: 'u1', has_push_token: false })], ON, NOW).send[0].channel, 'email');
});
test('push is never sent in quiet hours; email still goes', () => {
  const night = new Date('2026-12-15T23:30:00Z');
  const c = cand({ user_id: 'u1', has_push_token: true, created_at: new Date(night.getTime() - 45 * 60000).toISOString() });
  assert.equal(planReminders([c], ON, night).send[0].channel, 'email');
  assert.equal(planReminders([{ ...c, email: null }], ON, night).send.length, 0);
  assert.equal(isQuietHour(6), true); assert.equal(isQuietHour(7), false); assert.equal(isQuietHour(21), false); assert.equal(isQuietHour(22), true);
});
test('no contact means no reminder (phone-only guests wait for the WhatsApp channel)', () => {
  const r = planReminders([cand({ email: null })], ON, NOW);
  assert.equal(r.send.length, 0);
  assert.equal(r.skipped[0].reason, 'no_contact');
});
test('per-run cap', () => {
  const many = Array.from({ length: 5 }, (_, i) => cand({ order_id: 'o' + i, email: i + '@example.com' }));
  const r = planReminders(many, { ...ON, maxPerRun: 2 }, NOW);
  assert.equal(r.send.length, 2);
  assert.equal(r.skipped.filter((s) => s.reason === 'per_run_cap').length, 3);
});
test('links carry the UTM codes and fall back to the event id without a slug', () => {
  assert.equal(reminderUrl(cand(), 'email'), 'https://tembas.com/e/zone-1?utm_source=reminder&utm_medium=email&utm_campaign=abandoned_checkout');
  assert.equal(reminderUrl(cand({ event_slug: null }), 'push'), 'https://tembas.com/e/ev1?utm_source=reminder&utm_medium=push&utm_campaign=abandoned_checkout');
});
test('event day is formatted from the string, not through new Date(YYYY-MM-DD)', () => {
  assert.equal(formatEventDay('2026-12-19'), 'samedi 19 décembre 2026');
  assert.equal(formatEventDay(null), '');
  assert.equal(formatEventDay('garbage'), '');
});
test('unsubscribe signature round-trips, is case-insensitive on the address and rejects tampering', async () => {
  const sig = await unsubSignature('Jean@Example.com', 'secret-1');
  assert.equal(await verifyUnsub('jean@example.com', sig, 'secret-1'), true);
  assert.equal(await verifyUnsub('other@example.com', sig, 'secret-1'), false);
  assert.equal(await verifyUnsub('jean@example.com', sig, 'secret-2'), false);
  assert.equal(await verifyUnsub('jean@example.com', '', 'secret-1'), false);
  const links = await unsubscribeLinks('Jean@Example.com', 'secret-1');
  const e = new URL(links.page).searchParams.get('e')!;
  assert.equal(b64urlDecode(e), 'jean@example.com');
  assert.ok(links.oneClick.includes('action=unsubscribe'));
});
test('email copy: French, vous, CTA, unsubscribe line, no "Gratuit", no price, no fake numbers', () => {
  const c = cand({ total: 0 });
  const url = reminderUrl(c, 'email');
  const html = emailHtml(c, url, 'https://tembas.com/rappels/desabonnement?e=x&s=y');
  const text = emailText(c, url, 'https://tembas.com/rappels/desabonnement?e=x&s=y');
  for (const s of [html, text]) {
    assert.ok(s.includes('Votre panier vous attend'));
    assert.ok(s.includes('Festival de la Zone 1'));
    assert.ok(!/gratuit/i.test(s));
    assert.ok(/Ne plus recevoir ces rappels/.test(s));
    assert.ok(s.includes('support@tembas.com'));
  }
  assert.ok(html.includes('Finaliser mon achat'));
  assert.ok(html.includes('utm_campaign=abandoned_checkout'));
  assert.ok(emailSubject(c).startsWith('Votre panier vous attend'));
});
test('email copy escapes event titles', () => {
  const html = emailHtml(cand({ event_title: '<script>alert(1)<\/script> & Co' }), 'https://tembas.com/e/x', 'https://tembas.com/u');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});
test('push copy and masking', () => {
  assert.equal(pushCopy(cand()).title, 'Votre panier vous attend');
  assert.ok(!/gratuit/i.test(pushCopy(cand({ total: 0 })).message));
  assert.equal(maskEmail('jean@example.com'), 'j***@example.com');
});

// ---- Bugbot review fixes (PR #71) ----
test('bugbot: signed-in and guest checkouts of the same person (same email) count as one buyer in a run', () => {
  const account = cand({ order_id: 'acct', user_id: 'u1', email: 'jean@example.com', created_at: minutesAgo(40) });
  const guest = cand({ order_id: 'guest', user_id: null, email: 'Jean@Example.com', created_at: minutesAgo(60) });
  const r = planReminders([guest, account], ON, NOW);
  assert.deepEqual(r.send.map((s) => s.order_id), ['acct']);
  assert.equal(r.skipped[0].reason, 'buyer_already_planned_this_run');
  assert.deepEqual(buyerKeys(account), ['u:u1', 'e:jean@example.com']);
});
test('bugbot: a checkout covered by the app pipeline reserves the buyer, so an older checkout is not reminded too', () => {
  const newerCovered = cand({ order_id: 'new', user_id: 'u1', email: 'a@example.com', covered_by_app_pipeline: true, created_at: minutesAgo(35) });
  const olderOpen = cand({ order_id: 'old', user_id: 'u1', email: 'a@example.com', created_at: minutesAgo(70) });
  const r = planReminders([olderOpen, newerCovered], ON, NOW);
  assert.equal(r.send.length, 0);
  assert.deepEqual(r.skipped.map((s) => s.reason).sort(), ['buyer_already_planned_this_run', 'handled_by_app_push_pipeline']);
});
test('bugbot: covered checkout also reserves a guest identity sharing the email', () => {
  const covered = cand({ order_id: 'new', user_id: 'u1', email: 'a@example.com', covered_by_app_pipeline: true, created_at: minutesAgo(35) });
  const guestOlder = cand({ order_id: 'old', user_id: null, email: 'a@example.com', created_at: minutesAgo(70) });
  assert.equal(planReminders([guestOlder, covered], ON, NOW).send.length, 0);
});
test('bugbot: push is not used when the user turned push off; email is used instead', () => {
  const c = cand({ user_id: 'u1', has_push_token: true, push_allowed: false });
  assert.equal(planReminders([c], ON, NOW).send[0].channel, 'email');
  assert.equal(planReminders([{ ...c, email: null }], ON, NOW).send.length, 0);
});
test('bugbot: missing push_allowed (old SQL without the column) never selects push', () => {
  const c = cand({ user_id: 'u1', has_push_token: true });
  delete (c as { push_allowed?: boolean }).push_allowed;
  assert.equal(planReminders([c], ON, NOW).send[0].channel, 'email');
});
test('push is used when the user allows push', () => {
  assert.equal(planReminders([cand({ user_id: 'u1', has_push_token: true, push_allowed: true })], ON, NOW).send[0].channel, 'push');
});
