// Social media posts drafted by the marketing agents, and the owner's approval of them.
//
// The one hard rule: nothing is published unless the owner approved that exact content. An
// approval stores a fingerprint of everything that goes out (platform, time, wording, hashtags,
// link and the image's own bytes). The publisher recomputes the fingerprint just before posting
// and refuses if it differs, so any change after approval, by an agent or anyone else, needs a
// new approval.
// Pure functions, unit tested in functions/test/marketingPosts.test.js.
const crypto = require('node:crypto');

// Platforms the agents write posts for. Facebook and Instagram are published through the Meta
// Graph API once connected; Pinterest posts are approved here and then posted by hand (download
// the image, copy the wording) until its API is connected. TikTok and YouTube need finished video,
// which the agents can't make, so they appear as video concepts in reports instead of posts.
const PLATFORMS = ['facebook', 'instagram', 'pinterest'];
const AUTO_PUBLISH_PLATFORMS = ['facebook', 'instagram'];

const AUDIENCES = ['buyers', 'sellers', 'both'];

// The branded image templates the dashboard draws (web-app/src/pages/admin/marketing/postGraphic.js).
const GRAPHIC_TEMPLATES = ['weekend', 'declutter', 'treasure', 'seller_howto', 'town_spotlight', 'seasonal'];

const LIMITS = {
    caption: { facebook: 2000, instagram: 2000, pinterest: 500 },
    hashtags: { facebook: 5, instagram: 15, pinterest: 10 },
    headline: 48,
    subline: 90,
    cta: 28,
    areaLabel: 40,
    shortText: 400,
    maxDaysAhead: 21,
};

const STATUS = {
    PENDING: 'pending_approval',
    CHANGES_REQUESTED: 'changes_requested',
    REJECTED: 'rejected',
    APPROVED: 'approved',
    PUBLISHING: 'publishing',
    PUBLISHED: 'published',
    PUBLISH_FAILED: 'publish_failed',
    POSTED_MANUALLY: 'posted_manually',
};

// The owner's three choices, and the states each may be made from.
const REVIEW_ACTIONS = {
    approve: { from: [STATUS.PENDING], to: STATUS.APPROVED },
    reject: { from: [STATUS.PENDING, STATUS.CHANGES_REQUESTED, STATUS.APPROVED, STATUS.PUBLISH_FAILED], to: STATUS.REJECTED },
    request_changes: { from: [STATUS.PENDING, STATUS.APPROVED, STATUS.PUBLISH_FAILED], to: STATUS.CHANGES_REQUESTED },
    // For platforms posted by hand (Pinterest for now): the owner posted the approved image and words.
    mark_posted: { from: [STATUS.APPROVED], to: STATUS.POSTED_MANUALLY },
};

// Pages a post may link to. Everything else is refused, so a post can't send people off the site.
const LINK_PATTERNS = [
    /^\/$/,
    /^\/garage-sales\/[a-z]{2,3}\/[a-z0-9-]{1,60}$/,
    /^\/(CreateListing|About|Login)$/,
];

const str = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function cleanHashtags(list, max) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
        const tag = String(raw ?? '').replace(/^#+/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
        if (!tag || seen.has(tag.toLowerCase())) continue;
        seen.add(tag.toLowerCase());
        out.push(tag);
        if (out.length >= max) break;
    }
    return out;
}

// "2026-12-05T09:00" in Melbourne time -> Date. Works across daylight saving changes.
function melbourneLocalToDate(local) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local ?? ''));
    if (!m) return null;
    const [, y, mo, d, h, mi] = m.map(Number);
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(guess));
    const get = (type) => Number(parts.find((p) => p.type === type).value);
    const shown = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    const date = new Date(guess - (shown - guess));
    return Number.isNaN(date.getTime()) ? null : date;
}

function slug(value) {
    return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'general';
}

// The link that goes in the post, tagged so registrations and listings can be traced back to it,
// following the brief's convention: source = platform, medium = organic (unpaid post),
// campaign = <phase>-<theme>, content = the post (the variant).
function trackedLink(siteUrl, path, { platform, campaign, postId }) {
    const url = new URL(path, siteUrl);
    url.searchParams.set('utm_source', platform);
    url.searchParams.set('utm_medium', 'organic');
    url.searchParams.set('utm_campaign', slug(campaign));
    url.searchParams.set('utm_content', postId);
    return url.toString();
}

/**
 * Checks and tidies a post an agent proposed. Returns { post } or { problems } (never both).
 * @param {any} draft the agent's post (see agents.js POST_SCHEMA)
 * @param {Date} now
 */
