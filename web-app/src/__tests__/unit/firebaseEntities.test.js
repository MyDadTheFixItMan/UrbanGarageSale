// Runs the real entity code against a fake Firestore SDK that records every query, so these
// tests check which reads and writes the app actually makes.

// Each SDK helper returns a plain descriptor; getDocs / getDoc look results up in `store`.
jest.mock('firebase/firestore', () => {
  const store = { queries: [], getDocs: jest.fn(), getDoc: jest.fn(), batches: [] };
  const tag = (type) => (...args) => ({ type, args });
  return {
    __store: store,
    collection: (_db, name) => ({ type: 'collection', name }),
    doc: (...args) => (args.length === 1
      ? { type: 'doc', path: [args[0].name, 'new-id'], id: 'new-id' }
      : { type: 'doc', path: args.slice(1), id: args[args.length - 1] }),
    query: (ref, ...constraints) => {
      const q = { collection: ref.name, constraints };
      store.queries.push(q);
      return q;
    },
    where: (field, op, value) => ({ type: 'where', field, op, value }),
    orderBy: tag('orderBy'),
    startAt: tag('startAt'),
    endAt: tag('endAt'),
    startAfter: tag('startAfter'),
    limit: (n) => ({ type: 'limit', n }),
    documentId: () => '__name__',
    getDocs: (q) => store.getDocs(q),
    getDoc: (ref) => store.getDoc(ref),
    addDoc: jest.fn(async () => ({ id: 'added-id' })),
    updateDoc: jest.fn(async () => {}),
    deleteDoc: jest.fn(async () => {}),
    setDoc: jest.fn(async () => {}),
    getCountFromServer: jest.fn(),
    getAggregateFromServer: jest.fn(),
    sum: tag('sum'),
    serverTimestamp: () => 'SERVER_TIME',
    writeBatch: () => {
      const batch = { writes: [], set: (ref, data) => batch.writes.push({ ref, data }), commit: jest.fn(async () => store.commit?.()) };
      store.batches.push(batch);
      return batch;
    },
  };
});
jest.mock('firebase/functions', () => {
  const call = jest.fn(async () => ({ data: {} }));
  return { __call: call, httpsCallable: jest.fn(() => call) };
});
jest.mock('firebase/storage', () => ({
  ref: (_storage, url) => url,
  deleteObject: jest.fn(async () => {}),
}));
jest.mock('firebase/auth', () => ({ signOut: jest.fn(async () => {}) }));
jest.mock('@/api/firebase/app', () => ({
  auth: { currentUser: null, authStateReady: async () => {} },
  db: {},
  getFunctionsInstance: async () => ({}),
}));

import * as firestore from 'firebase/firestore';
import * as functionsSdk from 'firebase/functions';
import * as storageSdk from 'firebase/storage';
import * as authSdk from 'firebase/auth';
import { auth } from '@/api/firebase/app';
import { firebaseEntities } from '@/api/firebase/entities';

const store = firestore.__store;
const snapshot = (docs) => ({ docs: docs.map((d) => ({ id: d.id, data: () => d })) });
const docSnap = (data) => ({ id: data?.id, exists: () => Boolean(data), data: () => data });
const wheres = (q) => q.constraints.filter((c) => c.type === 'where').map((c) => `${c.field}${c.op}${c.value}`);
const limitOf = (q) => q.constraints.find((c) => c.type === 'limit')?.n;

const FAR_FUTURE = '2999-01-01';

beforeEach(() => {
  store.queries = [];
  store.batches = [];
  store.commit = undefined;
  store.getDocs.mockReset().mockResolvedValue(snapshot([]));
  store.getDoc.mockReset().mockResolvedValue(docSnap(null));
  auth.currentUser = { uid: 'user-1', email: 'seller@example.com', emailVerified: true };
  jest.clearAllMocks();
});

