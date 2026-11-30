// Pure helpers for the Marketing tab: labels, groupings and the figures shown. No React or
// Firebase, so they are unit tested directly (src/__tests__/marketingView.test.js).

// The team, with the launch brief's roles each one holds.
export const AGENTS = [
    { id: 'director', name: 'AI Marketing Director', brief: 'Coordinator', job: 'Runs the launch timeline, sets objectives and priorities, settles disagreements, keeps the approval queue moving, writes your Monday report.', cadence: 'Every cycle' },
    { id: 'analytics', name: 'Data Analytics & BI', brief: 'Analytics, Web & SEO', job: 'Measures sign-ups, sellers, live sales per suburb per weekend, activation, retention and cost per user; drafts page titles, suburb page copy, waitlist and Google Business Profile copy.', cadence: 'Measures daily; analysis weekly and monthly' },
    { id: 'social', name: 'Social Media', brief: 'Content & Social', job: 'Plans posts to the phase (3-4 a week now, daily countdown in late January) and writes Google Veo video scripts and prompts.', cadence: 'Every cycle' },
    { id: 'creative', name: 'Creative & Content', brief: 'Content & Social', job: 'Writes the finished posts and their branded images; revises posts you send back.', cadence: 'Every cycle' },
    { id: 'onboarding', name: 'Seller Onboarding', brief: 'Seller Recruitment', job: 'Outreach plan per suburb, Facebook group post drafts for you to post, noticeboard flyers, outreach scripts, the "list free at launch" offer.', cadence: 'Weekly and monthly' },
    { id: 'acquisition', name: 'User Acquisition', brief: 'Ads, Email & Retention', job: 'Drafts ad campaigns for your approval (never spends) and the emails each phase needs; flags channels whose cost per user is above their value.', cadence: 'Weekly and monthly' },
    { id: 'regional', name: 'Regional Growth', brief: 'Go deep, not wide', job: 'Tracks each target suburb against 15 live sales a weekend; says when and where to expand.', cadence: 'Weekly and monthly' },
    { id: 'competitor', name: 'Competitor & Market Research', brief: 'Research', job: 'Researches the Australian second-hand market and partners like Garage Sale Trail on the web.', cadence: 'Monthly' },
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
    const adSpend = state?.adSpend?.month === month ? state.adSpend.bySource || {} : null;
    return {
        usd, budget, pct: budget ? Math.min(100, Math.round((usd / budget) * 100)) : null,
        advertisingAud: adSpend ? Object.values(adSpend).reduce((a, b) => a + b, 0) : null,
        adSpendBySource: adSpend || {},
    };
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

export const DRAFT_KIND_LABEL = {
    facebook_group_post: 'Facebook group post (you post it)',
    outreach_script: 'Outreach script',
    flyer_text: 'Noticeboard flyer',
    email_draft: 'Email draft',
    ad_campaign: 'Ad campaign (needs your approval to run)',
    landing_page_copy: 'Page copy',
    seo_meta: 'Page titles and descriptions',
    business_profile_copy: 'Google Business Profile',
    app_store_copy: 'App store listing',
    tracking_plan: 'Tracking plan',
    other: 'Other',
};

// Drafts and video ads from recent runs, newest first, without repeats.
export function recentDrafts(runs, count = 6) {
    const seen = new Set();
    const drafts = [];
    const videos = [];
    for (const run of runs.slice(0, count)) {
        for (const d of run.drafts || []) {
            const key = `${d.kind}|${d.title}`.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            drafts.push({ ...d, at: run.at });
        }
        for (const v of run.videoConcepts || []) {
            const key = `video|${v.title}`.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            videos.push({ ...v, at: run.at });
        }
    }
    return { drafts, videos };
}

// The target suburbs against the expansion threshold, from the latest snapshot.
export const EXPANSION_THRESHOLD = 15;
export function targetSuburbRows(snapshot, settings) {
    const towns = new Map((snapshot?.snapshot?.weekends?.towns || []).map((t) => [t.town, t]));
    return (settings?.targetSuburbs || []).map((suburb) => {
        const t = towns.get(suburb) || { nextWeekend: 0, typical: 0 };
        return { suburb, nextWeekend: t.nextWeekend, typical: t.typical, ready: t.typical >= EXPANSION_THRESHOLD };
    });
}

const csvCell = (value) => {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// The brief's links log: every tracked link the team made, as CSV.
export function linksCsv(posts) {
    const rows = [['created', 'scheduled', 'platform', 'campaign', 'status', 'link']];
    for (const p of posts) {
        if (!p.link_url) continue;
        rows.push([toDate(p.created_at)?.toISOString() ?? '', toDate(p.scheduled_for)?.toISOString() ?? '', p.platform, p.campaign, p.status, p.link_url]);
    }
    rows.push(['', '', 'poster', 'seller-qr', 'every printed sign', 'https://www.urbangaragesales.com.au/ListingDetails?id=<listing>&utm_source=poster&utm_medium=poster&utm_campaign=seller-qr']);
    rows.push(['', '', 'weekly_email', 'retention-weekly', 'every Friday email', 'https://www.urbangaragesales.com.au/?utm_source=weekly_email&utm_medium=email&utm_campaign=retention-weekly']);
    return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}

// "Phase 1: soft teasers · 63 days to launch"
export function phaseLine(run) {
    const launch = run?.launch;
    if (!launch?.phase) return null;
    const days = launch.daysToLaunch;
    return `${launch.phase.name} · ${days > 0 ? `${days} day${days === 1 ? '' : 's'} to launch` : 'launched'}`;
}
