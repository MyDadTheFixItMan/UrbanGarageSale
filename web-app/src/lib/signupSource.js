// Which link first brought a person to the site, so the marketing department can tell which posts
// and campaigns produce registrations and sellers, not just clicks.
// On the first visit with utm_ tags (the marketing posts' links and the share links carry them)
// the tags are kept in this browser. After the person signs in, they are sent once to
// marketingRecordSignup, which records them only for accounts made in the last day, so an
// existing member clicking a post later isn't counted as a new registration.
// Only the tags and the landing page are kept: no personal details.
// Firebase Functions is loaded only when there is something to send, so it stays off the first page load.
import { getFunctionsInstance } from '@/api/firebase/app';

const KEY = 'ugs_first_touch';
const SENT_KEY = 'ugs_first_touch_sent';
const TAGS = ['source', 'medium', 'campaign', 'content'];
const TAG = /^[A-Za-z0-9_.\-]{1,60}$/;

function storage() {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}

/** The utm_ tags in a URL, or null if it has none worth keeping. */
export function firstTouchFrom(href) {
    let url;
    try {
        url = new URL(href);
    } catch {
        return null;
    }
    const touch = {};
    for (const tag of TAGS) {
        const value = url.searchParams.get(`utm_${tag}`);
        if (value && TAG.test(value)) touch[tag] = value;
    }
    if (!touch.source && !touch.campaign) return null;
    touch.landing = /^\/[A-Za-z0-9/_\-]{0,99}$/.test(url.pathname) ? url.pathname : '/';
    return touch;
}

// Call once when the site loads. Keeps the first set of tags seen and ignores later ones.
export function captureFirstTouch(href = window.location.href) {
    const store = storage();
    if (!store) return;
    try {
        if (store.getItem(KEY)) return;
        const touch = firstTouchFrom(href);
        if (touch) store.setItem(KEY, JSON.stringify(touch));
    } catch {
        // Storage full or blocked: attribution is a nice-to-have.
    }
}

// Call after sign-in. Sends the kept tags once per account; failures are ignored.
export async function reportSignupSource(uid) {
    const store = storage();
    if (!store || !uid) return;
    try {
        const raw = store.getItem(KEY);
        if (!raw || store.getItem(SENT_KEY) === uid) return;
        store.setItem(SENT_KEY, uid);
        const [{ httpsCallable }, functions] = await Promise.all([import('firebase/functions'), getFunctionsInstance()]);
        await httpsCallable(functions, 'marketingRecordSignup')(JSON.parse(raw));
    } catch {
        // Never block or bother the person over this.
    }
}
