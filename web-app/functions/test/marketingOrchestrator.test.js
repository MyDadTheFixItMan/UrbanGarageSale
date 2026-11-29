// The whole marketing team in one cycle, with a fake Claude and an in-memory store.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runCycle } = require('../lib/marketing/orchestrator');

const NOW = new Date('2026-11-29T00:00:00Z');
const text = (obj) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] });
const usage = { input_tokens: 10000, output_tokens: 2000 };

const specialist = { summary: 's', findings: [{ finding: 'f', basis: 'measured', evidence: 'users.total = 3' }], recommendations: [] };
const director = { headline: 'Early days', summary: 'sum', objectives: [], priorities: [{ title: 'Seller push in Geelong', detail: 'd', audience: 'sellers', area: 'Geelong, VIC', priority: 'high', basis: 'measured', evidence: 'e', expected_outcome: 'o', owner_approval_needed: false, approval_reason: '' }], conflicts_resolved: [], social_brief: 'Focus on sellers', report_markdown: '# Report' };
const post = (i, extra = {}) => ({ brief_index: i, platform: 'facebook', scheduled_for: '2026-12-05T08:00', campaign: 'Launch', caption: `Post ${i}`, hashtags: ['GarageSale'], link_path: '/', graphic: { template: 'weekend', headline: `Headline ${i}`, subline: '', cta: 'Find sales', area_label: '' }, objective: 'o', audience: 'buyers', target_area: 'Geelong, VIC', expected_outcome: 'e', rationale: 'r', ...extra });
const brief = { platform: 'facebook', scheduled_for: '2026-12-05T08:00', campaign: 'Launch', objective: 'o', audience: 'buyers', target_area: 'Geelong', angle: 'a', link_path: '/', reason: 'r' };

function harness({ answers = {}, memory = {}, budgetUsd = 100, spent = 0 } = {}) {
    const calls = [];
    const saved = { posts: [], revisions: [], run: null, snapshot: null };
    let n = 0;
    const deps = {
        now: NOW,
        siteUrl: 'https://urbangaragesales.com.au',
        model: 'claude-opus-5-5',
        excludedSellerIds: ['test-seed-listings'],
        budgetUsd,
        spentThisMonthUsd: spent,
        loadData: async () => ({
            users: [{ id: 'u1', created: NOW, suburb: 'Geelong', state: 'VIC' }, { id: 'test-seed-listings', created: NOW, suburb: 'Geelong', state: 'VIC' }],
            listings: [{ id: 'l1', user_id: 'test-seed-listings', status: 'active', created: NOW, suburb: 'Geelong', state: 'VIC' }],
            payments: [],
            signups: [],
        }),
        loadMemory: async () => memory,
        ask: async (req) => {
            calls.push(req);
            const key = req.agentId === 'creative' && req.task.includes('<posts_to_revise>') ? 'revision' : req.agentId;
            const answer = answers[key];
            if (answer instanceof Error) throw answer;
            return { message: answer ?? text(specialist), usage };
        },
        store: {
            newPostId: () => `post${++n}`,
            saveSnapshot: async (snapshot) => { saved.snapshot = snapshot; },
            savePosts: async (list) => { saved.posts.push(...list); },
            revisePost: async (id, p, what) => { saved.revisions.push({ id, p, what }); },
            saveRun: async (run) => { saved.run = run; },
        },
    };
    return { deps, calls, saved };
}

const happy = {
    director: text(director),
    social: text({ summary: 'plan', briefs: [brief, brief], video_concepts: [] }),
    creative: text({ posts: [post(0), post(1)] }),
};

