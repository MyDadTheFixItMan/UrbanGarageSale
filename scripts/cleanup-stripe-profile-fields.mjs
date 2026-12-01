// Removes the old Stripe Connect fields from every user profile, now that Urban Pay uses Square.
// Profiles keep cardPaymentsEnabled only if they have a Square connection (squareMerchantId).
//
// Dry run by default: lists what would change. Nothing is written without --apply.
//   node scripts/cleanup-stripe-profile-fields.mjs --project urbangaragesale-staging
//   node scripts/cleanup-stripe-profile-fields.mjs --project urbangaragesale-staging --apply
// Uses Application Default Credentials (gcloud auth application-default login, or
// GOOGLE_APPLICATION_CREDENTIALS). Production needs the owner's go-ahead (CLAUDE.md).
// Once it has run on a project, the stripe* fields can come out of protectedUserFields in
// firestore.rules.
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const STRIPE_FIELDS = [
  'stripeConnectId', 'stripeAccountType', 'stripeConnectSetup', 'stripeBusinessName',
  'stripeBusinessType', 'stripeCountry', 'stripeEmail', 'linkedAt',
];

const args = process.argv.slice(2);
const projectId = args[args.indexOf('--project') + 1];
const apply = args.includes('--apply');
if (!args.includes('--project') || !projectId || projectId.startsWith('--')) {
  console.error('Usage: node scripts/cleanup-stripe-profile-fields.mjs --project <firebase-project-id> [--apply]');
  process.exit(1);
}

initializeApp({ projectId, credential: applicationDefault() });
const db = getFirestore();

const users = await db.collection('users').get();
let changed = 0;
let batch = db.batch();
let pending = 0;
for (const doc of users.docs) {
  const data = doc.data();
  const update = Object.fromEntries(STRIPE_FIELDS.filter((f) => f in data).map((f) => [f, FieldValue.delete()]));
  // A Stripe-era "card payments on" without a Square connection is stale.
  if (data.cardPaymentsEnabled === true && !data.squareMerchantId) update.cardPaymentsEnabled = false;
  if (Object.keys(update).length === 0) continue;
  changed += 1;
  console.log(`${apply ? 'Updating' : 'Would update'} users/${doc.id}: ${Object.keys(update).join(', ')}`);
  if (!apply) continue;
  batch.update(doc.ref, update);
  if (++pending === 400) {
    await batch.commit();
    batch = db.batch();
    pending = 0;
  }
}
if (apply && pending > 0) await batch.commit();
console.log(`${changed} of ${users.size} profiles ${apply ? 'updated' : 'would be updated (dry run; add --apply to write)'} in ${projectId}.`);
