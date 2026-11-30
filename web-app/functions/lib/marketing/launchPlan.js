// The owner's launch marketing brief (docs/AI_MARKETING.md, "Launch brief"): launch on Monday
// 1 February 2027, phases before and after it, and the rules that change with them. The agents are
// told the current phase every run, and the social plan's post count follows it.
// Pure, unit tested in functions/test/marketingLaunchPlan.test.js.

const LAUNCH_DATE = '2027-02-01';

// Live sales a target suburb needs on a typical weekend before the team expands to new suburbs,
// and before effort shifts from sellers to buyers.
const EXPANSION_THRESHOLD = 15;

const GOALS = ['collect pre-launch sign-ups', 'recruit sellers', 'convert buyers', 'retain users'];

// Dates are Melbourne dates (YYYY-MM-DD), inclusive. `campaign` starts every post's utm_campaign.
const PHASES = [
    {
        id: 'foundations', campaign: 'prelaunch', name: 'Foundations', from: '2000-01-01', to: '2026-11-29', postsPerWeek: 0,
        goal: 'Get tracking, the waitlist and suburb pages ready.',
        guidance: 'No public posts yet. Prepare tracking plans, page copy and the first posts.',
    },
    {
        id: 'teasers', campaign: 'teaser', name: 'Phase 1: soft teasers', from: '2026-11-30', to: '2026-12-20', postsPerWeek: 4,
        goal: 'Collect pre-launch sign-ups (waitlist).',
        guidance: `3-4 posts a week on Facebook and Instagram. Themes: "the hunt for garage sales is broken", behind the scenes, "coming 1 February", a sneak peek at the map. Every post invites people to sign up to hear about the launch. Spend: none unless the owner approves a small test. Seller Recruitment builds the outreach plan: the local Facebook groups, community noticeboards, libraries, council newsletters and community events in each target suburb, with each group's rules on promotion, and partnership ideas (Garage Sale Trail, local councils). Content & Social writes Google Veo ad scripts and prompts (15 s and 30 s, one for sellers, one for buyers). From 14 December, also plan the light holiday posts for 21 December to 3 January, so the owner can approve them all before 20 December. Web & SEO and Analytics: the foundations (tracking plan, waitlist page copy, suburb page copy, page titles and descriptions, Google Business Profile copy) are due by 14 December.`,
    },
    {
        id: 'holiday', campaign: 'holiday', name: 'Holiday lull', from: '2026-12-21', to: '2027-01-03', postsPerWeek: 2,
        goal: 'Stay visible lightly; plant the seller offer.',
        guidance: 'Light posts only, all approved before 20 December. Theme: "Decluttering after Christmas? List your sale free at launch."',
    },
    {
        id: 'sellers', campaign: 'sellers', name: 'Phase 2: seller recruitment', from: '2027-01-04', to: '2027-01-17', postsPerWeek: 5,
        goal: 'Get real sales booked for launch weekend and the weekends after.',
        guidance: 'Most of the pre-launch budget goes here. Offer: "List free at launch." Seller Recruitment drafts Facebook group posts for the owner to post personally (never automated), noticeboard flyers with QR codes, and outreach scripts for people already advertising sales elsewhere. Ads drafts small Meta seller campaigns in the target suburbs (moving house, decluttering, downsizing, new parents, renovating) with 2-3 creatives to test, for the owner to approve. Email drafts "Book your launch-weekend sale" for sellers on the waitlist. Sellers can already list sales dated 1 February or later, so the map is full on day one.',
    },
    {
        id: 'buzz', campaign: 'buzz', name: 'Phase 3: build the buzz', from: '2027-01-18', to: '2027-01-31', postsPerWeek: 7,
        goal: 'Build anticipation; have launch-day ads and emails ready.',
        guidance: 'Daily countdown posts. Feature demos: posters, sale tags, tap-and-go payments, favourites, directions. Counts like "X sales already booked in Brunswick" only with the measured figure. Final Veo ads in every size (9:16, 1:1, 16:9, TV spec) for approval by 28 January. Launch-day emails (buyer and seller versions) drafted and tested. Buyer ad campaigns drafted for approval, to start 1 February, plus retargeting of visitors who did not sign up.',
    },
    {
        id: 'launch', campaign: 'launch', name: 'Phase 4: launch and grow', from: '2027-02-01', to: '2999-12-31', postsPerWeek: 7,
        goal: 'Buyers, activation and retention.',
        guidance: 'About 80% of the budget. Buyer campaigns weighted to Thursday and Friday, when people plan their weekends; check spend daily, pause weak ads, move budget to winners, stay under the weekly cap (all spending changes need the owner). Weekly "This weekend\'s best sales" posts per target suburb (with seller permission). Retention emails: Friday "sales near you" (already running), seller reminders ("your sale is tomorrow", poster print link, "relist?"), an activation nudge 24-48 hours after sign-up, win-back after 3 inactive weekends, and a referral prompt; drafts for the owner to approve once. Open a new suburb only when the current ones meet the threshold.',
    },
];

