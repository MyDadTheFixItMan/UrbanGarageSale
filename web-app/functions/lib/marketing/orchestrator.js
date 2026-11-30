// Runs one cycle of the marketing department (daily, weekly or monthly):
//   1. the Data Analytics agent measures the business (code, metrics.js),
//   2. the Regional Growth ranking is worked out (code, regions.js),
//   3. the specialists for this cycle report in parallel (AI),
//   4. the Marketing Director reads it all, sets objectives and priorities (AI),
//   5. the Social Media specialist plans posts and the Creative specialist writes them (AI),
//   6. posts the owner sent back are revised (AI), and everything is saved.
// Firestore and the Claude API come in as `deps`, so the whole team runs in tests with fakes
// (functions/test/marketingOrchestrator.test.js). One agent failing is recorded and the rest carry on.
const agents = require('./agents');
const metrics = require('./metrics');
const regions = require('./regions');
const posts = require('./posts');
const launchPlan = require('./launchPlan');

// Which specialists report in each cycle. The Director, Social and Creative agents run every cycle.
const CYCLE_SPECIALISTS = {
    daily: [],
    weekly: ['analytics', 'acquisition', 'regional', 'onboarding'],
    monthly: ['analytics', 'acquisition', 'regional', 'onboarding'],
};
const EFFORT = { daily: 'medium', weekly: 'high', monthly: 'high' };
// The most posts one cycle drafts. How many are needed comes from the launch plan's phase.
const POSTS_PER_CYCLE = { daily: 3, weekly: 10, monthly: 3 };
// No new drafts while this many are waiting for the owner, so the queue never piles up.
const MAX_WAITING_POSTS = 12;
const SPEND_SOURCES = ['facebook', 'instagram', 'google', 'tiktok', 'other'];

class BudgetReached extends Error {}

function melbourneNow(now) {
    return new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(now);
}

// The launch brief's status: phase, target suburbs against the 15-sales threshold, budget and
// cost per new user by channel. Figures are measured; values marked estimate are estimates.
function launchContext(snapshot, memory, launchDate) {
    const settings = memory.settings || {};
    const plan = launchPlan.planStatus(snapshot.day, launchDate);
    const weekendByTown = new Map((snapshot.weekends?.towns || []).map((t) => [t.town, t]));
    const targetSuburbs = settings.targetSuburbs || [];
    const targetSuburbWeekends = targetSuburbs.map((suburb) => {
        const t = weekendByTown.get(suburb) || { nextWeekend: 0, typical: 0, last4: [0, 0, 0, 0] };
        return { suburb, nextWeekend: t.nextWeekend, typicalWeekend: t.typical, last4Weekends: t.last4, meetsThreshold: t.typical >= launchPlan.EXPANSION_THRESHOLD };
    });
    // Cost per new user this month per source, against an estimate of what a user is worth.
    const spend = memory.adSpend?.bySource || {};
    const regsBySource = {};
    for (const row of snapshot.attribution || []) regsBySource[row.source] = (regsBySource[row.source] || 0) + (row.registrationsThisMonth || 0);
    const valuePerUser = snapshot.revenuePerSellerAud !== null && snapshot.users.total
        ? Math.round(snapshot.revenuePerSellerAud * (snapshot.sellers.total / snapshot.users.total) * 100) / 100 : null;
    const cac = SPEND_SOURCES.filter((src) => spend[src] > 0).map((src) => {
        const costPerUser = regsBySource[src] ? Math.round((spend[src] / regsBySource[src]) * 100) / 100 : null;
        return { source: src, spendAud: spend[src], registrationsThisMonth: regsBySource[src] || 0, costPerUserAud: costPerUser, costAboveValue: costPerUser !== null && valuePerUser !== null ? costPerUser > valuePerUser : null };
    });
    return {
        ...plan,
        goals: launchPlan.GOALS,
        threshold: launchPlan.EXPANSION_THRESHOLD,
        targetSuburbs: targetSuburbs.length ? targetSuburbs : 'not set by the owner yet',
        targetSuburbWeekends,
        sellersFirst: !targetSuburbWeekends.length || targetSuburbWeekends.some((t) => !t.meetsThreshold),
        platforms: settings.platforms?.length ? settings.platforms : ['facebook', 'instagram'],
        budget: {
            totalAud: settings.adBudgetTotalAud ?? 'not set by the owner yet',
            weeklyCapAud: settings.adWeeklyCapAud ?? 'not set by the owner yet',
            split: 'about 20% before launch (mostly sellers), 80% from launch week (mostly buyers)',
            spentThisMonthBySourceAud: Object.keys(spend).length ? spend : 'none entered',
        },
        cac,
        valuePerUserAudEstimate: valuePerUser,
        valuePerSellerAudEstimate: snapshot.revenuePerSellerAud,
        waitlist: 'There is no waitlist page yet. Until the owner opens one, posts point to the home page or the suburb pages.',
    };
}

