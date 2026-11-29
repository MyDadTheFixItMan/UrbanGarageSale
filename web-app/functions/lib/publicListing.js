// The copy of a live listing that everyone but its seller and admins reads (publicListings/{saleId}).
// Only the seller and admins may read garageSales, which hold the street address and exact
// coordinates (firestore.rules). This copy keeps the suburb and moves the pin to the middle of a
// grid square about 2 km across, so the house can't be picked out but suburb searches and
// distances still work.
//
// The street address and exact pin go in listingAddresses/{saleId} (listingAddress below), which
// signed-in users can read only from 5am, local time, on the sale's first day.
const { geohashForLocation } = require('geofire-common');

// Everything a listing card, map pin and listing page show, except the address and seller.
const PUBLIC_FIELDS = [
    'title', 'description', 'suburb', 'postcode', 'state', 'start_date', 'end_date',
    'start_time', 'end_time', 'sale_type', 'photos', 'thumbnails', 'status', 'created_at',
];

const GRID_DEGREES = 0.02;

// The hour, local time on the sale's first day, its street address is shown from.
const ADDRESS_HOUR = 5;

// Each state's time zone. Listings store the state as these codes; anything else uses Sydney time.
const STATE_TIME_ZONES = {
    ACT: 'Australia/Sydney',
    NSW: 'Australia/Sydney',
    NT: 'Australia/Darwin',
    QLD: 'Australia/Brisbane',
    SA: 'Australia/Adelaide',
    TAS: 'Australia/Hobart',
    VIC: 'Australia/Melbourne',
    WA: 'Australia/Perth',
};

// How far `timeZone` is ahead of UTC at `date`, in milliseconds.
function zoneOffsetMs(date, timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-AU', {
        timeZone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(date).map((part) => [part.type, part.value]));
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// When the listing's street address is shown: 5am on its start date (YYYY-MM-DD) in its state's
// time zone, or null when the start date is missing or not a date. Daylight saving changes at
// 2-3am, so 5am always exists and the offset at the answer is the one to use.
function addressVisibleFrom(listing) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(listing?.start_date ?? ''));
    if (!match) return null;
    const [, year, month, day] = match.map(Number);
    const timeZone = STATE_TIME_ZONES[String(listing.state ?? '').trim().toUpperCase()] || STATE_TIME_ZONES.NSW;
    const wallClock = Date.UTC(year, month - 1, day, ADDRESS_HOUR);
    if (Number.isNaN(wallClock)) return null;
    const guess = new Date(wallClock - zoneOffsetMs(new Date(wallClock), timeZone));
    return new Date(wallClock - zoneOffsetMs(guess, timeZone));
}

// The middle of the grid square `value` falls in, to 4 decimal places.
function toGrid(value) {
    const middle = Math.floor(value / GRID_DEGREES) * GRID_DEGREES + GRID_DEGREES / 2;
    return Number(middle.toFixed(4));
}

// The public copy of a listing, or null if the listing isn't live (and so mustn't be public).
function publicListing(listing) {
    if (listing?.status !== 'active') return null;
    const copy = {};
    for (const field of PUBLIC_FIELDS) {
        if (listing[field] !== undefined) copy[field] = listing[field];
    }
    const lat = Number(listing.latitude);
    const lng = Number(listing.longitude);
    if (listing.latitude != null && listing.longitude != null && Number.isFinite(lat) && Number.isFinite(lng)) {
        copy.latitude = toGrid(lat);
        copy.longitude = toGrid(lng);
        copy.geohash = geohashForLocation([copy.latitude, copy.longitude]);
    }
    copy.approximate_location = true;
    // When signed-in users can read the address (listingAddresses), so the listing can say so.
    const visibleFrom = addressVisibleFrom(listing);
    if (visibleFrom) copy.address_visible_from = visibleFrom;
    return copy;
}

// The street address and exact pin of a live listing (listingAddresses/{saleId}), with the time
// signed-in users may read them from, or null if the listing isn't live or has no start date.
function listingAddress(listing) {
    if (listing?.status !== 'active') return null;
    const visibleFrom = addressVisibleFrom(listing);
    if (!visibleFrom) return null;
    const address = { address: listing.address ?? '', visible_from: visibleFrom };
    const lat = Number(listing.latitude);
    const lng = Number(listing.longitude);
    if (listing.latitude != null && listing.longitude != null && Number.isFinite(lat) && Number.isFinite(lng)) {
        address.latitude = lat;
        address.longitude = lng;
    }
    return address;
}

module.exports = { publicListing, listingAddress, addressVisibleFrom, toGrid, GRID_DEGREES };
