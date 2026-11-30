import {
  collection,
  query,
  where,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  getDoc,
  setDoc,
  orderBy,
  startAt,
  endAt,
  limit,
  startAfter,
  documentId,
  getCountFromServer,
  getAggregateFromServer,
  sum,
  writeBatch,
  serverTimestamp
} from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import { geohashQueryBounds } from 'geofire-common';
import { auth, db, getFunctionsInstance } from './app';
import { LISTING_STATUS, PAYMENT_STATUS } from '@/lib/listings';
import { AppError, toAppError } from '@/lib/appError';
import {
  MAX_LISTINGS_PER_CELL,
  MAX_LISTINGS_UNLOCATED,
  withGeohash,
  hasLocationFilter,
  radiusKm,
  refineListingResults
} from './listingSearch';

const toRecords = (snapshot) => snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

function requireUser(message = 'Please sign in and try again.') {
  const user = auth.currentUser;
  if (!user) throw new AppError(message, { code: 'auth/no-current-user' });
  return user;
}

// Only a listing's seller and admins may read it (garageSales), as it holds the street address.
// Everyone else reads publicListings, copies of live listings with the suburb but no address and
// an approximate pin. Signed-in users add the address and exact pin from listingAddresses, which
// they may read from 5am on the sale's first day (firestore.rules,
// web-app/functions/lib/publicListing.js). Both wait for Firebase to restore a saved sign-in, so a
// returning user isn't treated as a visitor while the page loads.
async function signedInUser() {
  await auth.authStateReady();
  return auth.currentUser;
}

// Whether the listing's address may be read now (address_visible_from has passed).
export function addressIsVisible(listing, now = Date.now()) {
  const from = listing?.address_visible_from;
  const millis = typeof from?.toMillis === 'function' ? from.toMillis() : from ? new Date(from).getTime() : NaN;
  return Number.isFinite(millis) && millis <= now;
}

// Public copies, with the street address and exact pin of each one whose 5am time has passed
// when a user is signed in. An address that can't be read yet (a clock running fast) is left out.
async function withAddresses(listings) {
  if (!(await signedInUser())) return listings;
  return Promise.all(listings.map(async (listing) => {
    if (!addressIsVisible(listing)) return listing;
    const snap = await getDoc(doc(db, 'listingAddresses', listing.id)).catch(() => null);
    if (!snap?.exists()) return listing;
    const { address, latitude, longitude } = snap.data();
    return {
      ...listing,
      address,
      ...(latitude != null && longitude != null ? { latitude, longitude, approximate_location: false } : {}),
    };
  }));
}

// Equality filters for the given fields, skipping ones that are not set.
function equalityConstraints(filters, fields) {
  return fields.filter((field) => filters[field]).map((field) => where(field, '==', filters[field]));
}

async function updateAndReload(collectionName, id, data) {
  const docRef = doc(db, collectionName, id);
  await updateDoc(docRef, data);
  const docSnap = await getDoc(docRef);
  return { id: docSnap.id, ...docSnap.data() };
}

// Admin lists read one page at a time instead of whole collections.
const ADMIN_PAGE_SIZE = 25;
export const AU_STATES = ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'];

// One page of a query. `cursor` is the last document of the previous page; the returned
// cursor is null when there are no more pages.
async function fetchPage(collectionName, constraints, cursor) {
  const snapshot = await getDocs(query(
    collection(db, collectionName), ...constraints, ...(cursor ? [startAfter(cursor)] : []), limit(ADMIN_PAGE_SIZE + 1)
  ));
  const docs = snapshot.docs.slice(0, ADMIN_PAGE_SIZE);
  return {
    items: docs.map((d) => ({ id: d.id, ...d.data() })),
    cursor: snapshot.docs.length > ADMIN_PAGE_SIZE ? docs[docs.length - 1] : null
  };
}

// Loads the given documents one by one; ones the user may not read are skipped.
async function getByIds(collectionName, ids = []) {
  const unique = [...new Set(ids.filter(Boolean))];
  const docs = await Promise.all(unique.map((id) => getDoc(doc(db, collectionName, id)).catch(() => null)));
  return docs.filter((d) => d && d.exists()).map((d) => ({ id: d.id, ...d.data() }));
}

