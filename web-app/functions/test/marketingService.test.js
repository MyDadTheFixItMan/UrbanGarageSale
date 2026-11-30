// The owner-approval control, through the real service code (lib/marketing/service.js) against an
// in-memory Firestore and Storage: a post is published only after the owner approved that exact
// content and image, and any change afterwards blocks it.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createDb, createBucket, Timestamp, FieldValue } = require('./fakeFirestore');
const { createMarketing } = require('../lib/marketing/service');
const posts = require('../lib/marketing/posts');

const OWNER = { uid: 'owner-uid', email: 'admin@urbangaragesales.com.au' };
// A tiny but valid-looking JPEG: the right magic bytes, padded past the minimum size.
const jpeg = (fill = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, fill)]);

let env;
let fetchCalls;
beforeEach(() => {
    env = { ...process.env };
    process.env.META_PAGE_ACCESS_TOKEN = 'page-token';
    fetchCalls = [];
    global.fetchOriginal = global.fetch;
    global.fetch = async (url, init) => {
        fetchCalls.push({ url, init });
        return { ok: true, status: 200, json: async () => ({ id: 'photo1', post_id: 'page_post1' }) };
    };
});
afterEach(() => {
    process.env = env;
    global.fetch = global.fetchOriginal;
});

function setup(envOverrides = {}) {
    const db = createDb();
    const bucket = createBucket();
    const emails = [];
    const marketing = createMarketing({
        db, FieldValue, Timestamp, bucket: () => bucket, logger: { info() {}, warn() {}, error() {} },
        getAnthropic: () => { throw new Error('not used'); },
        sendEmail: async (m) => { emails.push(m); return true; },
        audit: async () => {},
        appUrl: 'https://urbangaragesales.com.au',
        adminEmail: 'admin@urbangaragesales.com.au',
        env: { MARKETING_PUBLISH_ENABLED: 'true', META_PAGE_ID: 'page1', ...envOverrides },
    });
    return { db, bucket, emails, marketing };
}

const POST_ID = 'AbCdEfGhIjKlMnOp';
async function addPost(db, { scheduledInMs = -60000, ...extra } = {}) {
    const { post } = posts.validateDraft({
        platform: 'facebook', scheduled_for: '2026-12-05T08:00', campaign: 'Launch', caption: 'Weekend sales near you', hashtags: ['GarageSale'],
        link_path: '/', graphic: { template: 'weekend', headline: 'This weekend', subline: '', cta: 'Find sales', area_label: 'Geelong' },
        audience: 'buyers', target_area: 'Geelong, VIC',
    }, new Date('2026-11-29T00:00:00Z'));
    await db.collection('marketing').doc('hq').collection('posts').doc(POST_ID).set({
        ...post,
        link_url: 'https://urbangaragesales.com.au/?utm_content=' + POST_ID,
        scheduled_for: Timestamp.fromMillis(Date.now() + scheduledInMs),
        status: posts.STATUS.PENDING,
        version: 1,
        approval: null,
        ...extra,
    });
    return db.collection('marketing').doc('hq').collection('posts').doc(POST_ID);
}

const approve = (marketing, extra = {}) => marketing.reviewPost(OWNER, { postId: POST_ID, version: 1, action: 'approve', imageBase64: jpeg().toString('base64'), ...extra });

test('nothing is published before the owner approves', async () => {
    const { db, marketing } = setup();
    await addPost(db);
    await marketing.publishDue();
    assert.equal(fetchCalls.length, 0);
});

test('approve records who, when, what and the image, then the publisher posts it', async () => {
    const { db, bucket, marketing } = setup();
    const ref = await addPost(db);
    const result = await approve(marketing);
    assert.deepEqual(result, { ok: true, status: 'approved' });

    const approved = (await ref.get()).data();
    assert.equal(approved.approval.by_uid, OWNER.uid);
    assert.equal(approved.approval.by_email, OWNER.email);
    assert.ok(approved.approval.at.toDate() instanceof Date);
    assert.equal(approved.approval.version, 1);
    assert.equal(approved.approval.image_sha256, posts.sha256(jpeg()));
    assert.ok(bucket.files.has(approved.approval.image_path), 'the approved image is stored');
    const history = await ref.collection('history').get();
    assert.equal(history.docs[0].data().action, 'approve');
    assert.equal(history.docs[0].data().content.caption, 'Weekend sales near you');

    await marketing.publishDue();
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].url, /graph\.facebook\.com\/.*\/page1\/photos/);
    assert.doesNotMatch(fetchCalls[0].url, /page-token/);
    const body = new URLSearchParams(fetchCalls[0].init.body);
    assert.equal(body.get('caption'), 'Weekend sales near you\n\n#GarageSale');
    assert.match(body.get('url'), /^https:\/\/firebasestorage\.googleapis\.com\/.*token=/, 'Meta fetches the approved image file');
    const published = (await ref.get()).data();
    assert.equal(published.status, 'published');
    assert.equal(published.published.platform_post_id, 'page_post1');

    await marketing.publishDue();
    assert.equal(fetchCalls.length, 1, 'never posted twice');
});

