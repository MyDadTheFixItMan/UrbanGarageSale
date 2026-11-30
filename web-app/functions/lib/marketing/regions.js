// The Regional Growth agent's ranking: which towns are doing well, which need attention and what
// kind of campaign each needs. Worked out in code from the measured town table (metrics.js), so the
// ranking is repeatable; the AI agents then plan campaigns for the towns it flags.
// Pure functions, unit tested in functions/test/marketingRegions.test.js.

// What a town needs, in the order they are checked.
const TOWN_STATUS = {
    declining: { label: 'Listings falling', action: 'retention', audience: 'sellers' },
    seller_gap: { label: 'Many users, few sellers', action: 'seller_acquisition', audience: 'sellers' },
    buyer_gap: { label: 'Sales but few buyers', action: 'buyer_awareness', audience: 'buyers' },
    strong: { label: 'Strong', action: 'maintain', audience: 'both' },
    emerging: { label: 'Early activity', action: 'broad_awareness', audience: 'both' },
    no_activity: { label: 'Little or no activity', action: 'broad_awareness', audience: 'both' },
};

// Thresholds are small on purpose: the site is new, so a handful of people already means
// something. Revisit them once towns have hundreds of users.
const T = {
    sellerGapMinUsers: 10,
    sellerGapMaxSellerShare: 0.05,
    buyerGapMinListings: 3,
    buyerGapUsersPerListing: 2,
    declineMinPrevious: 3,
    declineRatio: 0.6,
    strongMinSellers: 3,
    strongMinRecentListings: 2,
    noActivityMaxUsers: 2,
};

function classifyTown(t) {
    const sellerShare = t.users > 0 ? t.sellers / t.users : 0;
    if (t.listingsPrev30 >= T.declineMinPrevious && t.listings30 < t.listingsPrev30 * T.declineRatio) return 'declining';
    if (t.users >= T.sellerGapMinUsers && sellerShare < T.sellerGapMaxSellerShare) return 'seller_gap';
    if (t.listings >= T.buyerGapMinListings && t.users < t.listings * T.buyerGapUsersPerListing) return 'buyer_gap';
    if (t.sellers >= T.strongMinSellers && t.listings30 >= T.strongMinRecentListings) return 'strong';
    if (t.users <= T.noActivityMaxUsers && t.listings === 0) return 'no_activity';
    return 'emerging';
}

// 0-100: how much a campaign in this town is likely to move the numbers. It weighs an existing
// audience to build on, momentum (new users lately) and room to turn users into sellers, rather
// than population.
function growthPotential(t) {
    const base = Math.min(1, Math.log10(t.users + 1) / 2); // 100 users scores full marks
    const momentum = Math.min(1, t.newUsers30 / 10);
    const sellerRoom = t.users > 0 ? Math.max(0, 1 - t.sellers / t.users) * Math.min(1, t.users / 20) : 0;
    const hasMarket = t.listings > 0 ? 1 : 0;
    return Math.round(40 * base + 25 * momentum + 20 * sellerRoom + 15 * hasMarket);
}

/**
 * Ranks towns by growth potential and says what each needs.
 * @param {any[]} towns snapshot.towns from metrics.buildSnapshot
 */
function rankTowns(towns) {
    return towns
        .map((t) => {
            const status = classifyTown(t);
            return {
                town: t.town,
                state: t.state,
                postcodes: t.postcodes,
                users: t.users,
                newUsers30: t.newUsers30,
                sellers: t.sellers,
                listings: t.listings,
                listings30: t.listings30,
                listingsPrev30: t.listingsPrev30,
                live: t.live,
                sellerSharePct: t.users > 0 ? Math.round((t.sellers / t.users) * 1000) / 10 : null,
                status,
                statusLabel: TOWN_STATUS[status].label,
                suggestedAction: TOWN_STATUS[status].action,
                audience: TOWN_STATUS[status].audience,
                potential: growthPotential(t),
            };
        })
        .sort((a, b) => b.potential - a.potential || b.users - a.users || a.town.localeCompare(b.town));
}

// Towns that need attention first: falling or lopsided towns, then the highest potential.
function townsNeedingAttention(ranked, limit = 10) {
    const urgent = ['declining', 'seller_gap', 'buyer_gap'];
    return [
        ...ranked.filter((t) => urgent.includes(t.status)),
        ...ranked.filter((t) => !urgent.includes(t.status) && t.status !== 'strong'),
    ].slice(0, limit);
}

module.exports = { TOWN_STATUS, THRESHOLDS: T, classifyTown, growthPotential, rankTowns, townsNeedingAttention };