describe('GarageSale.filter', () => {
  it('fetches a single listing directly when given an id', async () => {
    store.getDoc.mockResolvedValue(docSnap({ id: 'sale-9', title: 'Big sale' }));
    await expect(firebaseEntities.GarageSale.filter({ id: 'sale-9' })).resolves.toEqual([{ id: 'sale-9', title: 'Big sale' }]);
    expect(store.queries).toHaveLength(0);
  });

  it('caps public searches without a location', async () => {
    await firebaseEntities.GarageSale.filter({ status: 'active' });
    expect(store.queries).toHaveLength(1);
    expect(store.queries[0].collection).toBe('publicListings');
    expect(wheres(store.queries[0])).toEqual([]);
    expect(limitOf(store.queries[0])).toBe(200);
  });

  it('does not cap a seller viewing their own listings', async () => {
    await firebaseEntities.GarageSale.filter({ status: 'active', user_id: 'user-1' });
    expect(wheres(store.queries[0])).toEqual(['user_id==user-1', 'status==active']);
    expect(limitOf(store.queries[0])).toBeUndefined();
  });

  it('reads only the geohash cells covering a radius search, capped per cell', async () => {
    const nearby = { id: 'near', status: 'active', end_date: FAR_FUTURE, latitude: -37.80, longitude: 144.97 };
    const outside = { id: 'far', status: 'active', end_date: FAR_FUTURE, latitude: -38.15, longitude: 144.36 };
    // Every cell returns both, so the overlap must also be de-duplicated.
    store.getDocs.mockResolvedValue(snapshot([nearby, outside]));

    const results = await firebaseEntities.GarageSale.filter({
      status: 'active', distance: '10', userLatitude: -37.8136, userLongitude: 144.9631,
    });

    expect(store.queries.length).toBeGreaterThan(0);
    store.queries.forEach((q) => {
      expect(q.constraints.some((c) => c.type === 'orderBy' && c.args[0] === 'geohash')).toBe(true);
      expect(limitOf(q)).toBe(100);
    });
    expect(results.map((r) => r.id)).toEqual(['near']);
  });

  it('gives visitors who are not signed in the public copies, which have no address', async () => {
    auth.currentUser = null;
    store.getDoc.mockResolvedValue(docSnap({ id: 'sale-9', title: 'Big sale' }));
    await firebaseEntities.GarageSale.filter({ id: 'sale-9' });
    expect(store.getDoc.mock.calls[0][0].path).toEqual(['publicListings', 'sale-9']);

    await firebaseEntities.GarageSale.filter({ status: 'active', postcode: '3226' });
    expect(store.queries[0].collection).toBe('publicListings');
    expect(wheres(store.queries[0])).toEqual(['postcode==3226']);
    expect(limitOf(store.queries[0])).toBe(200);

    await firebaseEntities.GarageSale.filter({ status: 'active', distance: '10', userLatitude: -37.8136, userLongitude: 144.9631 });
    expect(store.queries.slice(1).every((q) => q.collection === 'publicListings' && wheres(q).length === 0)).toBe(true);
  });

  it("finds nothing for a visitor asking for drafts or a seller's listings", async () => {
    auth.currentUser = null;
    await expect(firebaseEntities.GarageSale.filter({ status: 'draft' })).resolves.toEqual([]);
    await expect(firebaseEntities.GarageSale.filter({ status: 'active', user_id: 'user-1' })).resolves.toEqual([]);
    expect(store.queries).toHaveLength(0);
  });

  it('gives a seller the listing itself', async () => {
    store.getDoc.mockResolvedValue(docSnap({ id: 'sale-9', title: 'Big sale', address: '1 Smith St', user_id: 'user-1', status: 'active' }));
    await expect(firebaseEntities.GarageSale.filter({ id: 'sale-9' })).resolves.toEqual([{ id: 'sale-9', title: 'Big sale', address: '1 Smith St', user_id: 'user-1', status: 'active' }]);
    expect(store.getDoc.mock.calls[0][0].path).toEqual(['garageSales', 'sale-9']);
    await firebaseEntities.GarageSale.filter({ user_id: 'user-1' });
    expect(store.queries[0].collection).toBe('garageSales');
  });

  it("gives an admin someone else's live listing as everyone sees it, but a listing awaiting approval in full", async () => {
    const full = { id: 'sale-9', title: 'Big sale', address: '1 Smith St', user_id: 'seller-2', status: 'active' };
    const copy = { id: 'sale-9', title: 'Big sale', suburb: 'Fitzroy', approximate_location: true, address_visible_from: future };
    store.getDoc.mockImplementation(async (ref) => docSnap(ref.path[0] === 'garageSales' ? full : ref.path[0] === 'publicListings' ? copy : null));
    const [live] = await firebaseEntities.GarageSale.filter({ id: 'sale-9' });
    expect(live.address).toBeUndefined();
    expect(live.suburb).toBe('Fitzroy');

    store.getDoc.mockImplementation(async (ref) => docSnap(ref.path[0] === 'garageSales' ? { ...full, status: 'pending_approval' } : null));
    const [waiting] = await firebaseEntities.GarageSale.filter({ id: 'sale-9' });
    expect(waiting.address).toBe('1 Smith St');
  });

  // Public copies with the given ids, and the address of each, as Firestore would return them.
  function publicAndAddresses(copies, addresses) {
    store.getDoc.mockImplementation(async (ref) => {
      const [name, id] = ref.path;
      if (name === 'garageSales') throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      if (name === 'publicListings') return docSnap(copies.find((c) => c.id === id));
      if (name === 'listingAddresses') return docSnap(addresses[id]);
      return docSnap(null);
    });
  }
  const past = { toMillis: () => Date.now() - 60000 };
  const future = { toMillis: () => Date.now() + 86400000 };
  const exact = { address: '1 Smith St, Fitzroy VIC 3065', latitude: -37.8, longitude: 144.98 };

  it("gives other signed-in users the suburb only until 5am on the sale's first day", async () => {
    publicAndAddresses([{ id: 'sale-9', suburb: 'Fitzroy', latitude: -37.81, longitude: 144.97, approximate_location: true, address_visible_from: future }], { 'sale-9': exact });
    const [sale] = await firebaseEntities.GarageSale.filter({ id: 'sale-9' });
    expect(sale.address).toBeUndefined();
    expect(sale.approximate_location).toBe(true);
    expect(store.getDoc.mock.calls.map((c) => c[0].path[0])).toEqual(['garageSales', 'publicListings']);
  });

  it('adds the street address and exact pin once its 5am time has passed', async () => {
    publicAndAddresses([{ id: 'sale-9', suburb: 'Fitzroy', latitude: -37.81, longitude: 144.97, approximate_location: true, address_visible_from: past }], { 'sale-9': exact });
    const [sale] = await firebaseEntities.GarageSale.filter({ id: 'sale-9' });
    expect(sale).toMatchObject({ ...exact, suburb: 'Fitzroy', approximate_location: false });
  });

  it('adds addresses to search results and favourites only where they are shown', async () => {
    const copies = [
      { id: 'today', status: 'active', end_date: FAR_FUTURE, approximate_location: true, address_visible_from: past },
      { id: 'later', status: 'active', end_date: FAR_FUTURE, approximate_location: true, address_visible_from: future },
    ];
    store.getDocs.mockResolvedValue(snapshot(copies));
    publicAndAddresses(copies, { today: exact, later: exact });
    const results = await firebaseEntities.GarageSale.filter({ status: 'active' });
    expect(results.find((r) => r.id === 'today').address).toBe(exact.address);
    expect(results.find((r) => r.id === 'later').address).toBeUndefined();
    expect(store.getDoc.mock.calls.map((c) => c[0].path.join('/'))).toEqual(['listingAddresses/today']);

    store.getDoc.mockClear();
    const saved = await firebaseEntities.GarageSale.publicByIds(['today', 'later']);
    expect(saved.map((r) => [r.id, r.address])).toEqual([['today', exact.address], ['later', undefined]]);
  });

  it('keeps the suburb only when an address that should be shown cannot be read', async () => {
    const copies = [{ id: 'sale-9', status: 'active', end_date: FAR_FUTURE, approximate_location: true, address_visible_from: past }];
    store.getDocs.mockResolvedValue(snapshot(copies));
    store.getDoc.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    const [sale] = await firebaseEntities.GarageSale.filter({ status: 'active' });
    expect(sale.address).toBeUndefined();
  });

  it('never asks for addresses for a visitor who is not signed in', async () => {
    auth.currentUser = null;
    store.getDocs.mockResolvedValue(snapshot([{ id: 'today', status: 'active', end_date: FAR_FUTURE, address_visible_from: past }]));
    const [sale] = await firebaseEntities.GarageSale.filter({ status: 'active' });
    expect(sale.address).toBeUndefined();
    expect(store.getDoc).not.toHaveBeenCalled();
  });

  it('hides listings that have ended unless includePast is set', async () => {
    store.getDocs.mockResolvedValue(snapshot([
      { id: 'current', end_date: FAR_FUTURE },
      { id: 'ended', end_date: '2000-01-01' },
    ]));
    expect((await firebaseEntities.GarageSale.filter({})).map((r) => r.id)).toEqual(['current']);
    expect((await firebaseEntities.GarageSale.filter({ includePast: true })).map((r) => r.id)).toEqual(['current', 'ended']);
  });
});