test('a post changed after approval is blocked, not published', async () => {
    const { db, marketing } = setup();
    const ref = await addPost(db);
    await approve(marketing);
    await ref.update({ caption: 'Sneaky edit after approval' });
    await marketing.publishDue();
    assert.equal(fetchCalls.length, 0);
    const blocked = (await ref.get()).data();
    assert.equal(blocked.status, 'publish_failed');
    assert.equal(blocked.approval, null);
    assert.match(blocked.publish_error, /content changed after approval/);
});

test('an image swapped after approval is blocked', async () => {
    const { db, bucket, marketing } = setup();
    const ref = await addPost(db);
    await approve(marketing);
    const path = (await ref.get()).data().approval.image_path;
    bucket.files.set(path, { bytes: jpeg(9) });
    await marketing.publishDue();
    assert.equal(fetchCalls.length, 0);
    assert.equal((await ref.get()).data().status, 'publish_failed');
});

test('an approval for an older version is refused', async () => {
    const { db, marketing } = setup();
    await addPost(db, { version: 2 });
    const result = await approve(marketing);
    assert.equal(result.error, 'failed-precondition');
    assert.match(result.message, /changed since you opened it/);
});

test('approval needs a real JPEG image', async () => {
    const { db, marketing } = setup();
    await addPost(db);
    const result = await approve(marketing, { imageBase64: Buffer.from('<svg>').toString('base64') });
    assert.equal(result.error, 'invalid-argument');
});

test('posts are not published before their time', async () => {
    const { db, marketing } = setup();
    await addPost(db, { scheduledInMs: 3600000 });
    await approve(marketing);
    await marketing.publishDue();
    assert.equal(fetchCalls.length, 0);
});

test('with publishing switched off, approved posts wait', async () => {
    const { db, marketing } = setup({ MARKETING_PUBLISH_ENABLED: 'false' });
    await addPost(db);
    await approve(marketing);
    const result = await marketing.publishDue();
    assert.match(result.skipped, /switched off/);
    assert.equal(fetchCalls.length, 0);
});

test('reject and request changes need no image; changes need notes', async () => {
    const { db, marketing } = setup();
    const ref = await addPost(db);
    assert.equal((await marketing.reviewPost(OWNER, { postId: POST_ID, version: 1, action: 'request_changes', notes: '' })).error, 'invalid-argument');
    assert.deepEqual(await marketing.reviewPost(OWNER, { postId: POST_ID, version: 1, action: 'request_changes', notes: 'Mention Lara' }), { ok: true, status: 'changes_requested' });
    assert.equal((await ref.get()).data().last_decision.notes, 'Mention Lara');
    assert.deepEqual(await marketing.reviewPost(OWNER, { postId: POST_ID, version: 1, action: 'reject', notes: 'Off brand' }), { ok: true, status: 'rejected' });
    await marketing.publishDue();
    assert.equal(fetchCalls.length, 0);
});

test('a failed publish is recorded, emailed, and not retried without a new approval', async () => {
    const { db, emails, marketing } = setup();
    const ref = await addPost(db);
    await approve(marketing);
    global.fetch = async (url, init) => {
        fetchCalls.push({ url, init });
        return { ok: false, status: 400, json: async () => ({ error: { message: 'Invalid token' } }) };
    };
    await marketing.publishDue();
    await marketing.publishDue();
    assert.equal(fetchCalls.length, 1);
    const failed = (await ref.get()).data();
    assert.equal(failed.status, 'publish_failed');
    assert.match(failed.publish_error, /Invalid token/);
    assert.equal(emails.length, 1);
});

