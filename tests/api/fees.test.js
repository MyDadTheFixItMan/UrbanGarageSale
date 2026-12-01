// Unit tests for the optional Urban Garage Sales fee on card sales (node:test, no extra dependencies).
import test from 'node:test';
import assert from 'node:assert/strict';
import { appFeeCents, appFeeSettings } from '../../api/_shared/fees.js';

test('there is no platform fee unless one is configured (Square charges sellers its own fee)', () => {
  assert.deepEqual(appFeeSettings({}), { percent: 0, fixedCents: 0 });
  assert.equal(appFeeCents(10000, appFeeSettings({})), 0);
});

test('a configured fee is a percentage plus a fixed amount', () => {
  const settings = appFeeSettings({ URBAN_PAY_APP_FEE_PERCENT: '1', URBAN_PAY_APP_FEE_FIXED_CENTS: '10' });
  assert.equal(appFeeCents(10000, settings), 110); // A$100: 1% + 10c
  assert.equal(appFeeCents(2050, settings), 31); // A$20.50: 20.5c rounds to 21c, + 10c
});

test('nonsense or extreme settings are ignored or capped', () => {
  assert.deepEqual(appFeeSettings({ URBAN_PAY_APP_FEE_PERCENT: 'lots', URBAN_PAY_APP_FEE_FIXED_CENTS: '-5' }), { percent: 0, fixedCents: 0 });
  assert.deepEqual(appFeeSettings({ URBAN_PAY_APP_FEE_PERCENT: '50', URBAN_PAY_APP_FEE_FIXED_CENTS: '999' }), { percent: 10, fixedCents: 100 });
});

test('the fee never takes more than half a sale (Square refuses fees over 60-90%)', () => {
  const settings = { percent: 10, fixedCents: 100 };
  assert.equal(appFeeCents(50, settings), 25);
  assert.equal(appFeeCents(1, settings), 0);
});
