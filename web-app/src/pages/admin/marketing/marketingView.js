// Pure helpers for the Marketing tab: labels, groupings and the figures shown. No React or
// Firebase, so they are unit tested directly (src/__tests__/marketingView.test.js).

export const AGENTS = [
    { id: 'director', name: 'AI Marketing Director', job: 'Sets objectives and priorities, settles disagreements, writes your reports.', cadence: 'Every cycle' },
    { id: 'analytics', name: 'Data Analytics & BI', job: 'Measures users, sellers, listings, towns and campaign results from the database.', cadence: 'Measures daily; analysis weekly and monthly' },
    { id: 'social', name: 'Social Media Specialist', job: 'Plans posts: platform, time, audience, town; suggests video ideas.', cadence: 'Every cycle' },
    { id: 'creative', name: 'Creative & Content', job: 'Writes the finished posts and their branded images; revises posts you send back.', cadence: 'Every cycle' },
    { id: 'acquisition', name: 'User Acquisition', job: 'Grows registrations, with separate plans for buyers and sellers.', cadence: 'Weekly and monthly' },
    { id: 'regional', name: 'Regional Growth', job: 'Ranks towns by growth potential and plans for the ones that need attention.', cadence: 'Ranks daily; plans weekly and monthly' },
    { id: 'onboarding', name: 'Seller Onboarding', job: 'Finds what stops people listing and local partners who can bring sellers.', cadence: 'Weekly and monthly' },
    { id: 'competitor', name: 'Competitor & Market Research', job: 'Researches the Australian second-hand market on the web.', cadence: 'Monthly' },
];

export const POST_STATUS = {
    pending_approval: { label: 'Waiting for you', tone: 'amber' },
    changes_requested: { label: 'Being revised', tone: 'blue' },
    approved: { label: 'Approved', tone: 'green' },
    publishing: { label: 'Publishing', tone: 'green' },
    published: { label: 'Published', tone: 'navy' },
    posted_manually: { label: 'Posted by hand', tone: 'navy' },
    publish_failed: { label: 'Publish failed', tone: 'red' },
    rejected: { label: 'Rejected', tone: 'slate' },
};

export const PLATFORM_LABEL = { facebook: 'Facebook', instagram: 'Instagram', pinterest: 'Pinterest' };
export const AUDIENCE_LABEL = { buyers: 'Buyers', sellers: 'Sellers', both: 'Buyers and sellers' };

export const toDate = (value) => (value?.toDate ? value.toDate() : value instanceof Date ? value : value ? new Date(value) : null);

export function formatWhen(value) {
    const date = toDate(value);
    if (!date || Number.isNaN(date.getTime())) return '–';
    return new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(date);
}

// Posts split into the tab's groups.
export function groupPosts(list) {
    const by = (statuses) => list.filter((p) => statuses.includes(p.status));
    return {
        waiting: by(['pending_approval']).sort((a, b) => (toDate(a.scheduled_for) ?? 0) - (toDate(b.scheduled_for) ?? 0)),
        upcoming: by(['approved', 'publishing', 'changes_requested', 'publish_failed']),
        done: by(['published', 'posted_manually', 'rejected']),
    };
}

// What happens to a post once approved, for the approval card.
export function approvalNote(post, status, now = new Date()) {
    if (post.platform === 'pinterest' || post.auto_publish === false) return 'Pinterest isn\'t connected: once approved, download the image and post it yourself, then mark it posted.';
    const connected = post.platform === 'facebook' ? status?.facebookConnected : status?.instagramConnected;
    if (!connected) return `${PLATFORM_LABEL[post.platform]} isn't connected yet, so an approved post waits until it is.`;
    if (!status?.publishEnabled) return 'Publishing is switched off (MARKETING_PUBLISH_ENABLED), so an approved post waits.';
    const when = toDate(post.scheduled_for);
    if (when && when <= now) return 'Its time has passed: it will be published within 15 minutes of approval.';
    return `It will be published automatically at ${formatWhen(post.scheduled_for)}.`;
}

const growthText = (pct) => (pct === null || pct === undefined ? 'no earlier figure to compare' : `${pct > 0 ? '+' : ''}${pct}% on the 30 days before`);

// The Overview tiles. Every value here is measured; nothing is estimated.
export function overviewTiles(snapshot, state) {
    const s = snapshot?.snapshot;
    if (!s) return [];
    const audience = state?.audience || {};
    const followers = [audience.facebookFollowers, audience.instagramFollowers].filter((n) => typeof n === 'number');
    return [
        { label: 'Registered users', value: s.users.total, note: `${s.users.new30} new in 30 days (${growthText(s.users.growth30Pct)})` },
        { label: 'Sellers', value: s.sellers.total, note: s.sellers.userToSellerPct === null ? 'no users yet' : `${s.sellers.userToSellerPct}% of users have listed a sale` },
        { label: 'Sales listed', value: s.listings.submitted, note: `${s.listings.new30} in 30 days (${growthText(s.listings.growth30Pct)})` },
        { label: 'Live sales now', value: s.listings.live, note: `${s.listings.unfinished} started but not finished` },
        { label: 'Repeat sellers', value: s.sellers.repeat, note: s.sellers.listingsPerSeller === null ? '–' : `${s.sellers.listingsPerSeller} sales per seller` },
        { label: 'Social audience', value: followers.length ? followers.reduce((a, b) => a + b, 0) : '–', note: followers.length ? 'Facebook + Instagram followers' : 'not connected yet' },
    ];
}

// Spend this month against the budget.
export function spendSummary(state, status, now = new Date()) {
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit' }).format(now);
    const usd = state?.spend?.month === month ? state.spend.usd : 0;
    const budget = status?.budgetUsd ?? null;
    return { usd, budget, pct: budget ? Math.min(100, Math.round((usd / budget) * 100)) : null, advertisingAud: state?.advertising?.month === month ? state.advertising.aud : null };
}

// Per-post results: platform engagement (from Meta) next to what the site measured.
export function campaignRows(snapshot) {
    return (snapshot?.snapshot?.attribution || []).map((r) => ({ ...r, label: r.source === 'direct' ? 'Direct / unknown' : `${r.source}${r.campaign !== '(none)' ? ` · ${r.campaign}` : ''}` }));
}

// Recommendations from the latest run of each cadence, newest first, without repeats.
export function latestPriorities(runs) {
    const seen = new Set();
    const out = [];
    for (const run of runs) {
        for (const p of run.priorities || []) {
            const key = p.title.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ ...p, cadence: run.cadence, at: run.at });
        }
    }
    return out;
}