describe('GarageSale writes', () => {
  it('stamps new listings with the owner, a draft status and a geohash', async () => {
    await firebaseEntities.GarageSale.create({ title: 'Sale', latitude: -37.8, longitude: 144.9 });
    const written = firestore.addDoc.mock.calls[0][1];
    expect(written).toMatchObject({ title: 'Sale', user_id: 'user-1', status: 'draft' });
    expect(written.geohash).toMatch(/^r1/);
  });

  it('refuses to create a listing when signed out', async () => {
    auth.currentUser = null;
    await expect(firebaseEntities.GarageSale.create({ title: 'Sale' })).rejects.toMatchObject({ code: 'auth/no-current-user' });
    expect(firestore.addDoc).not.toHaveBeenCalled();
  });

  it('recomputes the geohash when coordinates change', async () => {
    store.getDoc.mockResolvedValue(docSnap({ id: 'sale-1' }));
    await firebaseEntities.GarageSale.update('sale-1', { latitude: -33.87, longitude: 151.21 });
    expect(firestore.updateDoc.mock.calls[0][1].geohash).toMatch(/^r3/);
  });
});

describe('SavedListing', () => {
  it('reads the signed-in user\'s saved listings by account ID only, so an email change keeps them', async () => {
    await firebaseEntities.SavedListing.mine();
    expect(wheres(store.queries[0])).toEqual(['user_id==user-1']);
  });

  it('saves only the listing ID and owner, not the email address', async () => {
    await firebaseEntities.SavedListing.create({ garage_sale_id: 'sale-3', user_email: 'ignored@example.com' });
    const written = firestore.addDoc.mock.calls[0][1];
    expect(written).toEqual({ garage_sale_id: 'sale-3', user_id: 'user-1', created_at: expect.any(Date) });
  });
});