test('Pinterest posts are approved, then marked as posted by hand', async () => {
    const { db, marketing } = setup();
    await addPost(db, { platform: 'pinterest', auto_publish: false });
    await approve(marketing);
    await marketing.publishDue();
    assert.equal(fetchCalls.length, 0);
    assert.deepEqual(await marketing.reviewPost(OWNER, { postId: POST_ID, version: 1, action: 'mark_posted' }), { ok: true, status: 'posted_manually' });
});

test('sign-up source is recorded once (first touch) and only as tags', async () => {
    const { db, marketing } = setup();
    assert.deepEqual(await marketing.recordSignup('u1', { source: 'facebook', medium: 'social', campaign: 'launch', content: POST_ID, landing: '/' }), { recorded: true });
    assert.deepEqual(await marketing.recordSignup('u1', { source: 'instagram' }), { recorded: false });
    assert.equal((await db.collection('marketing').doc('hq').collection('attribution').doc('u1').get()).data().source, 'facebook');
    assert.deepEqual(await marketing.recordSignup('u2', { source: '<script>' }), { recorded: false });
});

test('status shows switches and connections, never secret values', () => {
    const { marketing } = setup();
    const status = marketing.status();
    assert.equal(status.facebookConnected, true);
    assert.equal(status.instagramConnected, false);
    assert.ok(!JSON.stringify(status).includes('page-token'));
});

