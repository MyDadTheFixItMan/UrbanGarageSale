// The Data Analytics agent. Business figures are worked out here, in code, from Firestore records;
// the AI agents only ever see these results, so no figure in a report is made up by a model.
// Pure functions (no Firebase), unit tested in functions/test/marketingMetrics.test.js.
//
// Inputs are slimmed records, read by the scheduled run with select() so no names, emails, phone
// numbers or street addresses are loaded:
//   users:    { id, created (Date|null), suburb, postcode, state }
//   listings: { id, user_id, created (Date|null), status, payment_status, suburb, postcode, state,
//               start_date, end_date, sale_type }
//   payments: { amount (AUD), status, created (Date|null) }
//   signups:  { id (user id), source, medium, campaign, created (Date|null) }  (first-touch UTM tags)
//   favourites: { user_id, created (Date|null) }  (savedListings: a buyer saving a sale)

const DAY_MS = 24 * 60 * 60 * 1000;

// Listings that were put up for sale (not drafts or unpaid ones). A user with one is a seller.
const SUBMITTED_STATUSES = ['pending_approval', 'active', 'completed', 'rejected'];
const LIVE_STATUSES = ['active'];
const UNFINISHED_STATUSES = ['draft', 'pending_payment'];

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

// One place: "Geelong, VIC". Suburbs are typed by people, so case and spacing vary.
function townKey(record) {
    const suburb = clean(record?.suburb).toLowerCase().replace(/\s+/g, ' ');
    const state = clean(record?.state).toUpperCase();
    if (!suburb || !state) return null;
    return `${suburb}|${state}`;
}

function townLabel(key) {
    const [suburb, state] = key.split('|');
    return `${suburb.replace(/\b\w/g, (c) => c.toUpperCase())}, ${state}`;
}

const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

// Growth of `current` over `previous` as a percentage; null when there is nothing to compare with.
function growth(current, previous) {
    if (!previous) return null;
    return Math.round(((current - previous) / previous) * 1000) / 10;
}

function inWindow(date, from, to) {
    return date instanceof Date && !Number.isNaN(date.getTime()) && date >= from && date < to;
}

function countIn(records, from, to) {
    return records.filter((r) => inWindow(r.created, from, to)).length;
}

