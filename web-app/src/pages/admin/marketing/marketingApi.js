// Reads and actions for the admin Marketing tab. Records live under marketing/hq in Firestore;
// admins (2FA session) can read them, and every change, approvals included, goes through a Cloud
// Function (web-app/functions/lib/marketing/service.js).
import { collection, doc, getDoc, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { db, getFunctionsInstance } from '@/api/firebase/app';
import { toAppError } from '@/lib/appError';

const hq = () => doc(db, 'marketing', 'hq');
const records = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

async function call(name, data, options) {
    try {
        const [{ httpsCallable }, functions] = await Promise.all([import('firebase/functions'), getFunctionsInstance()]);
        return (await httpsCallable(functions, name, options)(data)).data;
    } catch (error) {
        throw toAppError(error, 'That request failed. Please try again.');
    }
}

export const marketingApi = {
    state: async () => {
        const snap = await getDoc(hq());
        return snap.exists() ? snap.data() : {};
    },
    // The newest measured snapshot and town ranking.
    latestSnapshot: async () => {
        const snap = await getDocs(query(collection(hq(), 'snapshots'), orderBy('at', 'desc'), limit(1)));
        return snap.docs[0] ? { id: snap.docs[0].id, ...snap.docs[0].data() } : null;
    },
    runs: async (count = 30) => records(await getDocs(query(collection(hq(), 'runs'), orderBy('at', 'desc'), limit(count)))),
    posts: async (count = 100) => records(await getDocs(query(collection(hq(), 'posts'), orderBy('created_at', 'desc'), limit(count)))),
    postHistory: async (postId) => records(await getDocs(query(collection(hq(), 'posts', postId, 'history'), orderBy('at', 'asc')))),
    audit: async (count = 50) => records(await getDocs(query(collection(hq(), 'audit'), orderBy('at', 'desc'), limit(count)))),

    status: () => call('marketingStatus', {}),
    // A weekly or monthly cycle can take several minutes; the run carries on even if the page closes.
    runNow: (cadence) => call('marketingRunNow', { cadence }, { timeout: 30 * 60 * 1000 }),
    review: ({ postId, version, action, notes, imageBase64 }) => call('marketingReviewPost', { postId, version, action, notes, imageBase64 }),
    saveSettings: (settings) => call('marketingSaveSettings', settings),
};

export const MARKETING_KEY = 'adminMarketing';
