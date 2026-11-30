const { test } = require('node:test');
const assert = require('node:assert/strict');
const posts = require('../lib/marketing/posts');

const NOW = new Date('2026-11-29T00:00:00Z'); // 11am in Melbourne (daylight saving)

const draft = (extra = {}) => ({
    platform: 'facebook',
    scheduled_for: '2026-12-05T08:00',
    campaign: 'Geelong sellers',
    caption: 'Got a shed full of stuff? List your garage sale.',
    hashtags: ['#GarageSale', 'Geelong', 'garagesale', 'bad tag!'],
    link_path: '/garage-sales/vic/geelong',
    graphic: { template: 'declutter', headline: 'Clear the shed, fill the wallet', subline: 'List your sale', cta: 'List your sale', area_label: 'Geelong' },
    objective: 'More sellers in Geelong',
    audience: 'sellers',
    target_area: 'Geelong, VIC',
    expected_outcome: 'A few new listings (estimate)',
    rationale: 'Geelong has users but few sellers',
    ...extra,
});

test('a good draft is accepted and tidied', () => {
    const { post, problems } = posts.validateDraft(draft(), NOW);
    assert.equal(problems, undefined);
    assert.equal(post.scheduled_for.toISOString(), '2026-12-04T21:00:00.000Z', '8am Melbourne in daylight saving is 9pm UTC the day before');
    assert.deepEqual(post.hashtags, ['GarageSale', 'Geelong', 'badtag'], 'duplicates and symbols removed');
    assert.equal(post.auto_publish, true);
});

test('bad drafts are refused with reasons', () => {
    const cases = [
        [{ platform: 'myspace' }, /platform/],
        [{ scheduled_for: '2026-11-29T11:30' }, /less than an hour/],
        [{ scheduled_for: '2027-03-01T09:00' }, /more than/],
        [{ scheduled_for: 'tomorrow' }, /Melbourne date/],
        [{ link_path: 'https://evil.example/' }, /not an allowed page/],
        [{ link_path: '/garage-sales/vic/../../admin' }, /not an allowed page/],
        [{ caption: '' }, /caption is empty/],
        [{ platform: 'pinterest', caption: 'x'.repeat(600) }, /longer than 500/],
        [{ graphic: { template: 'weekend', headline: '' } }, /headline/],
    ];
    for (const [change, reason] of cases) {
        const { post, problems } = posts.validateDraft(draft(change), NOW);
        assert.equal(post, undefined, JSON.stringify(change));
        assert.match(problems.join('; '), reason);
    }
});

test('Melbourne local time converts in winter too', () => {
    assert.equal(posts.melbourneLocalToDate('2026-07-04T09:00').toISOString(), '2026-07-03T23:00:00.000Z');
});

test('tracked links carry the post id for attribution', () => {
    const url = new URL(posts.trackedLink('https://urbangaragesales.com.au', '/garage-sales/vic/geelong', { platform: 'facebook', campaign: 'Geelong Sellers!', postId: 'abc123' }));
    assert.equal(url.pathname, '/garage-sales/vic/geelong');
    assert.equal(url.searchParams.get('utm_source'), 'facebook');
    assert.equal(url.searchParams.get('utm_medium'), 'organic');
    assert.equal(url.searchParams.get('utm_campaign'), 'geelong-sellers');
    assert.equal(url.searchParams.get('utm_content'), 'abc123');
});

const stored = () => {
    const { post } = posts.validateDraft(draft(), NOW);
    return { ...post, link_url: 'https://urbangaragesales.com.au/?utm_content=x', status: posts.STATUS.PENDING, version: 1 };
};

test('fingerprint changes with any published detail and ignores map key order', () => {
    const p = stored();
    const base = posts.contentFingerprint(p, 'img');
    assert.equal(base, posts.contentFingerprint({ ...p, graphic: { area_label: p.graphic.area_label, cta: p.graphic.cta, subline: p.graphic.subline, headline: p.graphic.headline, template: p.graphic.template } }, 'img'));
    assert.notEqual(base, posts.contentFingerprint({ ...p, caption: `${p.caption}!` }, 'img'));
    assert.notEqual(base, posts.contentFingerprint({ ...p, hashtags: ['Other'] }, 'img'));
    assert.notEqual(base, posts.contentFingerprint({ ...p, platform: 'instagram' }, 'img'));
    assert.notEqual(base, posts.contentFingerprint({ ...p, scheduled_for: new Date(p.scheduled_for.getTime() + 60000) }, 'img'));
    assert.notEqual(base, posts.contentFingerprint({ ...p, link_url: 'https://elsewhere.example' }, 'img'));
    assert.notEqual(base, posts.contentFingerprint({ ...p, graphic: { ...p.graphic, headline: 'Different' } }, 'img'));
    assert.notEqual(base, posts.contentFingerprint(p, 'other-image'));
    // Firestore Timestamps and Dates give the same fingerprint.
    assert.equal(base, posts.contentFingerprint({ ...p, scheduled_for: { toDate: () => p.scheduled_for } }, 'img'));
});

test('the owner can only act on the version they saw, from allowed states', () => {
    const p = stored();
    assert.equal(posts.reviewProblem(p, 'approve', 1), null);
    assert.match(posts.reviewProblem(p, 'approve', 0), /changed since you opened it/);
    assert.match(posts.reviewProblem({ ...p, status: 'rejected' }, 'approve', 1), /can't be changed/);
    assert.match(posts.reviewProblem({ ...p, status: 'published' }, 'reject', 1), /can't be changed/);
    assert.match(posts.reviewProblem(p, 'delete', 1), /Unknown action/);
    assert.equal(posts.reviewProblem({ ...p, status: 'approved' }, 'request_changes', 1), null, 'an approval can be withdrawn before publishing');
});

test('publishing needs a matching approval and a due time', () => {
    const p = stored();
    const fp = posts.contentFingerprint(p, 'img');
    const approved = { ...p, status: 'approved', approval: { fingerprint: fp, by_uid: 'owner', at: new Date(), version: 1 } };
    const later = new Date(p.scheduled_for.getTime() + 1000);
    assert.equal(posts.publishProblem(approved, fp, later), null);
    assert.equal(posts.publishProblem(approved, fp, NOW), 'not due yet');
    assert.equal(posts.publishProblem({ ...approved, status: 'pending_approval' }, fp, later), 'not approved');
    assert.equal(posts.publishProblem({ ...approved, approval: null }, fp, later), 'no approval record');
    assert.equal(posts.publishProblem({ ...approved, version: 2 }, fp, later), 'approval is for another version');
    const edited = { ...approved, caption: 'Changed after approval' };
    assert.equal(posts.publishProblem(edited, posts.contentFingerprint(edited, 'img'), later), 'content changed after approval');
    assert.equal(posts.publishProblem(approved, posts.contentFingerprint(p, 'swapped-image'), later), 'content changed after approval');
});

test('post text is the caption then the hashtags', () => {
    assert.equal(posts.postText({ caption: 'Hi', hashtags: ['A', 'B'] }), 'Hi\n\n#A #B');
    assert.equal(posts.postText({ caption: 'Hi', hashtags: [] }), 'Hi');
});
