// The owner's launch brief: phases, the expansion threshold, weekend figures, retention cohorts,
// and how they reach the agents and the posts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const plan = require('../lib/marketing/launchPlan');
const metrics = require('../lib/marketing/metrics');
const { launchContext, runCycle } = require('../lib/marketing/orchestrator');
const { createDb, createBucket, Timestamp, FieldValue } = require('./fakeFirestore');
const { createMarketing } = require('../lib/marketing/service');

test('phases follow the brief\'s dates', () => {
    const at = (day) => plan.phaseOn(day).id;
    assert.equal(at('2026-11-29'), 'foundations');
    assert.equal(at('2026-11-30'), 'teasers');
    assert.equal(at('2026-12-20'), 'teasers');
    assert.equal(at('2026-12-21'), 'holiday');
    assert.equal(at('2027-01-03'), 'holiday');
    assert.equal(at('2027-01-04'), 'sellers');
    assert.equal(at('2027-01-18'), 'buzz');
    assert.equal(at('2027-01-31'), 'buzz');
    assert.equal(at('2027-02-01'), 'launch');
    assert.equal(at('2027-06-01'), 'launch');
});

test('plan status counts down to launch and names the next phase', () => {
    const status = plan.planStatus('2026-11-30');
    assert.equal(status.daysToLaunch, 63);
    assert.equal(status.phase.name, 'Phase 1: soft teasers');
    assert.equal(status.phase.campaignPrefix, 'teaser');
    assert.deepEqual(status.nextPhase, { name: 'Holiday lull', from: '2026-12-21' });
    assert.equal(plan.planStatus('2027-02-01').launched, true);
});

test('a later launch date moves the phases with it', () => {
    assert.equal(plan.phaseOn('2027-02-01', '2027-03-01').id, 'sellers');
    assert.equal(plan.phaseOn('2027-03-01', '2027-03-01').id, 'launch');
});

test('post targets follow the phase, and holiday posts are planned before the break', () => {
    assert.equal(plan.postTarget('2026-11-30').posts, 4, 'Phase 1: 3-4 a week');
    const before = plan.postTarget('2026-12-14');
    assert.equal(before.until, '2027-01-03', 'from 14 Dec the plan covers the whole holiday lull');
    assert.equal(before.posts, 8);
    assert.equal(plan.postTarget('2027-01-20').posts, 7, 'daily countdown in Phase 3');
});

test('target suburbs are tidied or refused', () => {
    assert.equal(plan.normaliseSuburb('brunswick vic'), 'Brunswick, VIC');
    assert.equal(plan.normaliseSuburb('  Ocean grove ,  Vic '), 'Ocean Grove, VIC');
    assert.equal(plan.normaliseSuburb('Brunswick'), null);
    assert.equal(plan.normaliseSuburb('<script>, VIC'), null);
});

const sale = (id, suburb, start, end, status = 'active', user = 'u1') => ({ id, user_id: user, status, suburb, state: 'VIC', start_date: start, end_date: end, created: new Date('2026-11-01') });

test('weekend table: sales on the coming weekend and a typical recent weekend', () => {
    // Monday 30 November 2026: the coming weekend is 5-6 December.
    const table = metrics.weekendTable([
        sale('a', 'Brunswick', '2026-12-05', '2026-12-05'),
        sale('b', 'Brunswick', '2026-12-06', '2026-12-06'),
        sale('c', 'Brunswick', '2026-12-07', '2026-12-07'), // a Monday: not on the weekend
        sale('d', 'Brunswick', '2026-11-28', '2026-11-29', 'completed'),
        sale('e', 'Brunswick', '2026-11-21', '2026-11-22', 'completed'),
        sale('f', 'Brunswick', '2026-12-05', '2026-12-05', 'pending_approval'),
    ], '2026-11-30');
    assert.equal(table.nextWeekend, '2026-12-05');
    const brunswick = table.towns.find((t) => t.town === 'Brunswick, VIC');
    assert.equal(brunswick.nextWeekend, 2);
    assert.deepEqual(brunswick.last4, [1, 1, 0, 0]);
    assert.equal(brunswick.typical, 0.5);
});

