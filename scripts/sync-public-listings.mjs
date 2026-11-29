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
 * Usage (needs an admin service account via GOOGLE_APPLICATION_CREDENTIALS, and
 * `npm install` run in web-app/functions):
 *   node scripts/sync-public-listings.mjs           # dry run
 *   node scripts/sync-public-listings.mjs --apply   # write and delete copies
 *   FIREBASE_PROJECT_ID=urbangaragesale-staging node scripts/sync-public-listings.mjs --apply
 */
import { createRequire } from 'node:module';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const { publicListing, listingAddress } = require('../web-app/functions/lib/publicListing.js');

const apply = process.argv.includes('--apply');
const projectId = process.env.FIREBASE_PROJECT_ID || 'urbangaragesale';
initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();
const prefix = apply ? '' : '[dry run] ';

const live = await db.collection('garageSales').where('status', '==', 'active').get();

// Each collection of copies, and the copy a live listing gets in it (null for none).
const targets = [
  ['publicListings', publicListing],
  ['listingAddresses', listingAddress],
];

const writes = [];
for (const [name, copyOf] of targets) {
  const existing = await db.collection(name).get();
  const copies = live.docs.map((doc) => [doc.id, copyOf(doc.data())]);
  const toWrite = copies.filter(([, copy]) => copy);
  const kept = new Set(toWrite.map(([id]) => id));
  const stale = existing.docs.filter((doc) => !kept.has(doc.id));
  console.log(`${prefix}${projectId}: ${name}: write ${toWrite.length}, delete ${stale.length}`);
  writes.push(
    ...toWrite.map(([id, copy]) => (batch) => batch.set(db.collection(name).doc(id), copy)),
    ...stale.map((doc) => (batch) => batch.delete(doc.ref)),
  );
}

if (apply) {
  // A batch holds at most 500 writes.
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    writes.slice(i, i + 400).forEach((write) => write(batch));
    await batch.commit();
  }
  console.log('Done');
}