const countOf = async (collectionName, ...constraints) =>
  (await getCountFromServer(query(collection(db, collectionName), ...constraints))).data().count;

const sumOf = async (collectionName, field, ...constraints) =>
  (await getAggregateFromServer(query(collection(db, collectionName), ...constraints), { total: sum(field) })).data().total || 0;

// Local calendar date as YYYY-MM-DD, the format listings store start_date/end_date in.
function localIsoDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Calls a Cloud Function and resolves to its result. A failure becomes an AppError that keeps the
// server's message, which callable functions write for users (HttpsError).
// A callable Cloud Function (the Functions SDK loads on first use, see app.js).
async function callable(name) {
  const [{ httpsCallable }, functions] = await Promise.all([import('firebase/functions'), getFunctionsInstance()]);
  return httpsCallable(functions, name);
}

async function callFunction(name, data) {
  try {
    return (await (await callable(name))(data)).data;
  } catch (error) {
    throw toAppError(error, 'That request failed. Please try again.');
  }
}

// Firestore entity management
export const firebaseEntities = {
  GarageSale: {
    create: async (data) => {
      const user = requireUser();
      const docRef = await addDoc(collection(db, 'garageSales'), {
        ...withGeohash(data),
        user_id: user.uid,
        created_at: new Date(),
        status: data.status || LISTING_STATUS.DRAFT
      });
      return { id: docRef.id, ...data };
    },

    filter: async (filters = {}) => {
      const user = await signedInUser();
      if (filters.id) {
        // The seller reads their listing itself. Admins do too while it isn't live (awaiting
        // approval, rejected or ended, which have no public copy), but see a live listing as
        // everyone else does, so its address also waits for 5am on the first day. The admin
        // dashboard shows them the address.
        const own = user ? await getDoc(doc(db, 'garageSales', filters.id)).catch(() => null) : null;
        if (own?.exists() && (own.data().user_id === user.uid || own.data().status !== LISTING_STATUS.ACTIVE)) {
          return [{ id: own.id, ...own.data() }];
        }
        const docSnap = await getDoc(doc(db, 'publicListings', filters.id));
        return docSnap.exists() ? withAddresses([{ id: docSnap.id, ...docSnap.data() }]) : [];
      }

      // A seller's own listings, or listings that aren't live, come from garageSales (the rules
      // allow only the seller's own, or an admin). Searches of live listings read the public
      // copies, which exist only for live listings, so their status filter isn't needed.
      const isPublic = !filters.user_id && filters.status === LISTING_STATUS.ACTIVE;
      if (!isPublic && !user) return [];
      const collectionName = isPublic ? 'publicListings' : 'garageSales';
      const garageSalesRef = collection(db, collectionName);
      const constraints = equalityConstraints(filters, isPublic ? ['postcode'] : ['user_id', 'status', 'postcode']);
      let results;

      if (filters.status === LISTING_STATUS.ACTIVE && hasLocationFilter(filters)) {
        // Radius search: only the geohash cells covering the radius are read.
        const bounds = geohashQueryBounds([filters.userLatitude, filters.userLongitude], radiusKm(filters) * 1000);
        const snapshots = await Promise.all(bounds.map(([start, end]) => getDocs(query(
          garageSalesRef, ...constraints, orderBy('geohash'), startAt(start), endAt(end), limit(MAX_LISTINGS_PER_CELL)
        ))));
        results = snapshots.flatMap(toRecords);
      } else {
        // Public searches without a location are capped; owner and admin views are not.
        const capped = filters.status === LISTING_STATUS.ACTIVE && !filters.user_id;
        const snapshot = await getDocs(query(garageSalesRef, ...constraints, ...(capped ? [limit(MAX_LISTINGS_UNLOCATED)] : [])));
        results = toRecords(snapshot);
      }
      if (isPublic) results = await withAddresses(results);

      return refineListingResults(results, filters);
    },

    // Admin: the listings themselves. Listings the user may not read are skipped.
    getByIds: (ids) => getByIds('garageSales', ids),

    // Live listings as anyone sees them (public copies, with the address once it's shown), for a
    // buyer's favourites. Listings no longer live have no copy, so they're skipped.
    publicByIds: async (ids) => withAddresses(await getByIds('publicListings', ids)),

    // Admin: one page of listings, optionally with a single status.
    /** @param {{ status?: string, cursor?: any }} [options] */
    page: ({ status, cursor } = {}) => fetchPage('garageSales', [
      ...(status ? [where('status', '==', status)] : []),
      orderBy(documentId())
    ], cursor),

    update: (id, data) => updateAndReload('garageSales', id, withGeohash(data)),

    // Admin: rejects a listing awaiting approval and refunds its listing fee (Cloud Function).
    reject: async (id, reason) => {
      const result = await (await callable('rejectListing'))({ saleId: id, reason });
      return result.data;
    },

    // The server then deletes the photos no other listing of the seller's uses
    // (cleanUpListingPhotos in web-app/functions/index.js); sellers can't delete photos themselves,
    // so the picture behind an approved photo can't be swapped (storage.rules).
    delete: async (id) => {
      await deleteDoc(doc(db, 'listingEdits', id)).catch(() => null);
      await deleteDoc(doc(db, 'garageSales', id));
      return { id, deleted: true };
    }
  },

  // A seller's proposed changes to their live listing, one per listing and keyed by its ID. The
  // listing itself stays as approved until an admin approves them.
  ListingEdit: {
    get: async (saleId) => {
      const snap = await getDoc(doc(db, 'listingEdits', saleId));
      return snap.exists() ? { id: snap.id, ...snap.data() } : null;
    },

    mine: async () => {
      const user = requireUser();
      return toRecords(await getDocs(query(collection(db, 'listingEdits'), where('user_id', '==', user.uid))));
    },

    // Replaces any earlier edit, including one that was refused. The server deletes the photos
    // only the earlier one used (cleanUpListingEditPhotos in web-app/functions/index.js).
    submit: async (saleId, changes) => {
      const user = requireUser();
      await setDoc(doc(db, 'listingEdits', saleId), {
        ...changes,
        user_id: user.uid,
        status: 'pending',
        submitted_at: serverTimestamp()
      });
    },

    // Admin: one page of edits waiting for approval.
    /** @param {{ cursor?: any }} [options] */
    page: ({ cursor } = {}) => fetchPage('listingEdits', [
      where('status', '==', 'pending'),
      orderBy(documentId())
    ], cursor),

    // Admin: puts the changes live on the listing and deletes the photos they replaced (Cloud Function).
    approve: async ({ id }) => {
      await (await callable('approveListingEdit'))({ saleId: id });
    },

    // Admin: keeps the listing as it is and tells the seller why (Cloud Function).
    refuse: async (saleId, reason) => {
      const result = await (await callable('refuseListingEdit'))({ saleId, reason });
      return result.data;
    }
  },

  // Saved listings belong to an account by user_id only, so they survive an email change.
  SavedListing: {
    create: async ({ garage_sale_id }) => {
      const user = requireUser();
      const docRef = await addDoc(collection(db, 'savedListings'), {
        garage_sale_id,
        user_id: user.uid,
        created_at: new Date()
      });
      return { id: docRef.id, garage_sale_id };
    },

    // The signed-in user's saved listings.
    mine: async () => {
      const user = requireUser();
      return toRecords(await getDocs(query(collection(db, 'savedListings'), where('user_id', '==', user.uid))));
    },

    delete: async (id) => {
      await deleteDoc(doc(db, 'savedListings', id));
    }
  },

  User: {
    filter: async (filters = {}) => {
      const constraints = equalityConstraints(filters, ['role', 'state']);
      return toRecords(await getDocs(query(collection(db, 'users'), ...constraints)));
    },

    getByIds: (ids) => getByIds('users', ids),

    // Admin: one page of users, optionally narrowed to a state and/or exact postcode.
    /** @param {{ state?: string, postcode?: string, cursor?: any }} [options] */
    page: ({ state, postcode, cursor } = {}) => fetchPage('users', [
      ...equalityConstraints({ state, postcode }, ['state', 'postcode']),
      orderBy(documentId())
    ], cursor),

    update: (id, data) => updateAndReload('users', id, data),

    // Admin: sets the admin claim and role, and records the change in the audit log.
    setRole: async (id, role) => {
      await (await callable('setUserRole'))({ userId: id, role });
      return { id, role };
    },

    delete: async (id) => {
      // Admin-only Cloud Function: removes the auth account and the user's personal data.
      requireUser('Not authenticated. Please log in to delete users.');
      await (await callable('deleteUser'))({ userId: id });
      return { id, deleted: true };
    },

    // Deletes the signed-in user's own account and personal data (Cloud Function deleteMyAccount).
    // The server refuses unless the user signed in within the last 10 minutes; that error has
    // code 'app/recent-login-required'. The local session is signed out afterwards.
    deleteMe: async () => {
      requireUser('Please sign in to delete your account.');
      try {
        await (await callable('deleteMyAccount'))({});
      } catch (error) {
        if (error?.details?.reason === 'recent-login-required') {
          throw new AppError(error.message, { code: 'app/recent-login-required', cause: error });
        }
        throw error;
      }
      try {
        await signOut(auth);
      } catch {
        // The account is already gone; a failed local sign-out doesn't matter.
      }
      return { deleted: true };
    }
  },

  Payment: {
    create: async (data) => {
      const user = requireUser();
      const docRef = await addDoc(collection(db, 'payments'), {
        ...data,
        user_id: user.uid,
        user_email: user.email,
        created_at: new Date(),
        status: data.status || PAYMENT_STATUS.PENDING
      });
      return { id: docRef.id, ...data };
    },

    filter: async (filters = {}) => {
      const constraints = equalityConstraints(filters, ['user_id', 'status']);
      return toRecords(await getDocs(query(collection(db, 'payments'), ...constraints)));
    },

    // Admin: one page of payments, newest first, optionally only those made since a date.
    /** @param {{ since?: Date, cursor?: any }} [options] */
    page: ({ since, cursor } = {}) => fetchPage('payments', [
      ...(since ? [where('created_at', '>=', since)] : []),
      orderBy('created_at', 'desc')
    ], cursor),

    update: (id, data) => updateAndReload('payments', id, data)
  },

  ContactMessage: {
    // Written together with the sender's rate-limit marker; Firestore rules allow one message
    // per user per minute and limit field sizes. Replies go to the verified account email.
    create: async (data) => {
      const user = requireUser('Please sign in to send a message.');
      if (!user.emailVerified) {
        throw new AppError('Please verify your email address first. Check your inbox for the verification link.', {
          code: 'auth/unverified-email',
        });
      }
      const messageRef = doc(collection(db, 'contactMessages'));
      const batch = writeBatch(db);
      batch.set(doc(db, 'contactRateLimits', user.uid), { last: serverTimestamp(), messageId: messageRef.id });
      batch.set(messageRef, {
        name: String(data.name || '').slice(0, 100),
        email: user.email,
        message: String(data.message || '').slice(0, 4000),
        user_id: user.uid,
        status: 'unread',
        created_at: serverTimestamp()
      });
      try {
        await batch.commit();
      } catch (error) {
        if (error.code === 'permission-denied') {
          throw new AppError('Please wait a minute before sending another message.', { code: 'app/rate-limited', cause: error });
        }
        throw error;
      }
      return { id: messageRef.id, ...data };
    },

    filter: async (filters = {}) => {
      const constraints = equalityConstraints(filters, ['status']);
      return toRecords(await getDocs(query(collection(db, 'contactMessages'), orderBy('created_at', 'desc'), ...constraints)));
    },

    // Admin: one page of messages, newest first.
    /** @param {{ cursor?: any }} [options] */
    page: ({ cursor } = {}) => fetchPage('contactMessages', [orderBy('created_at', 'desc')], cursor),

    update: (id, data) => updateAndReload('contactMessages', id, data),

    delete: async (id) => {
      await deleteDoc(doc(db, 'contactMessages', id));
    }
  },

  // Admin dashboard totals, computed by Firestore aggregation queries so no collection is
  // downloaded. Each aggregation costs one read per 1,000 matching documents.
  AdminStats: {
    get: async () => {
      const monthStart = new Date();
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);

      const [
        totalListings, activeListings, pendingListings, pendingEdits, draftListings, completedListings,
        totalRevenue, monthlyRevenue, unreadMessages, totalUsers, listingsByState, usersByState
      ] = await Promise.all([
        countOf('garageSales'),
        countOf('garageSales', where('status', '==', LISTING_STATUS.ACTIVE), where('end_date', '>=', localIsoDate())),
        countOf('garageSales', where('status', '==', LISTING_STATUS.PENDING_APPROVAL)),
        countOf('listingEdits', where('status', '==', 'pending')),
        countOf('garageSales', where('status', '==', LISTING_STATUS.DRAFT)),
        countOf('garageSales', where('status', '==', LISTING_STATUS.COMPLETED)),
        sumOf('payments', 'amount', where('status', '==', PAYMENT_STATUS.COMPLETED)),
        sumOf('payments', 'amount', where('status', '==', PAYMENT_STATUS.COMPLETED), where('created_at', '>=', monthStart)),
        countOf('contactMessages', where('status', '==', 'unread')),
        countOf('users'),
        Promise.all(AU_STATES.map((state) => countOf('garageSales', where('state', '==', state)))),
        Promise.all(AU_STATES.map((state) => countOf('users', where('state', '==', state))))
      ]);

      return {
        totalListings, activeListings, pendingListings, pendingEdits, draftListings, completedListings,
        totalRevenue, monthlyRevenue, unreadMessages, totalUsers,
        byState: AU_STATES.map((state, i) => ({ state, listings: listingsByState[i], users: usersByState[i] }))
      };
    },

    // Top 10 postcodes by listing count, counted server-side by an admin Cloud Function.
    topPostcodes: async (state) => {
      const result = await (await callable('adminTopPostcodes'))({ state: state || null });
      const data = /** @type {{ postcodes?: Array<{ name: string, count: number }> }} */ (result.data);
      return data.postcodes || [];
    }
  },

  // One-use codes an admin sends a person so they can publish one listing without paying. Cloud
  // Functions make, cancel and redeem them; only admins can read them (firestore.rules).
  FreeListingCode: {
    // Admin: the 50 newest codes.
    recent: async () => toRecords(await getDocs(query(
      collection(db, 'freeListingCodes'), orderBy('created_at', 'desc'), limit(50)
    ))),

    // Admin: makes a code, and emails it when an email address is given. Resolves to
    // { code, emailed, expiresOn }.
    /** @param {{ name?: string, email?: string, note?: string, expiresOn: string }} details */
    create: (details) => callFunction('createFreeListingCode', details),

    // Admin: stops an unused code from working.
    /** @param {string} code */
    cancel: (code) => callFunction('cancelFreeListingCode', { code }),

    // Seller: whether a code can be used, without using it up. Resolves to { code, expiresOn },
    // with the code written the standard way; rejects with the reason it can't be used.
    /** @param {string} code */
    check: (code) => callFunction('checkFreeListingCode', { code }),

    // Seller: publishes their unpaid listing with the code. It then waits for approval like a
    // paid listing, and the code can't be used again.
    /**
     * @param {string} saleId
     * @param {string} code
     */
    redeem: (saleId, code) => callFunction('redeemFreeListingCode', { saleId, code }),
  },

  // App Settings (single document store)
  AppSettings: {
    get: async () => {
      try {
        const docSnap = await getDoc(doc(db, 'appSettings', 'default'));
        return docSnap.exists() ? { id: docSnap.id, ...docSnap.data() } : {};
      } catch (error) {
        console.error('✗ Error getting app settings:', error);
        return {};
      }
    },

    update: async (data) => {
      try {
        const docRef = doc(db, 'appSettings', 'default');
        await setDoc(docRef, data, { merge: true });
        const docSnap = await getDoc(docRef);
        return { id: docSnap.id, ...docSnap.data() };
      } catch (error) {
        console.error('✗ Error updating app settings:', error);
        throw error;
      }
    }
  }
};