test('agent requests: cached shared prefix, structured answers, fallbacks, web search continues after a pause', async () => {
    const { makeAsk } = require('../lib/marketing/service');
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const sent = [];
    const replies = [
        { stop_reason: 'pause_turn', content: [{ type: 'text', text: 'searching' }], usage: { input_tokens: 100, output_tokens: 10, server_tool_use: { web_search_requests: 2 } } },
        { stop_reason: 'end_turn', content: [{ type: 'text', text: 'notes' }], usage: { input_tokens: 50, output_tokens: 5, cache_read_input_tokens: 40 } },
    ];
    const client = { beta: { messages: { stream: (params) => { sent.push(structuredClone(params)); return { finalMessage: async () => replies.shift() }; } } } };
    const ask = makeAsk(() => client, 'claude-opus-5-5');
    const { message, usage } = await ask({ system: ['brief', 'data'], task: 'research', effort: 'high', webSearch: true });
    assert.equal(message.stop_reason, 'end_turn');
    assert.equal(sent.length, 2, 'continued after pause_turn');
    assert.equal(sent[1].messages[1].role, 'assistant');
    assert.deepEqual(usage, { input_tokens: 150, output_tokens: 15, cache_creation_input_tokens: 0, cache_read_input_tokens: 40, server_tool_use: { web_search_requests: 2 } });
    const first = sent[0];
    assert.equal(first.model, 'claude-opus-5-5');
    assert.equal(first.system[0].cache_control, undefined);
    assert.deepEqual(first.system[1].cache_control, { type: 'ephemeral' });
    assert.equal(first.fallbacks, 'default');
    assert.deepEqual(first.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(first.tools[0].type, 'web_search_20260209');
    assert.equal(first.thinking, undefined, 'Opus 5.5 thinks adaptively; no disabled/budget setting is sent');

    replies.push({ stop_reason: 'end_turn', content: [], usage: {} });
    await ask({ system: ['b', 'd'], task: 't', effort: 'medium', schema: { type: 'object' } });
    assert.deepEqual(sent[2].output_config, { effort: 'medium', format: { type: 'json_schema', schema: { type: 'object' } } });
    assert.equal(sent[2].tools, undefined);

    process.env.ANTHROPIC_API_KEY = 'not-configured';
    await assert.rejects(ask({ system: ['b'], task: 't', effort: 'low' }), /no Claude API key/);
});

test('a whole weekly cycle through the real service: reads, agents, saves, spend, email, then approval', async () => {
    const agents = require('../lib/marketing/agents');
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const db = createDb();
    const bucket = createBucket();
    const emails = [];
    // Real-looking records, including personal fields the run must not pass on.
    await db.collection('users').doc('u1').set({ full_name: 'Alice Smith', email: 'alice@example.com', phone: '0400000000', address: '1 Secret St', suburb: 'Geelong', state: 'VIC', postcode: '3220', created_date: new Date().toISOString() });
    await db.collection('users').doc('test-seed-listings').set({ suburb: 'Geelong', state: 'VIC', created_date: new Date().toISOString() });
    await db.collection('garageSales').doc('l1').set({ user_id: 'u1', status: 'active', suburb: 'Geelong', state: 'VIC', postcode: '3220', address: '1 Secret St', created_at: Timestamp.now(), end_date: '2099-01-01' });
    await db.collection('garageSales').doc('t1').set({ user_id: 'test-seed-listings', status: 'active', suburb: 'Geelong', state: 'VIC', created_at: Timestamp.now() });

    const roleOf = (task) => Object.keys(agents.AGENTS).find((id) => task.startsWith(agents.AGENTS[id].role));
    const answer = (obj) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }], usage: { input_tokens: 1000, output_tokens: 500 } });
    const inMelbourne = (days) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(Date.now() + days * 86400000)).replace(' ', 'T');
    const prompts = [];
    const client = { beta: { messages: { stream: (params) => {
        const task = params.messages[0].content;
        prompts.push(params.system.map((b) => b.text).join('\n') + task);
        const role = roleOf(task);
        let reply;
        if (role === 'director') reply = answer({ headline: 'One live sale', summary: 's', objectives: [{ objective: 'More Geelong sellers', metric: 'sellers', area: 'Geelong, VIC', baseline: 1, target: 5, by: '2026-12-31' }], priorities: [], conflicts_resolved: [], social_brief: 'sellers', report_markdown: '# Weekly\nOne live sale.' });
        else if (role === 'social') reply = answer({ summary: 'plan', briefs: [{ platform: 'facebook', scheduled_for: inMelbourne(2), campaign: 'Geelong', objective: 'o', audience: 'sellers', target_area: 'Geelong, VIC', angle: 'a', link_path: '/CreateListing', reason: 'r' }], video_concepts: [] });
        else if (role === 'creative') reply = answer({ posts: [{ brief_index: 0, platform: 'facebook', scheduled_for: inMelbourne(2), campaign: 'Geelong', caption: 'Clear the shed', hashtags: ['Geelong'], link_path: '/CreateListing', graphic: { template: 'declutter', headline: 'Clear the shed', subline: '', cta: 'List your sale', area_label: 'Geelong' }, objective: 'o', audience: 'sellers', target_area: 'Geelong, VIC', expected_outcome: 'e', rationale: 'r' }] });
        else reply = answer({ summary: `${role} ok`, findings: [], recommendations: [] });
        return { finalMessage: async () => reply };
    } } } };
    const marketing = createMarketing({
        db, FieldValue, Timestamp, bucket: () => bucket, logger: { info() {}, warn() {}, error() {} },
        getAnthropic: () => client, sendEmail: async (m) => { emails.push(m); return true; }, audit: async () => {},
        appUrl: 'https://urbangaragesales.com.au', adminEmail: 'admin@urbangaragesales.com.au', env: {},
    });

    const result = await marketing.runCycle('weekly', 'owner-uid');
    assert.equal(result.ok, true);
    assert.equal(result.posts, 1);

    // The AI never received personal details, only figures.
    const allPrompts = prompts.join('\n');
    for (const secret of ['Alice', 'alice@example.com', '0400000000', 'Secret St']) assert.ok(!allPrompts.includes(secret), `${secret} reached the AI`);
    assert.match(allPrompts, /Geelong, VIC/);

    const hq = db.collection('marketing').doc('hq');
    const state = (await hq.get()).data();
    assert.equal(state.running, undefined, 'run lock released');
    assert.ok(state.spend.usd > 0);
    assert.equal(state.last_runs.weekly.ok, true);
    const [snap] = (await hq.collection('snapshots').get()).docs;
    assert.equal(snap.data().snapshot.users.total, 1, 'test seller left out');
    assert.equal(snap.data().ranking[0].town, 'Geelong, VIC');
    const [run] = (await hq.collection('runs').get()).docs;
    assert.equal(run.data().objectives[0].target, 5);
    assert.equal(emails.length, 1);
    assert.match(emails[0].subject, /Weekly marketing report/);

    // The drafted post waits for approval, then publishes once approved.
    const [postDoc] = (await hq.collection('posts').get()).docs;
    assert.equal(postDoc.data().status, 'pending_approval');
    const reviewed = await marketing.reviewPost(OWNER, { postId: postDoc.id, version: 1, action: 'approve', imageBase64: jpeg().toString('base64') });
    assert.equal(reviewed.status, 'approved');

    // A second run at the same time is refused by the lock.
    await hq.set({ running: { cadence: 'daily', since: Timestamp.now() } }, { merge: true });
    assert.deepEqual(await marketing.runCycle('daily'), { skipped: 'another run is in progress' });
});