test('retention cohorts count saving or listing in weeks 1, 2, 4, 8 and 12', () => {
    const now = new Date('2026-12-30T00:00:00Z');
    const signup = new Date('2026-11-02T01:00:00Z'); // a Monday in Melbourne
    const users = [{ id: 'a', created: signup }, { id: 'b', created: signup }];
    const events = [
        { user_id: 'a', created: new Date(signup.getTime() + 2 * 86400000) }, // week 1
        { user_id: 'b', created: new Date(signup.getTime() + 9 * 86400000) }, // week 2
        { user_id: 'a', created: new Date(signup.getTime() + 22 * 86400000) }, // week 4
    ];
    const [row] = metrics.cohorts(users, events, now);
    assert.equal(row.users, 2);
    assert.equal(row.week1, 50);
    assert.equal(row.week2, 50);
    assert.equal(row.week4, 50);
    assert.equal(row.week8, 0);
    assert.equal(row.week12, null, 'week 12 has not ended yet');
});

test('activation: sellers listed a sale, buyers saved one', () => {
    const now = new Date('2026-11-30T00:00:00Z');
    const s = metrics.buildSnapshot({
        users: [{ id: 'u1', created: now }, { id: 'u2', created: now }, { id: 'u3', created: now }, { id: 'u4', created: now }],
        listings: [sale('l1', 'Brunswick', '2026-12-05', '2026-12-05')],
        favourites: [{ user_id: 'u2', created: now }, { user_id: 'u2', created: now }, { user_id: 'u3', created: now }],
    }, now);
    assert.deepEqual(s.activation, { sellers: 1, sellerRatePct: 25, buyers: 2, buyerRatePct: 50, favourites: 3 });
});

test('launch context: target suburbs against 15, sellers first, cost per user by channel', () => {
    const snapshot = {
        day: '2026-11-30',
        users: { total: 10 },
        sellers: { total: 2 },
        revenuePerSellerAud: 10,
        attribution: [{ source: 'facebook', registrationsThisMonth: 4 }, { source: 'direct', registrationsThisMonth: 6 }],
        weekends: { towns: [{ town: 'Brunswick, VIC', nextWeekend: 3, typical: 16, last4: [16, 16, 16, 16] }] },
    };
    const ctx = launchContext(snapshot, { settings: { targetSuburbs: ['Brunswick, VIC', 'Coburg, VIC'], adWeeklyCapAud: 100 }, adSpend: { bySource: { facebook: 40 } } });
    assert.deepEqual(ctx.targetSuburbWeekends.map((t) => [t.suburb, t.typicalWeekend, t.meetsThreshold]), [['Brunswick, VIC', 16, true], ['Coburg, VIC', 0, false]]);
    assert.equal(ctx.sellersFirst, true, 'Coburg is below 15, so sellers still come first');
    assert.deepEqual(ctx.cac, [{ source: 'facebook', spendAud: 40, registrationsThisMonth: 4, costPerUserAud: 10, costAboveValue: true }]);
    assert.equal(ctx.valuePerUserAudEstimate, 2);
    assert.equal(ctx.phase.id, 'teasers');
    assert.equal(launchContext(snapshot, {}).targetSuburbs, 'not set by the owner yet');
});