// YYYY-MM-DD in Melbourne, the business's time zone.
function melbourneDay(date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// Daily counts for the last `days` days (oldest first), for the trend charts.
function dailySeries(records, now, days) {
    const series = [];
    for (let i = days - 1; i >= 0; i--) {
        const day = melbourneDay(new Date(now.getTime() - i * DAY_MS));
        series.push({ day, count: 0 });
    }
    const index = new Map(series.map((s, i) => [s.day, i]));
    for (const r of records) {
        if (!(r.created instanceof Date)) continue;
        const i = index.get(melbourneDay(r.created));
        if (i !== undefined) series[i].count += 1;
    }
    return series;
}


// ---------- Weekends ----------
// Saturday of the weekend `offset` weekends from the one on or after `day` (YYYY-MM-DD).
function weekendSaturday(day, offset = 0) {
    const d = new Date(`${day}T00:00:00Z`);
    const toSaturday = (6 - d.getUTCDay() + 7) % 7;
    d.setUTCDate(d.getUTCDate() + toSaturday + offset * 7);
    return d.toISOString().slice(0, 10);
}
const plusDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// A sale is on a weekend if it runs on its Saturday or Sunday.
const onWeekend = (l, saturday) => typeof l.start_date === 'string' && typeof l.end_date === 'string' &&
    l.start_date <= plusDays(saturday, 1) && l.end_date >= saturday;

// Per town: approved sales on the coming weekend, and on each of the last 4 weekends (their
// average is the "typical weekend" the brief's expansion threshold uses).
function weekendTable(listings, today) {
    const next = weekendSaturday(today, 0);
    const past = [1, 2, 3, 4].map((n) => weekendSaturday(today, -n));
    const towns = new Map();
    for (const l of listings) {
        if (!['active', 'completed'].includes(l.status)) continue;
        const key = townKey(l);
        if (!key) continue;
        if (!towns.has(key)) towns.set(key, { town: townLabel(key), nextWeekend: 0, last4: [0, 0, 0, 0] });
        const t = towns.get(key);
        if (l.status === 'active' && onWeekend(l, next)) t.nextWeekend += 1;
        past.forEach((sat, i) => { if (onWeekend(l, sat)) t.last4[i] += 1; });
    }
    return {
        nextWeekend: next,
        towns: [...towns.values()].map((t) => ({ ...t, typical: Math.round((t.last4.reduce((a, b) => a + b, 0) / 4) * 10) / 10 })),
    };
}

// ---------- Retention ----------
const COHORT_WEEKS = [1, 2, 4, 8, 12];

// Users grouped by the week they signed up (Monday, Melbourne), with the share who did something
// (saved a sale or listed one) in their 1st, 2nd, 4th, 8th and 12th week. Weeks not over yet are
// null. Visits and directions aren't recorded, so this undercounts people who only browse.
function cohorts(users, events, now, weeks = 12) {
    const byUser = new Map();
    for (const e of events) {
        if (!(e.created instanceof Date)) continue;
        if (!byUser.has(e.user_id)) byUser.set(e.user_id, []);
        byUser.get(e.user_id).push(e.created.getTime());
    }
    const monday = (date) => {
        const d = new Date(`${melbourneDay(date)}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
        return d.toISOString().slice(0, 10);
    };
    const oldest = monday(new Date(now.getTime() - weeks * 7 * DAY_MS));
    const groups = new Map();
    for (const u of users) {
        if (!(u.created instanceof Date)) continue;
        const week = monday(u.created);
        if (week < oldest) continue;
        if (!groups.has(week)) groups.set(week, []);
        groups.get(week).push(u);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, members]) => {
        const row = { week, users: members.length };
        for (const w of COHORT_WEEKS) {
            const ended = members.every((u) => u.created.getTime() + w * 7 * DAY_MS <= now.getTime());
            if (!ended) {
                row[`week${w}`] = null;
                continue;
            }
            const active = members.filter((u) => (byUser.get(u.id) || []).some((t) => {
                const from = u.created.getTime() + (w - 1) * 7 * DAY_MS;
                return t >= from && t < from + 7 * DAY_MS;
            })).length;
            row[`week${w}`] = pct(active, members.length);
        }
        return row;
    });
}

/**
 * Leaves out test data: listings by the given seller ids (e.g. the seeded test listings) and those
 * sellers' own profiles.
 */
function withoutTestData({ users, listings, payments = [], signups = [], favourites = [] }, excludedSellerIds = []) {
    const excluded = new Set(excludedSellerIds.filter(Boolean));
    return {
        users: users.filter((u) => !excluded.has(u.id)),
        listings: listings.filter((l) => !excluded.has(l.user_id)),
        payments,
        signups: signups.filter((s) => !excluded.has(s.id)),
        favourites: favourites.filter((f) => !excluded.has(f.user_id)),
    };
}

// Per-town figures: users, sellers, listings in the last 30 days and the 30 before, live listings.
function townTable({ users, listings }, now) {
    const d30 = new Date(now.getTime() - 30 * DAY_MS);
    const d60 = new Date(now.getTime() - 60 * DAY_MS);
    const towns = new Map();
    const town = (key) => {
        if (!towns.has(key)) {
            towns.set(key, { key, town: townLabel(key), state: key.split('|')[1], postcodes: new Set(), users: 0, newUsers30: 0, newUsersPrev30: 0, sellers: new Set(), listings: 0, listings30: 0, listingsPrev30: 0, live: 0 });
        }
        return towns.get(key);
    };
    for (const u of users) {
        const key = townKey(u);
        if (!key) continue;
        const t = town(key);
        t.users += 1;
        if (u.postcode) t.postcodes.add(u.postcode);
        if (inWindow(u.created, d30, now)) t.newUsers30 += 1;
        else if (inWindow(u.created, d60, d30)) t.newUsersPrev30 += 1;
    }
    for (const l of listings) {
        if (!SUBMITTED_STATUSES.includes(l.status)) continue;
        const key = townKey(l);
        if (!key) continue;
        const t = town(key);
        t.listings += 1;
        t.sellers.add(l.user_id);
        if (l.postcode) t.postcodes.add(l.postcode);
        if (LIVE_STATUSES.includes(l.status)) t.live += 1;
        if (inWindow(l.created, d30, now)) t.listings30 += 1;
        else if (inWindow(l.created, d60, d30)) t.listingsPrev30 += 1;
    }
    return [...towns.values()].map((t) => ({
        ...t,
        postcodes: [...t.postcodes].sort(),
        sellers: t.sellers.size,
    }));
}

// Repeat sellers have put up more than one sale.
function sellerFigures(listings) {
    const perSeller = new Map();
    for (const l of listings) {
        if (!SUBMITTED_STATUSES.includes(l.status)) continue;
        perSeller.set(l.user_id, (perSeller.get(l.user_id) || 0) + 1);
    }
    const sellers = perSeller.size;
    const repeat = [...perSeller.values()].filter((n) => n > 1).length;
    const submitted = [...perSeller.values()].reduce((a, b) => a + b, 0);
    return { sellers, repeatSellers: repeat, listingsPerSeller: sellers ? Math.round((submitted / sellers) * 100) / 100 : null, perSeller };
}

// Registrations, sellers and listings per first-touch source and campaign (UTM tags caught when a
// person first arrived and saved with their profile). People with no tags count as "direct".
function attribution({ users, signups }, perSeller, month) {
    const byUser = new Map(signups.map((s) => [s.id, s]));
    const rows = new Map();
    for (const u of users) {
        const s = byUser.get(u.id);
        const source = clean(s?.source) || 'direct';
        const campaign = clean(s?.campaign) || '(none)';
        const key = `${source}|${campaign}`;
        if (!rows.has(key)) rows.set(key, { source, medium: clean(s?.medium) || null, campaign, registrations: 0, registrationsThisMonth: 0, sellers: 0, listings: 0 });
        const row = rows.get(key);
        row.registrations += 1;
        if (u.created instanceof Date && melbourneDay(u.created).slice(0, 7) === month) row.registrationsThisMonth += 1;
        const n = perSeller.get(u.id) || 0;
        if (n > 0) {
            row.sellers += 1;
            row.listings += n;
        }
    }
    return [...rows.values()]
        .map((r) => ({ ...r, sellerRate: pct(r.sellers, r.registrations) }))
        .sort((a, b) => b.registrations - a.registrations);
}

/**
 * The business snapshot every agent works from. All figures are measured from Firestore.
 * @param {{ users: any[], listings: any[], payments?: any[], signups?: any[] }} data
 * @param {Date} now
 */
function buildSnapshot(data, now = new Date()) {
    const { users, listings, payments = [], signups = [], favourites = [] } = data;
    const ago = (days) => new Date(now.getTime() - days * DAY_MS);
    const today = melbourneDay(now);

    const submitted = listings.filter((l) => SUBMITTED_STATUSES.includes(l.status));
    const live = listings.filter((l) => LIVE_STATUSES.includes(l.status) && (!l.end_date || l.end_date >= today));
    const unfinished = listings.filter((l) => UNFINISHED_STATUSES.includes(l.status));
    const sellers = sellerFigures(listings);
    const paid = payments.filter((p) => p.status === 'completed' && typeof p.amount === 'number');
    const revenue = (from, to) => Math.round(paid.filter((p) => inWindow(p.created, from, to)).reduce((sum, p) => sum + p.amount, 0) * 100) / 100;
    const allRevenue = Math.round(paid.reduce((sum, p) => sum + p.amount, 0) * 100) / 100;

    const statusCounts = {};
    for (const l of listings) statusCounts[l.status || 'unknown'] = (statusCounts[l.status || 'unknown'] || 0) + 1;

    const saleTypes = {};
    for (const l of submitted) saleTypes[l.sale_type || 'unknown'] = (saleTypes[l.sale_type || 'unknown'] || 0) + 1;

    const byState = {};
    const stateRow = (s) => (byState[s] ??= { state: s, users: 0, listings: 0, live: 0 });
    for (const u of users) if (clean(u.state)) stateRow(clean(u.state).toUpperCase()).users += 1;
    for (const l of submitted) if (clean(l.state)) stateRow(clean(l.state).toUpperCase()).listings += 1;
    for (const l of live) if (clean(l.state)) stateRow(clean(l.state).toUpperCase()).live += 1;

    const usersWithoutTown = users.filter((u) => !townKey(u)).length;
    const newUsers30 = countIn(users, ago(30), now);
    const newUsersPrev30 = countIn(users, ago(60), ago(30));
    const newListings30 = countIn(submitted, ago(30), now);
    const newListingsPrev30 = countIn(submitted, ago(60), ago(30));

    return {
        generatedAt: now.toISOString(),
        day: today,
        users: {
            total: users.length,
            newToday: countIn(users, ago(1), now),
            new7: countIn(users, ago(7), now),
            newPrev7: countIn(users, ago(14), ago(7)),
            new30: newUsers30,
            newPrev30: newUsersPrev30,
            growth30Pct: growth(newUsers30, newUsersPrev30),
            withoutTown: usersWithoutTown,
            daily: dailySeries(users, now, 30),
        },
        listings: {
            total: listings.length,
            submitted: submitted.length,
            live: live.length,
            newToday: countIn(submitted, ago(1), now),
            new7: countIn(submitted, ago(7), now),
            newPrev7: countIn(submitted, ago(14), ago(7)),
            new30: newListings30,
            newPrev30: newListingsPrev30,
            growth30Pct: growth(newListings30, newListingsPrev30),
            byStatus: statusCounts,
            bySaleType: saleTypes,
            unfinished: unfinished.length,
            // Started but never paid for or submitted: a sign of people giving up on the listing form.
            unfinishedRatePct: pct(unfinished.length, unfinished.length + submitted.length),
            daily: dailySeries(submitted, now, 30),
        },
        sellers: {
            total: sellers.sellers,
            repeat: sellers.repeatSellers,
            repeatRatePct: pct(sellers.repeatSellers, sellers.sellers),
            listingsPerSeller: sellers.listingsPerSeller,
            // Registered users who have put up at least one sale.
            userToSellerPct: pct(sellers.sellers, users.length),
        },
        revenue: {
            totalAud: allRevenue,
            last30Aud: revenue(ago(30), now),
            prev30Aud: revenue(ago(60), ago(30)),
            paidListings: paid.length,
            averagePerPaidListingAud: paid.length ? Math.round((allRevenue / paid.length) * 100) / 100 : null,
        },
        byState: Object.values(byState).sort((a, b) => a.state.localeCompare(b.state)),
        towns: townTable({ users, listings }, now),
        attribution: attribution({ users, signups }, sellers.perSeller, today.slice(0, 7)),
        activation: (() => {
            const userIds = new Set(users.map((u) => u.id));
            const buyers = new Set(favourites.filter((f) => userIds.has(f.user_id)).map((f) => f.user_id));
            return {
                // Seller activation: listed a sale. Buyer activation: saved a sale to favourites
                // (directions opened isn't recorded yet).
                sellers: sellers.sellers,
                sellerRatePct: pct(sellers.sellers, users.length),
                buyers: buyers.size,
                buyerRatePct: pct(buyers.size, users.length),
                favourites: favourites.length,
            };
        })(),
        cohorts: cohorts(users, [
            ...favourites.map((f) => ({ user_id: f.user_id, created: f.created })),
            ...submitted.map((l) => ({ user_id: l.user_id, created: l.created })),
        ], now),
        weekends: weekendTable(listings, today),
        // An estimate, not a measurement: what the average seller has paid so far.
        revenuePerSellerAud: sellers.sellers ? Math.round((allRevenue / sellers.sellers) * 100) / 100 : null,
        // Figures this project can't measure yet, so reports say so instead of guessing.
        notMeasured: [
            'Website visits, searches, listing views and map use (no GA4 connection yet; Vercel Analytics has no API the agents can read).',
            'Waitlist sign-ups (there is no waitlist page yet).',
            'Directions opened, posters printed and payments taken as events (GA4/Meta Pixel events are not installed yet).',
            'Returning users who only browse: retention cohorts count saving or listing a sale only.',
            'Registration abandonment before an account is made (needs GA4).',
        ],
    };
}

module.exports = {
    SUBMITTED_STATUSES,
    COHORT_WEEKS,
    weekendSaturday,
    weekendTable,
    cohorts,
    townKey,
    townLabel,
    growth,
    melbourneDay,
    withoutTestData,
    buildSnapshot,
    DAY_MS,
};