// Posts already planned between now and the end of the horizon.
function plannedIn(memoryPosts, now, until) {
    const end = Date.parse(`${until}T23:59:59+11:00`);
    return (memoryPosts || []).filter((p) => ['pending_approval', 'approved', 'changes_requested'].includes(p.status) &&
        p.scheduled_at && Date.parse(p.scheduled_at) >= now.getTime() && Date.parse(p.scheduled_at) <= end).length;
}

// The data block the agents read: measured figures, the ranking, and memory of past work.
function agentContext({ snapshot, ranking, memory, spend, launch }) {
    // The town table is replaced by the ranking, which has the same figures plus the classification.
    const rest = { ...snapshot };
    delete rest.towns;
    return {
        measured: rest,
        regional_ranking: ranking.slice(0, 40),
        towns_needing_attention: regions.townsNeedingAttention(ranking, 10).map((t) => t.town),
        town_count: ranking.length,
        previous: memory.previousSnapshot || null,
        memory: {
            posts: memory.posts || [],
            ownerFeedback: memory.ownerFeedback || [],
            publishedPerformance: memory.publishedPerformance || [],
            lastPriorities: memory.lastPriorities || [],
            socialAudience: memory.socialAudience || null,
        },
        notMeasured: snapshot.notMeasured,
        marketing_spend: spend,
        launch,
    };
}

/**
 * @param {'daily'|'weekly'|'monthly'} cadence
 * @param {{
 *   now?: Date, siteUrl: string, model: string, excludedSellerIds?: string[],
 *   budgetUsd: number, spentThisMonthUsd: number,
 *   loadData: () => Promise<any>, loadMemory: (data: any) => Promise<any>,
 *   ask: (req: { agentId: string, system: string[], task: string, schema?: any, effort: string, webSearch?: boolean }) => Promise<{ message: any, usage: any }>,
 *   store: {
 *     newPostId: () => string,
 *     saveSnapshot: (snapshot: any, ranking: any[]) => Promise<void>,
 *     savePosts: (list: any[]) => Promise<void>,
 *     revisePost: (id: string, post: any, whatChanged: string) => Promise<void>,
 *     saveRun: (run: any) => Promise<void>,
 *   },
 * }} deps
 */
// utm_campaign is <phase>-<theme> (brief): the phase of the day the post goes out, then its theme.
function withPhaseCampaign(post, launchDate) {
    const phase = launchPlan.phaseOn(metrics.melbourneDay(post.scheduled_for), launchDate || launchPlan.LAUNCH_DATE);
    const theme = posts.slug(post.campaign).replace(new RegExp(`^${phase.campaign}-`), '');
    return { ...post, campaign: `${phase.campaign}-${theme}` };
}

