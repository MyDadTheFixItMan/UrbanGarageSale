// Runs one cycle of the AI marketing department against the real Claude API with made-up business
// data, and prints what every agent produced. Nothing is read from or written to Firestore and
// nothing is published, so it is safe to run anywhere. It does cost API money (roughly US$0.30 for
// daily, US$1 for weekly, US$2 for monthly with Claude Opus 5.5).
//
//   cd web-app/functions
//   ANTHROPIC_API_KEY=sk-ant-... node scripts/marketing-dry-run.js daily      (or weekly, monthly)
//   MARKETING_MODEL=claude-sonnet-5-5 ...                                      (to try another model)
const { Anthropic } = require('@anthropic-ai/sdk');
const { runCycle } = require('../lib/marketing/orchestrator');
const { makeAsk } = require('../lib/marketing/service');

const cadence = ['daily', 'weekly', 'monthly'].includes(process.argv[2]) ? process.argv[2] : 'daily';
const model = process.env.MARKETING_MODEL || 'claude-opus-5-5';
const now = new Date();
const daysAgo = (n) => new Date(now.getTime() - n * 86400000);

// A small made-up marketplace: Geelong has users but few sellers, Ballarat almost nothing,
// Bendigo has sales but few buyers.
function fakeData() {
    const users = [];
    const listings = [];
    const add = (suburb, state, count, sellers, listingsEach) => {
        for (let i = 0; i < count; i++) users.push({ id: `${suburb}-${i}`, created: daysAgo(i % 50), suburb, state, postcode: '3000' });
        for (let i = 0; i < sellers; i++) {
            for (let j = 0; j < listingsEach; j++) listings.push({ id: `${suburb}-l${i}-${j}`, user_id: `${suburb}-${i}`, status: j === 0 ? 'active' : 'completed', created: daysAgo(j * 12 + i), suburb, state, postcode: '3000', sale_type: 'garage_sale', end_date: '2099-01-01' });
        }
    };
    add('Brunswick', 'VIC', 30, 3, 2);
    add('Coburg', 'VIC', 8, 1, 1);
    add('Geelong', 'VIC', 40, 1, 1);
    add('Ocean Grove', 'VIC', 12, 4, 2);
    add('Ballarat', 'VIC', 2, 0, 0);
    add('Bendigo', 'VIC', 5, 3, 2);
    listings.push({ id: 'draft1', user_id: 'Geelong-5', status: 'draft', created: daysAgo(2), suburb: 'Geelong', state: 'VIC' });
    return { users, listings, payments: [{ amount: 10, status: 'completed', created: daysAgo(3) }], signups: [{ id: 'Geelong-1', source: 'facebook', medium: 'social', campaign: 'launch' }] };
}

(async () => {
    if (!process.env.ANTHROPIC_API_KEY) {
        console.error('Set ANTHROPIC_API_KEY first.');
        process.exit(1);
    }
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 10 * 60 * 1000 });
    let n = 0;
    const saved = { posts: [] };
    const run = await runCycle(cadence, {
        now,
        siteUrl: 'https://urbangaragesales.com.au',
        model,
        budgetUsd: 5,
        spentThisMonthUsd: 0,
        loadData: async () => fakeData(),
        // Example settings: three inner-north Melbourne suburbs, as in the launch brief.
        loadMemory: async () => ({ settings: { targetSuburbs: ['Brunswick, VIC', 'Coburg, VIC', 'Northcote, VIC'], platforms: ['facebook', 'instagram'], adBudgetTotalAud: 2000, adWeeklyCapAud: 150 } }),
        ask: makeAsk(() => client, model),
        store: {
            newPostId: () => `dryrun${++n}`,
            saveSnapshot: async () => {},
            savePosts: async (list) => { saved.posts.push(...list); },
            revisePost: async () => {},
            saveRun: async () => {},
        },
    });
    console.log(JSON.stringify({ launch: run.launch, postPlan: run.postPlan, drafts: run.drafts, steps: run.steps, costUsd: run.costUsd, headline: run.headline, objectives: run.objectives, priorities: run.priorities, report: run.report, specialists: run.specialists, competitorNotes: run.competitorNotes, videoConcepts: run.videoConcepts, posts: saved.posts, rejectedDrafts: run.rejectedDrafts }, null, 2));
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