describe('ContactMessage.create', () => {
  it('writes the message and the rate-limit marker in one batch, trimming long fields', async () => {
    await firebaseEntities.ContactMessage.create({ name: 'N'.repeat(500), email: 'forged@b.c', message: 'hello' });
    const [batch] = store.batches;
    expect(batch.writes.map((w) => w.ref.path[0])).toEqual(['contactRateLimits', 'contactMessages']);
    expect(batch.writes[1].data).toMatchObject({ email: 'seller@example.com', message: 'hello', user_id: 'user-1', status: 'unread' });
    expect(batch.writes[0].data.messageId).toBe(batch.writes[1].ref.id);
    expect(batch.writes[1].data.name).toHaveLength(100);
  });

  it('asks unverified accounts to verify their email first', async () => {
    auth.currentUser.emailVerified = false;
    await expect(firebaseEntities.ContactMessage.create({ message: 'hi' })).rejects.toThrow('verify your email');
    expect(store.batches).toHaveLength(0);
  });

  it('explains the per-minute limit when Firestore rejects the write', async () => {
    store.commit = () => { throw Object.assign(new Error('denied'), { code: 'permission-denied' }); };
    await expect(firebaseEntities.ContactMessage.create({ message: 'again' })).rejects.toThrow('Please wait a minute');
  });
});