async function runCycle(cadence, deps) {
    const now = deps.now || new Date();
    const steps = [];
    let spent = deps.spentThisMonthUsd || 0;

    // Calls one agent, records the step, and returns its answer (or null if it failed).
    async function step(agentId, request, read) {
        const started = Date.now();
        if (spent >= deps.budgetUsd) {
            steps.push({ agent: agentId, ok: false, error: `monthly AI budget of US$${deps.budgetUsd} reached`, costUsd: 0, ms: 0 });
            throw new BudgetReached();
        }
        try {
            const { message, usage } = await deps.ask({ agentId, effort: EFFORT[cadence], ...request });
            const costUsd = agents.costUsd(deps.model, usage);
            spent += costUsd;
            const result = read(message);
            steps.push({ agent: agentId, ok: true, costUsd, ms: Date.now() - started, inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens ?? 0, webSearches: usage?.server_tool_use?.web_search_requests ?? 0 });
            return result;
        } catch (error) {
            if (error instanceof BudgetReached) throw error;
            steps.push({ agent: agentId, ok: false, error: String(error?.message || error).slice(0, 500), costUsd: 0, ms: Date.now() - started });
            return null;
        }
    }

    // 1-2. Measure (code only).
    const raw = await deps.loadData();
    const data = metrics.withoutTestData(raw, deps.excludedSellerIds || []);
    const snapshot = metrics.buildSnapshot(data, now);
    const ranking = regions.rankTowns(snapshot.towns);
    await deps.store.saveSnapshot(snapshot, ranking);
    steps.push({ agent: 'analytics', ok: true, costUsd: 0, ms: 0, note: `measured ${data.users.length} users and ${data.listings.length} listings (${raw.listings.length - data.listings.length} test listings left out)` });

    const memory = await deps.loadMemory(data);
    const launch = launchContext(snapshot, memory, deps.launchDate || launchPlan.LAUNCH_DATE);
    const context = agentContext({ snapshot, ranking, memory, launch, spend: { aiThisMonthUsd: Math.round(spent * 100) / 100 } });
    const system = [agents.COMPANY_BRIEF, agents.businessDataBlock(context)];

    const out = { specialists: {}, director: null, social: null, posts: [], rejectedDrafts: [], revisions: [], competitorNotes: null };
    let budgetStopped = false;
    try {
        // 3. Specialists, in parallel.
        const ids = CYCLE_SPECIALISTS[cadence];
        const reports = await Promise.allSettled(ids.map((id) => step(id, { system, task: agents.specialistTask(id, cadence), schema: agents.SPECIALIST_SCHEMA }, agents.readStructured)));
        reports.forEach((r, i) => {
            if (r.status === 'fulfilled' && r.value) out.specialists[ids[i]] = r.value;
            if (r.status === 'rejected' && r.reason instanceof BudgetReached) budgetStopped = true;
        });
        if (budgetStopped) throw new BudgetReached();
        if (cadence === 'monthly') {
            out.competitorNotes = await step('competitor', { system, task: agents.COMPETITOR_TASK, webSearch: true }, agents.readText);
        }

        // 4. Director.
        out.director = await step('director', { system, task: agents.directorTask(cadence, out.specialists, out.competitorNotes), schema: agents.DIRECTOR_SCHEMA }, agents.readStructured);

        // 5. Social plan, then finished posts.
        const waiting = (memory.posts || []).filter((p) => p.status === posts.STATUS.PENDING).length;
        const target = launchPlan.postTarget(snapshot.day, deps.launchDate || launchPlan.LAUNCH_DATE);
        const room = Math.min(POSTS_PER_CYCLE[cadence], MAX_WAITING_POSTS - waiting, target.posts - plannedIn(memory.posts, now, target.until));
        out.postPlan = { target: target.posts, until: target.until, waiting, room: Math.max(0, room) };
        if (room > 0) {
            out.social = await step('social', { system, task: agents.socialTask(cadence, out.director?.social_brief, room, melbourneNow(now), { horizonEnd: target.until, platforms: launch.platforms }), schema: agents.SOCIAL_SCHEMA }, agents.readStructured);
            const briefs = (out.social?.briefs || []).slice(0, room);
            if (briefs.length) {
                const creative = await step('creative', { system, task: agents.creativeTask(briefs), schema: agents.CREATIVE_SCHEMA }, agents.readStructured);
                for (const draft of creative?.posts || []) {
                    const checked = posts.validateDraft(draft, now);
                    if (!checked.problems && !launch.platforms.includes(checked.post.platform)) checked.problems = [`${checked.post.platform} isn't switched on for the team`];
                    if (checked.problems) {
                        out.rejectedDrafts.push({ headline: draft?.graphic?.headline ?? '', problems: checked.problems });
                        continue;
                    }
                    const id = deps.store.newPostId();
                    const post = withPhaseCampaign(checked.post, deps.launchDate);
                    out.posts.push({ id, ...post, link_url: posts.trackedLink(deps.siteUrl, post.link_path, { platform: post.platform, campaign: post.campaign, postId: id }) });
                }
                if (out.posts.length) await deps.store.savePosts(out.posts);
            }
        }

        // 6. Revisions the owner asked for.
        const toRevise = (memory.postsToRevise || []).slice(0, 5);
        if (toRevise.length) {
            const answer = await step('creative', { system, task: agents.revisionTask(toRevise), schema: agents.REVISION_SCHEMA }, agents.readStructured);
            for (const r of answer?.revisions || []) {
                const original = toRevise.find((p) => p.post_id === r.post_id);
                if (!original) continue;
                const checked = posts.validateDraft(r.post, now);
                if (checked.problems) {
                    out.rejectedDrafts.push({ headline: r.post?.graphic?.headline ?? '', problems: checked.problems, revisionOf: r.post_id });
                    continue;
                }
                const revised = withPhaseCampaign(checked.post, deps.launchDate);
                const post = { ...revised, link_url: posts.trackedLink(deps.siteUrl, revised.link_path, { platform: revised.platform, campaign: revised.campaign, postId: r.post_id }) };
                await deps.store.revisePost(r.post_id, post, String(r.what_changed || '').slice(0, 300));
                out.revisions.push(r.post_id);
            }
        }
    } catch (error) {
        if (!(error instanceof BudgetReached)) throw error;
        budgetStopped = true;
    }

    const run = {
        cadence,
        at: now,
        model: deps.model,
        ok: steps.every((s) => s.ok),
        budgetStopped,
        costUsd: Math.round(steps.reduce((sum, s) => sum + (s.costUsd || 0), 0) * 10000) / 10000,
        steps,
        day: snapshot.day,
        headline: out.director?.headline ?? null,
        summary: out.director?.summary ?? null,
        objectives: out.director?.objectives ?? [],
        priorities: out.director?.priorities ?? [],
        conflicts: out.director?.conflicts_resolved ?? [],
        report: out.director?.report_markdown ?? null,
        specialists: out.specialists,
        competitorNotes: out.competitorNotes,
        videoConcepts: out.social?.video_concepts ?? [],
        drafts: Object.entries(out.specialists).flatMap(([agent, r]) => (r.drafts || []).map((d) => ({ ...d, agent }))),
        launch: { phase: launch.phase, daysToLaunch: launch.daysToLaunch, targetSuburbWeekends: launch.targetSuburbWeekends, sellersFirst: launch.sellersFirst, cac: launch.cac },
        postPlan: out.postPlan ?? null,
        socialSummary: out.social?.summary ?? null,
        postIds: out.posts.map((p) => p.id),
        revisedPostIds: out.revisions,
        rejectedDrafts: out.rejectedDrafts,
    };
    await deps.store.saveRun(run);
    return run;
}

module.exports = { CYCLE_SPECIALISTS, POSTS_PER_CYCLE, MAX_WAITING_POSTS, SPEND_SOURCES, agentContext, launchContext, runCycle };