function validateDraft(draft, now = new Date()) {
    const problems = [];
    const platform = PLATFORMS.includes(draft?.platform) ? draft.platform : null;
    if (!platform) problems.push(`unknown platform "${draft?.platform}"`);
    const when = melbourneLocalToDate(draft?.scheduled_for);
    if (!when) problems.push('scheduled_for is not a Melbourne date and time (YYYY-MM-DDTHH:mm)');
    else if (when.getTime() < now.getTime() + 60 * 60 * 1000) problems.push('scheduled_for is less than an hour away');
    else if (when.getTime() > now.getTime() + LIMITS.maxDaysAhead * 86400000) problems.push(`scheduled_for is more than ${LIMITS.maxDaysAhead} days away`);

    const caption = str(draft?.caption, 5000);
    if (!caption) problems.push('caption is empty');
    if (platform && caption.length > LIMITS.caption[platform]) problems.push(`caption is longer than ${LIMITS.caption[platform]} characters for ${platform}`);

    const linkPath = str(draft?.link_path, 120) || '/';
    if (!LINK_PATTERNS.some((re) => re.test(linkPath))) problems.push(`link_path "${linkPath}" is not an allowed page`);

    const g = draft?.graphic || {};
    const graphic = {
        template: GRAPHIC_TEMPLATES.includes(g.template) ? g.template : 'weekend',
        headline: str(g.headline, LIMITS.headline),
        subline: str(g.subline, LIMITS.subline),
        cta: str(g.cta, LIMITS.cta),
        area_label: str(g.area_label, LIMITS.areaLabel),
    };
    if (!graphic.headline) problems.push('graphic headline is empty');

    if (problems.length) return { problems };
    return {
        post: {
            platform,
            scheduled_for: when,
            scheduled_local: draft.scheduled_for,
            caption,
            hashtags: cleanHashtags(draft.hashtags, LIMITS.hashtags[platform]),
            link_path: linkPath,
            graphic,
            objective: str(draft.objective, LIMITS.shortText),
            audience: AUDIENCES.includes(draft.audience) ? draft.audience : 'both',
            target_area: str(draft.target_area, 100) || 'Australia',
            expected_outcome: str(draft.expected_outcome, LIMITS.shortText),
            rationale: str(draft.rationale, 1000),
            campaign: str(draft.campaign, 80) || 'General',
            auto_publish: AUTO_PUBLISH_PLATFORMS.includes(platform),
        },
    };
}

// The exact wording that goes out: caption, then hashtags.
function postText(post) {
    const tags = (post.hashtags || []).map((t) => `#${t}`).join(' ');
    return tags ? `${post.caption}\n\n${tags}` : post.caption;
}

const toIso = (value) => {
    if (value instanceof Date) return value.toISOString();
    if (value?.toDate) return value.toDate().toISOString();
    return String(value ?? '');
};

// Fingerprint of everything that is published. imageSha256 is the hash of the image file itself.
function contentFingerprint(post, imageSha256) {
    const content = [
        post.platform,
        toIso(post.scheduled_for),
        postText(post),
        post.link_url || '',
        // Fixed key order: Firestore doesn't promise to return map keys in the order written.
        ['template', 'headline', 'subline', 'cta', 'area_label'].map((k) => post.graphic?.[k] ?? ''),
        imageSha256 || '',
    ];
    return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function sha256(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Whether the owner may take `action` on a post as it is now. `seenVersion` is the version shown
 * on their screen; a newer version means the content changed and they must look again.
 */
function reviewProblem(post, action, seenVersion) {
    const rule = REVIEW_ACTIONS[action];
    if (!rule) return 'Unknown action';
    if (!post) return 'Post not found';
    if (post.version !== seenVersion) return 'This post has changed since you opened it. Please look at the new version.';
    if (!rule.from.includes(post.status)) return `A post that is ${String(post.status).replace(/_/g, ' ')} can't be changed that way.`;
    return null;
}

/**
 * Whether the publisher may post this now. Returns null if so, or the reason not.
 * @param {any} post
 * @param {string} currentFingerprint contentFingerprint of the post as stored now
 */
function publishProblem(post, currentFingerprint, now = new Date()) {
    if (post?.status !== STATUS.APPROVED) return 'not approved';
    const approval = post.approval;
    if (!approval?.fingerprint || !approval.by_uid || !approval.at) return 'no approval record';
    if (approval.version !== post.version) return 'approval is for another version';
    if (approval.fingerprint !== currentFingerprint) return 'content changed after approval';
    const when = post.scheduled_for?.toDate ? post.scheduled_for.toDate() : post.scheduled_for;
    if (!(when instanceof Date) || when > now) return 'not due yet';
    return null;
}

module.exports = {
    PLATFORMS,
    AUTO_PUBLISH_PLATFORMS,
    AUDIENCES,
    GRAPHIC_TEMPLATES,
    LIMITS,
    STATUS,
    REVIEW_ACTIONS,
    LINK_PATTERNS,
    cleanHashtags,
    melbourneLocalToDate,
    slug,
    trackedLink,
    validateDraft,
    postText,
    contentFingerprint,
    sha256,
    reviewProblem,
    publishProblem,
};