test('daily cycle: measure, Director, Social, Creative, posts saved for approval', async () => {
    const { deps, calls, saved } = harness({ answers: happy });
    const run = await runCycle('daily', deps);
    assert.deepEqual(calls.map((c) => c.agentId), ['director', 'social', 'creative']);
    assert.equal(run.ok, true);
    assert.equal(saved.posts.length, 2);
    assert.match(saved.posts[0].link_url, /utm_content=post1/);
    assert.equal(saved.snapshot.users.total, 1, 'the test seller is left out of the figures');
    assert.equal(saved.snapshot.listings.total, 0, 'test listings are left out of the figures');
    assert.equal(run.headline, 'Early days');
    assert.ok(run.costUsd > 0);
    // Every agent sees the same cached prefix: the company brief, then the business data.
    for (const c of calls) {
        assert.equal(c.system.length, 2);
        assert.match(c.system[1], /<business_data>/);
    }
    assert.match(calls[1].task, /Focus on sellers/, "the Director's brief reaches the social specialist");
});

test('weekly cycle: four specialists report before the Director, who sees their reports', async () => {
    const { deps, calls } = harness({ answers: happy });
    await runCycle('weekly', deps);
    const order = calls.map((c) => c.agentId);
    assert.deepEqual(order.slice(0, 4).sort(), ['acquisition', 'analytics', 'onboarding', 'regional']);
    assert.equal(order[4], 'director');
    assert.match(calls[4].task, /Data Analytics and Business Intelligence Specialist/);
    assert.match(calls[4].task, /users.total = 3/);
});

test('monthly cycle adds web research', async () => {
    const { deps, calls } = harness({ answers: { ...happy, competitor: text('## Notes\nSources: ...') } });
    const run = await runCycle('monthly', deps);
    const research = calls.find((c) => c.agentId === 'competitor');
    assert.equal(research.webSearch, true);
    assert.match(run.competitorNotes, /Notes/);
});

test('one agent failing is recorded and the rest carry on', async () => {
    const { deps, saved } = harness({ answers: { ...happy, acquisition: new Error('overloaded') } });
    const run = await runCycle('weekly', deps);
    assert.equal(run.ok, false);
    assert.match(run.steps.find((s) => s.agent === 'acquisition').error, /overloaded/);
    assert.equal(saved.posts.length, 2);
    assert.ok(run.report);
});

test('bad drafts are dropped, not saved', async () => {
    const { deps, saved } = harness({ answers: { ...happy, creative: text({ posts: [post(0, { link_path: 'https://phishing.example' }), post(1)] }) } });
    const run = await runCycle('daily', deps);
    assert.equal(saved.posts.length, 1);
    assert.equal(run.rejectedDrafts.length, 1);
    assert.match(run.rejectedDrafts[0].problems[0], /not an allowed page/);
});

test('no new drafts while the approval queue is full', async () => {
    const waiting = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, status: 'pending_approval' }));
    const { deps, calls, saved } = harness({ answers: happy, memory: { posts: waiting } });
    await runCycle('daily', deps);
    assert.deepEqual(calls.map((c) => c.agentId), ['director']);
    assert.equal(saved.posts.length, 0);
});

test('the monthly budget stops the run before more calls are made', async () => {
    const { deps, calls, saved } = harness({ answers: happy, budgetUsd: 1, spent: 1 });
    const run = await runCycle('daily', deps);
    assert.equal(calls.length, 0);
    assert.equal(run.budgetStopped, true);
    assert.equal(saved.posts.length, 0);
    assert.ok(saved.run, 'the run is still recorded');
});

test("posts the owner sent back are revised with the owner's notes", async () => {
    const memory = { postsToRevise: [{ post_id: 'old1', owner_notes: 'Less shouty, mention Lara', caption: 'BUY NOW' }] };
    const { deps, calls, saved } = harness({ answers: { ...happy, revision: text({ revisions: [{ post_id: 'old1', post: post(0, { caption: 'Calmer, Lara' }), what_changed: 'Toned down' }, { post_id: 'not-asked', post: post(0), what_changed: 'x' }] }) }, memory });
    const run = await runCycle('daily', deps);
    const revisionCall = calls.find((c) => c.task.includes('<posts_to_revise>'));
    assert.match(revisionCall.task, /Less shouty, mention Lara/);
    assert.deepEqual(saved.revisions.map((r) => r.id), ['old1'], 'only posts that were sent back are changed');
    assert.match(saved.revisions[0].p.link_url, /utm_content=old1/);
    assert.deepEqual(run.revisedPostIds, ['old1']);
});
