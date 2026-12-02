// An in-memory stand-in for the parts of firebase-admin the API uses, so handlers can be tested
// end to end without the emulator. Install with setFirebaseAdminForTests(createFakeFirebase()).

class FakeTimestamp {
  constructor(ms) { this.ms = ms; }
  static now() { return new FakeTimestamp(Date.now()); }
  static fromMillis(ms) { return new FakeTimestamp(ms); }
  toMillis() { return this.ms; }
}

const DELETE = Symbol('delete');
class Increment { constructor(n) { this.n = n; } }

const FieldValue = {
  delete: () => DELETE,
  increment: (n) => new Increment(n),
};

function apply(existing, data, merge) {
  const next = merge ? { ...(existing || {}) } : {};
  for (const [key, value] of Object.entries(data)) {
    if (value === DELETE) delete next[key];
    else if (value instanceof Increment) next[key] = (next[key] || 0) + value.n;
    else next[key] = value;
  }
  return next;
}

const comparable = (v) => (v instanceof FakeTimestamp ? v.ms : v);

export function createFakeFirebase({ users = {} } = {}) {
  const store = new Map(); // 'collection/id' -> data
  let autoId = 0;

  // A shallow copy keeps timestamps as FakeTimestamps (structuredClone would drop their methods).
  const snapshot = (id, data) => ({ id, exists: data !== undefined, data: () => (data === undefined ? undefined : { ...data }) });

  function docRef(collection, id) {
    const path = `${collection}/${id}`;
    return {
      id,
      path,
      get: async () => snapshot(id, store.get(path)),
      set: async (data, options = {}) => { store.set(path, apply(store.get(path), data, options.merge)); },
      update: async (data) => {
        if (!store.has(path)) throw new Error(`No document to update: ${path}`);
        store.set(path, apply(store.get(path), data, true));
      },
      delete: async () => { store.delete(path); },
    };
  }

  function query(collection, filters = [], max = Infinity) {
    return {
      where: (field, op, value) => query(collection, [...filters, { field, op, value }], max),
      limit: (n) => query(collection, filters, n),
      get: async () => {
        const docs = [];
        for (const [path, data] of store) {
          const [col, id] = path.split('/');
          if (col !== collection) continue;
          const ok = filters.every(({ field, op, value }) => {
            const a = comparable(data[field]);
            const b = comparable(value);
            if (a === undefined) return false;
            return op === '==' ? a === b : op === '<=' ? a <= b : op === '<' ? a < b : op === '>=' ? a >= b : a > b;
          });
          if (ok) docs.push({ ...snapshot(id, data), ref: docRef(collection, id) });
          if (docs.length >= max) break;
        }
        return { size: docs.length, docs, empty: docs.length === 0 };
      },
    };
  }

  const db = {
    collection: (name) => ({
      doc: (id) => docRef(name, id ?? `auto${++autoId}`),
      ...query(name),
    }),
    runTransaction: async (fn) => {
      const writes = [];
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, options) => { writes.push(() => ref.set(data, options)); },
        update: (ref, data) => { writes.push(() => ref.update(data)); },
        delete: (ref) => { writes.push(() => ref.delete()); },
      };
      const result = await fn(tx);
      for (const write of writes) await write();
      return result;
    },
    batch: () => {
      const writes = [];
      return {
        set: (ref, data, options) => { writes.push(() => ref.set(data, options)); },
        update: (ref, data) => { writes.push(() => ref.update(data)); },
        delete: (ref) => { writes.push(() => ref.delete()); },
        commit: async () => { for (const write of writes) await write(); },
      };
    },
  };

  const firestore = () => db;
  firestore.FieldValue = FieldValue;
  firestore.Timestamp = FakeTimestamp;

  return {
    store,
    Timestamp: FakeTimestamp,
    // ID tokens are the uid; `users` gives each one's decoded claims (2FA on by default).
    auth: () => ({
      verifyIdToken: async (token) => {
        if (!users[token]) throw new Error('bad token');
        return { uid: token, two_fa_enabled: true, firebase: { sign_in_second_factor: 'phone' }, ...users[token] };
      },
    }),
    appCheck: () => ({ verifyToken: async () => ({}) }),
    firestore,
  };
}

// A minimal Express/Vercel-style response that records what the handler sent.
export function fakeRes() {
  const res = { statusCode: 0, body: null, headers: {} };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  res.end = () => res;
  return res;
}

export function fakeReq({ uid, body = {}, method = 'POST', headers = {} } = {}) {
  return {
    method,
    body,
    headers: { ...(uid ? { authorization: `Bearer ${uid}` } : {}), ...headers },
  };
}

// Replaces global fetch with a router of Square responses: routes['GET /v2/locations'] = (req) => ...
// Each route returns [status, body] or a body (status 200). Unmatched requests fail the test.
export function mockSquareFetch(routes) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method || 'GET'} ${u.pathname}`;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ key, url: u, headers: init.headers, body });
    const route = routes[key];
    if (!route) throw new Error(`Unexpected Square call: ${key}`);
    const out = await route({ url: u, headers: init.headers, body });
    const [status, data] = Array.isArray(out) ? out : [200, out];
    return { ok: status >= 200 && status < 300, status, json: async () => data };
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}
