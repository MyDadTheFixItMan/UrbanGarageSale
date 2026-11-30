const { test } = require('node:test');
const assert = require('node:assert/strict');
const metrics = require('../lib/marketing/metrics');
const regions = require('../lib/marketing/regions');

const NOW = new Date('2026-11-29T00:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000);

const user = (id, created, suburb = 'Geelong', state = 'VIC', postcode = '3220') => ({ id, created, suburb, state, postcode });
const listing = (id, user_id, status, created, suburb = 'Geelong', state = 'VIC', extra = {}) => ({ id, user_id, status, created, suburb, state, postcode: '3220', sale_type: 'garage_sale', end_date: '2026-12-31', ...extra });

test('counts users, sellers, listings and growth from records only', () => {
    const data = {
        users: [user('a', daysAgo(2)), user('b', daysAgo(10)), user('c', daysAgo(40)), user('d', daysAgo(45), 'Ballarat', 'VIC', '3350'), user('e', null, '', '')],
        listings: [
            listing('1', 'a', 'active', daysAgo(1)),
            listing('2', 'a', 'completed', daysAgo(20)),
            listing('3', 'b', 'draft', daysAgo(3)),
            listing('4', 'c', 'pending_approval', daysAgo(35)),
        ],
        payments: [{ amount: 10, status: 'completed', created: daysAgo(1) }, { amount: 10, status: 'refunded', created: daysAgo(2) }],
        signups: [{ id: 'a', source: 'facebook', medium: 'social', campaign: 'launch' }],
    };
    const s = metrics.buildSnapshot(data, NOW);
    assert.equal(s.users.total, 5);
    assert.equal(s.users.new30, 2);
    assert.equal(s.users.newPrev30, 2);
    assert.equal(s.users.growth30Pct, 0);
    assert.equal(s.users.withoutTown, 1);
    assert.equal(s.listings.submitted, 3);
    assert.equal(s.listings.live, 1);
    assert.equal(s.listings.unfinished, 1);
    assert.equal(s.sellers.total, 2);
    assert.equal(s.sellers.repeat, 1);
    assert.equal(s.sellers.listingsPerSeller, 1.5);
    assert.equal(s.sellers.userToSellerPct, 40);
    assert.equal(s.revenue.totalAud, 10);
    assert.equal(s.revenue.paidListings, 1);
    const fb = s.attribution.find((r) => r.source === 'facebook');
    assert.deepEqual([fb.registrations, fb.sellers, fb.listings], [1, 1, 2]);
    const direct = s.attribution.find((r) => r.source === 'direct');
    assert.equal(direct.registrations, 4);
    assert.ok(s.notMeasured.length > 0, 'says what it cannot measure');
    assert.equal(s.users.daily.length, 30);
});

test('empty data gives zeros and no invented growth', () => {
    const s = metrics.buildSnapshot({ users: [], listings: [] }, NOW);
    assert.equal(s.users.total, 0);
    assert.equal(s.users.growth30Pct, null);
    assert.equal(s.sellers.userToSellerPct, null);
    assert.deepEqual(s.towns, []);
});

test('test sellers and their listings are left out', () => {
    const data = { users: [user('real', daysAgo(1)), user('test-seed-listings', daysAgo(1))], listings: [listing('1', 'test-seed-listings', 'active', daysAgo(1)), listing('2', 'real', 'active', daysAgo(1))] };
    const out = metrics.withoutTestData(data, ['test-seed-listings']);
    assert.deepEqual(out.users.map((u) => u.id), ['real']);
    assert.deepEqual(out.listings.map((l) => l.id), ['2']);
});

test('towns merge differently typed suburb names', () => {
    const s = metrics.buildSnapshot({ users: [user('a', daysAgo(1), 'ocean grove'), user('b', daysAgo(1), ' Ocean  Grove ', 'vic')], listings: [] }, NOW);
    assert.equal(s.towns.length, 1);
    assert.equal(s.towns[0].town, 'Ocean Grove, VIC');
    assert.equal(s.towns[0].users, 2);
});

test('regional ranking flags seller gaps, buyer gaps and decline', () => {
    const base = { postcodes: [], newUsersPrev30: 0, live: 0 };
    const ranked = regions.rankTowns([
        { ...base, town: 'Geelong, VIC', state: 'VIC', users: 500, newUsers30: 40, sellers: 3, listings: 3, listings30: 1, listingsPrev30: 1 },
        { ...base, town: 'Ballarat, VIC', state: 'VIC', users: 2, newUsers30: 0, sellers: 0, listings: 0, listings30: 0, listingsPrev30: 0 },
        { ...base, town: 'Bendigo, VIC', state: 'VIC', users: 4, newUsers30: 1, sellers: 3, listings: 6, listings30: 3, listingsPrev30: 3 },
        { ...base, town: 'Torquay, VIC', state: 'VIC', users: 30, newUsers30: 2, sellers: 6, listings: 12, listings30: 1, listingsPrev30: 6 },
        { ...base, town: 'Lara, VIC', state: 'VIC', users: 20, newUsers30: 5, sellers: 5, listings: 8, listings30: 4, listingsPrev30: 3 },
    ]);
    const by = Object.fromEntries(ranked.map((t) => [t.town.split(',')[0], t]));
    assert.equal(by.Geelong.status, 'seller_gap');
    assert.equal(by.Geelong.audience, 'sellers');
    assert.equal(by.Ballarat.status, 'no_activity');
    assert.equal(by.Bendigo.status, 'buyer_gap');
    assert.equal(by.Torquay.status, 'declining');
    assert.equal(by.Lara.status, 'strong');
    assert.equal(ranked[0].town, 'Geelong, VIC', 'highest potential first');
    const attention = regions.townsNeedingAttention(ranked).map((t) => t.town.split(',')[0]);
    assert.ok(!attention.includes('Lara'));
    assert.deepEqual(attention.slice(0, 3).sort(), ['Bendigo', 'Geelong', 'Torquay']);
});

test('potential is not just population', () => {
    const quietBigTown = regions.growthPotential({ users: 60, newUsers30: 0, sellers: 30, listings: 0 });
    const busySmallTown = regions.growthPotential({ users: 15, newUsers30: 10, sellers: 1, listings: 2 });
    assert.ok(busySmallTown > quietBigTown);
});