describe('GarageSale.delete', () => {
  it('deletes the listing and its waiting edit but leaves photo deletion to the server', async () => {
    await firebaseEntities.GarageSale.delete('sale-1');
    expect(firestore.deleteDoc).toHaveBeenCalledTimes(2);
    expect(storageSdk.deleteObject).not.toHaveBeenCalled();
  });
});

describe('User.delete', () => {
  it('goes through the admin Cloud Function rather than deleting the document directly', async () => {
    await firebaseEntities.User.delete('user-42');
    expect(functionsSdk.httpsCallable).toHaveBeenCalledWith(expect.anything(), 'deleteUser');
    expect(functionsSdk.__call).toHaveBeenCalledWith({ userId: 'user-42' });
    expect(firestore.deleteDoc).not.toHaveBeenCalled();
  });
});

describe('User.deleteMe', () => {
  it('calls deleteMyAccount and then signs out locally', async () => {
    await expect(firebaseEntities.User.deleteMe()).resolves.toEqual({ deleted: true });
    expect(functionsSdk.httpsCallable).toHaveBeenCalledWith(expect.anything(), 'deleteMyAccount');
    expect(authSdk.signOut).toHaveBeenCalled();
    expect(firestore.deleteDoc).not.toHaveBeenCalled();
  });

  it('turns the server recent-login refusal into app/recent-login-required and stays signed in', async () => {
    functionsSdk.__call.mockRejectedValueOnce(Object.assign(new Error('Please sign in again'), {
      code: 'functions/failed-precondition', details: { reason: 'recent-login-required' },
    }));
    await expect(firebaseEntities.User.deleteMe()).rejects.toMatchObject({ code: 'app/recent-login-required', message: 'Please sign in again' });
    expect(authSdk.signOut).not.toHaveBeenCalled();
  });

  it('needs a signed-in user', async () => {
    auth.currentUser = null;
    await expect(firebaseEntities.User.deleteMe()).rejects.toThrow(/sign in/i);
    expect(functionsSdk.__call).not.toHaveBeenCalled();
  });
});

describe('admin paging', () => {
  it('asks for one extra document to know whether another page exists', async () => {
    const docs = Array.from({ length: 26 }, (_, i) => ({ id: `u${i}` }));
    store.getDocs.mockResolvedValue(snapshot(docs));
    const page = await firebaseEntities.User.page({ state: 'VIC' });
    expect(limitOf(store.queries[0])).toBe(26);
    expect(wheres(store.queries[0])).toEqual(['state==VIC']);
    expect(page.items).toHaveLength(25);
    expect(page.cursor).not.toBeNull();
  });

  it('returns no cursor on the last page', async () => {
    store.getDocs.mockResolvedValue(snapshot([{ id: 'only' }]));
    const page = await firebaseEntities.ContactMessage.page();
    expect(page.items).toEqual([{ id: 'only' }]);
    expect(page.cursor).toBeNull();
  });
});