test('posts get <phase>-<theme> campaigns, organic links, and only switched-on platforms', async () => {
    const now = new Date('2026-11-30T00:00:00Z');
    const answer = (obj) => ({ message: { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }] }, usage: {} });
    const post = (platform, when, campaign) => ({ brief_index: 0, platform, scheduled_for: when, campaign, caption: 'c', hashtags: [], link_path: '/', graphic: { template: 'weekend', headline: 'h', subline: '', cta: '', area_label: '' }, objective: 'o', audience: 'sellers', target_area: 'Brunswick, VIC', expected_outcome: 'e', rationale: 'r' });
    const saved = [];
    const prompts = [];
    await runCycle('daily', {
        now, siteUrl: 'https://urbangaragesales.com.au', model: 'claude-opus-5-5', budgetUsd: 10, spentThisMonthUsd: 0,
        loadData: async () => ({ users: [], listings: [] }),
        loadMemory: async () => ({ settings: { targetSuburbs: ['Brunswick, VIC'], platforms: ['facebook'] } }),
        ask: async (req) => {
            prompts.push(req.system.join('\n') + req.task);
            if (req.agentId === 'director') return answer({ headline: 'h', summary: 's', objectives: [], priorities: [], conflicts_resolved: [], social_brief: 'b', report_markdown: '' });
            if (req.agentId === 'social') return answer({ summary: 's', briefs: [{}, {}, {}], video_concepts: [] });
            return answer({ posts: [post('facebook', '2026-12-03T19:00', 'The hunt is broken'), post('facebook', '2026-12-21T09:00', 'holiday-declutter'), post('instagram', '2026-12-04T08:00', 'x')] });
        },
        store: { newPostId: () => `p${saved.length + 1}`, saveSnapshot: async () => {}, savePosts: async (l) => saved.push(...l), revisePost: async () => {}, saveRun: async () => {} },
    });
    assert.deepEqual(saved.map((p) => p.campaign), ['teaser-the-hunt-is-broken', 'holiday-declutter']);
    const url = new URL(saved[0].link_url);
    assert.equal(url.searchParams.get('utm_medium'), 'organic');
    assert.equal(url.searchParams.get('utm_campaign'), 'teaser-the-hunt-is-broken');
    assert.ok(prompts.some((t) => t.includes('"Brunswick, VIC"') && t.includes('Phase 1: soft teasers')), 'agents see the phase and the target suburbs');
    assert.ok(prompts.some((t) => t.includes('Only use these platforms: facebook')));
});

test('owner settings: saved, tidied, validated and passed to the agents', async () => {
    const db = createDb();
    const marketing = createMarketing({
        db, FieldValue, Timestamp, bucket: () => createBucket(), logger: { info() {}, warn() {}, error() {} },
        getAnthropic: () => null, sendEmail: async () => true, audit: async () => {}, appUrl: 'https://x', adminEmail: 'a@x', env: {},
    });
    assert.deepEqual(await marketing.saveSettings('owner', { targetSuburbs: ['brunswick vic', 'Coburg, VIC'], adBudgetTotalAud: '5000', adWeeklyCapAud: 250 }), { ok: true });
    assert.deepEqual(await marketing.saveSettings('owner', { platforms: ['facebook', 'instagram'], adSpendBySource: { facebook: 120, google: '' } }), { ok: true });
    const state = (await db.collection('marketing').doc('hq').get()).data();
    assert.deepEqual(state.settings, { targetSuburbs: ['Brunswick, VIC', 'Coburg, VIC'], adBudgetTotalAud: 5000, adWeeklyCapAud: 250, platforms: ['facebook', 'instagram'] });
    assert.deepEqual(state.adSpend.bySource, { facebook: 120 });
    assert.equal((await marketing.saveSettings('owner', { targetSuburbs: ['Brunswick'] })).error, 'invalid-argument');
    assert.equal((await marketing.saveSettings('owner', { platforms: ['myspace'] })).error, 'invalid-argument');
    assert.equal((await marketing.saveSettings('owner', { adWeeklyCapAud: -5 })).error, 'invalid-argument');
    assert.equal((await marketing.saveSettings('owner', {})).error, 'invalid-argument');
    assert.equal(marketing.status().launchDate, '2027-02-01');
});
