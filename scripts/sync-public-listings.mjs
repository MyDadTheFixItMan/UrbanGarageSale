#!/usr/bin/env node
/**
 * Admin script: rebuilds publicListings, the copies of live listings (no street address,
 * approximate pin) that everyone but the seller reads, and listingAddresses, the street address
 * and exact pin signed-in users may read from 5am on the sale's first day. The syncPublicListing
 * Cloud Function keeps both up to date as listings change; run this once after first deploying
 * it, so listings that were already live get copies, and any time the copies may have drifted.
 *
 *  - every active listing          -> its copies written (web-app/functions/lib/publicListing.js)
 *  - a copy with no active listing -> deleted
 *
 * Signing in, either:
 *  - a service account via GOOGLE_APPLICATION_CREDENTIALS (Admin SDK), or
 *  - --gcloud: your own gcloud login (`gcloud auth login`, an owner or editor of the project),
 *    through the Firestore REST API. No key file needed.
 *
 * Needs `npm install` run in the repo root (firebase-admin) and web-app/functions (geofire-common).
 *
 * Usage:
 *   node scripts/sync-public-listings.mjs                    # dry run
 *   node scripts/sync-public-listings.mjs --apply            # write and delete copies
 *   node scripts/sync-public-listings.mjs --gcloud --apply   # same, signed in with gcloud
 *   FIREBASE_PROJECT_ID=urbangaragesale-staging node scripts/sync-public-listings.mjs --gcloud
 */
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { publicListing, listingAddress } = require('../web-app/functions/lib/publicListing.js');

const apply = process.argv.includes('--apply');
const useGcloud = process.argv.includes('--gcloud');
const projectId = process.env.FIREBASE_PROJECT_ID || 'urbangaragesale';
const prefix = apply ? '' : '[dry run] ';

// Each collection of copies, and the copy a live listing gets in it (null for none).
const TARGETS = [
  ['publicListings', publicListing],
  ['listingAddresses', listingAddress],
];
const BATCH_SIZE = 400; // a commit holds at most 500 writes

// ---------- Admin SDK (service account) ----------
async function adminStore() {
  const { initializeApp, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  initializeApp({ credential: applicationDefault(), projectId });
  const db = getFirestore();
  return {
    liveListings: async () => (await db.collection('garageSales').where('status', '==', 'active').get())
      .docs.map((doc) => ({ id: doc.id, data: doc.data() })),
    ids: async (name) => (await db.collection(name).select().get()).docs.map((doc) => doc.id),
    commit: async (writes) => {
      const batch = db.batch();
      for (const w of writes) {
        const ref = db.collection(w.collection).doc(w.id);
        if (w.data) batch.set(ref, w.data);
        else batch.delete(ref);
      }
      await batch.commit();
    },
  };
}

// ---------- Firestore REST with the gcloud login ----------
// Firestore REST values to plain values, and back. Timestamps become Dates, so the copies the
// shared code builds keep them as timestamps.
function decode(value) {
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return new Date(value.timestampValue);
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decode);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  if ('geoPointValue' in value) return value.geoPointValue;
  throw new Error(`Unexpected Firestore value: ${JSON.stringify(value)}`);
}
const decodeFields = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decode(v)]));

function encode(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (typeof value === 'object') return { mapValue: { fields: encodeFields(value) } };
  throw new Error(`Can't store a ${typeof value} in Firestore`);
}
const encodeFields = (data) => Object.fromEntries(
  Object.entries(data).filter(([, v]) => v !== undefined).map(([k, v]) => [k, encode(v)]),
);

function restStore() {
  const token = execSync('gcloud auth print-access-token', { encoding: 'utf8', shell: true }).trim();
  const root = `projects/${projectId}/databases/(default)/documents`;
  const base = `https://firestore.googleapis.com/v1/${root}`;
  const headers = { Authorization: `Bearer ${token}`, 'x-goog-user-project': projectId, 'Content-Type': 'application/json' };

  async function call(url, body) {
    const response = await fetch(url, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
    if (!response.ok) throw new Error(`Firestore ${response.status}: ${(await response.text()).slice(0, 300)}`);
    return response.json();
  }

  async function listAll(name, fieldMask) {
    const docs = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({ pageSize: '300' });
      if (pageToken) params.set('pageToken', pageToken);
      if (fieldMask) params.append('mask.fieldPaths', fieldMask);
      const page = await call(`${base}/${name}?${params}`);
      docs.push(...(page.documents ?? []));
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return docs.map((doc) => ({ id: doc.name.split('/').pop(), data: decodeFields(doc.fields) }));
  }

  return {
    liveListings: async () => (await listAll('garageSales')).filter((doc) => doc.data.status === 'active'),
    // A field mask that matches nothing returns just the document names.
    ids: async (name) => (await listAll(name, 'no_such_field')).map((doc) => doc.id),
    commit: (writes) => call(`${base}:commit`, {
      writes: writes.map((w) => (w.data
        ? { update: { name: `${root}/${w.collection}/${w.id}`, fields: encodeFields(w.data) } }
        : { delete: `${root}/${w.collection}/${w.id}` })),
    }),
  };
}

// ---------- Sync ----------
const store = useGcloud ? restStore() : await adminStore();
const live = await store.liveListings();
const writes = [];
for (const [name, copyOf] of TARGETS) {
  const existing = await store.ids(name);
  const copies = live.map((doc) => [doc.id, copyOf(doc.data)]).filter(([, copy]) => copy);
  const kept = new Set(copies.map(([id]) => id));
  const stale = existing.filter((id) => !kept.has(id));
  console.log(`${prefix}${projectId}: ${live.length} live; ${name}: ${existing.length} now, write ${copies.length}, delete ${stale.length}`);
  writes.push(
    ...copies.map(([id, data]) => ({ collection: name, id, data })),
    ...stale.map((id) => ({ collection: name, id })),
  );
}

if (apply) {
  for (let i = 0; i < writes.length; i += BATCH_SIZE) await store.commit(writes.slice(i, i + BATCH_SIZE));
  console.log('Done');
}