// UTM convention from the brief: utm_source=<platform>&utm_medium=<organic|paid|email|poster|referral>
// &utm_campaign=<phase>-<theme>&utm_content=<variant>.
const UTM_MEDIUMS = ['organic', 'paid', 'email', 'poster', 'referral'];

function phaseOn(day, launchDate = LAUNCH_DATE) {
    // The plan's dates are written for a 1 February launch; a later launch date shifts the phases.
    const shift = Math.round((Date.parse(launchDate) - Date.parse(LAUNCH_DATE)) / 86400000);
    const shifted = (d) => new Date(Date.parse(d) + shift * 86400000).toISOString().slice(0, 10);
    const phase = PHASES.find((p) => day >= (p.id === 'foundations' ? p.from : shifted(p.from)) && day <= (p.id === 'launch' ? p.to : shifted(p.to)));
    return phase ? { ...phase, from: phase.id === 'foundations' ? phase.from : shifted(phase.from), to: phase.id === 'launch' ? phase.to : shifted(phase.to) } : PHASES[PHASES.length - 1];
}

const addDays = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);

/**
 * Where the plan stands on a Melbourne date.
 * @param {string} day YYYY-MM-DD
 */
function planStatus(day, launchDate = LAUNCH_DATE) {
    const phase = phaseOn(day, launchDate);
    const daysToLaunch = Math.round((Date.parse(launchDate) - Date.parse(day)) / 86400000);
    return {
        launchDate,
        daysToLaunch,
        launched: daysToLaunch <= 0,
        phase: { id: phase.id, name: phase.name, from: phase.from, to: phase.to, goal: phase.goal, guidance: phase.guidance, campaignPrefix: phase.campaign },
        nextPhase: (() => {
            const next = phaseOn(addDays(phase.to === '2999-12-31' ? day : phase.to, 1), launchDate);
            return next.id === phase.id ? null : { name: next.name, from: next.from };
        })(),
    };
}

/**
 * How many posts the social team should have scheduled over the planning horizon, following each
 * day's phase. The horizon is 7 days, stretched over the holiday lull from 14 December so the
 * holiday posts can all be approved before it starts.
 * @param {string} day YYYY-MM-DD (Melbourne)
 */
function postTarget(day, launchDate = LAUNCH_DATE) {
    const lull = [phaseOn(day, launchDate), phaseOn(addDays(day, 7), launchDate)].find((p) => p.id === 'holiday');
    const days = lull ? Math.max(7, Math.round((Date.parse(lull.to) - Date.parse(day)) / 86400000) + 1) : 7;
    let target = 0;
    for (let i = 0; i < days; i++) target += phaseOn(addDays(day, i), launchDate).postsPerWeek / 7;
    return { days, posts: Math.round(target), until: addDays(day, days - 1) };
}

// "Brunswick, VIC" from what the owner typed ("brunswick vic", "Brunswick, Vic").
function normaliseSuburb(value) {
    const m = /^\s*(.+?)[,\s]+(ACT|NSW|NT|QLD|SA|TAS|VIC|WA)\s*$/i.exec(String(value ?? ''));
    if (!m) return null;
    const suburb = m[1].trim().replace(/\s+/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    if (!/^[A-Za-z' -]{2,60}$/.test(suburb)) return null;
    return `${suburb}, ${m[2].toUpperCase()}`;
}

module.exports = { LAUNCH_DATE, EXPANSION_THRESHOLD, GOALS, PHASES, UTM_MEDIUMS, phaseOn, planStatus, postTarget, normaliseSuburb, addDays };
