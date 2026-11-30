// A small in-memory stand-in for the parts of the Firestore Admin SDK and Cloud Storage that the
// marketing service uses, so its approval and publishing logic can be tested without the emulator.
// Transactions run directly (no contention), which is enough for these tests.

class Timestamp {
    constructor(ms) { this.ms = ms; }
    static now() { return new Timestamp(Date.now()); }
    static fromDate(date) { return new Timestamp(date.getTime()); }
    static fromMillis(ms) { return new Timestamp(ms); }
    toDate() { return new Date(this.ms); }
    toMillis() { return this.ms; }
}

const SERVER_TIME = Symbol('serverTimestamp');
const DELETE = Symbol('delete');
const FieldValue = { serverTimestamp: () => SERVER_TIME, delete: () => DELETE };

// Like Firestore, refuses undefined anywhere in a write, so the tests catch it.
function refuseUndefined(value, path = '') {
    if (value === undefined) throw new Error(`Cannot use "undefined" as a Firestore value (found in field "${path}")`);
    if (value && typeof value === 'object' && !(value instanceof Timestamp) && !(value instanceof Date) && !Buffer.isBuffer(value)) {
        for (const [k, v] of Object.entries(value)) refuseUndefined(v, path ? `${path}.${k}` : k);
    }
}

function resolve(value) {
    refuseUndefined(value);
    if (value === SERVER_TIME) return Timestamp.now();
    if (Array.isArray(value)) return value.map(resolve);
    if (value && typeof value === 'object' && !(value instanceof Timestamp) && !(value instanceof Date)) {
        return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== DELETE && v !== undefined).map(([k, v]) => [k, resolve(v)]));
    }
    return value;
}

function mergeInto(target, patch) {
    const out = { ...target };
    for (const [k, v] of Object.entries(patch)) {
        if (v === DELETE) delete out[k];
        else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Timestamp) && !(v instanceof Date) && v !== SERVER_TIME && out[k] && typeof out[k] === 'object') out[k] = mergeInto(out[k], v);
        else out[k] = resolve(v);
    }
    return out;
}

// A deep copy that keeps Timestamps as Timestamps (structuredClone would turn them into plain objects).
function copy(value) {
    if (value instanceof Timestamp) return new Timestamp(value.ms);
    if (value instanceof Date) return new Date(value.getTime());
    if (Buffer.isBuffer(value)) return Buffer.from(value);
    if (Array.isArray(value)) return value.map(copy);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)]));
    return value;
}

let autoId = 0;
const newId = () => `auto${String(++autoId).padStart(12, '0')}`;

function createDb() {
    const docs = new Map();

    const snapshot = (path, fields = null) => {
        const full = docs.get(path);
        // select(): only the named fields come back, as in Firestore.
        const data = full && fields ? Object.fromEntries(fields.filter((f) => f in full).map((f) => [f, full[f]])) : full;
        return {
            id: path.split('/').pop(),
            exists: data !== undefined,
            data: () => (data === undefined ? undefined : copy(data)),
            get: (field) => field.split('.').reduce((o, k) => o?.[k], data),
            ref: docRef(path),
            createTime: data ? Timestamp.now() : undefined,
        };
    };

    function docRef(path) {
        return {
            id: path.split('/').pop(),
            path,
            get: async () => snapshot(path),
            set: async (data, opts) => { docs.set(path, opts?.merge ? mergeInto(docs.get(path) || {}, data) : resolve(data)); },
            update: async (data) => {
                if (!docs.has(path)) throw new Error(`no document ${path}`);
                // Like Firestore, "a.b" in update() sets field b inside map a, leaving a's other fields.
                let doc = docs.get(path);
                for (const [key, value] of Object.entries(data)) {
                    const parts = key.split('.');
                    if (parts.length === 1) {
                        doc = mergeInto(doc, { [key]: value });
                        continue;
                    }
                    const nested = { ...(doc[parts[0]] || {}) };
                    nested[parts[1]] = resolve(value);
                    doc = { ...doc, [parts[0]]: nested };
                }
                docs.set(path, doc);
            },
            create: async (data) => {
                if (docs.has(path)) throw Object.assign(new Error('exists'), { code: 6 });
                docs.set(path, resolve(data));
            },
            delete: async () => { docs.delete(path); },
            collection: (name) => collectionRef(`${path}/${name}`),
        };
    }

    function query(path, filters = [], order = null, max = Infinity, fields = null) {
        const run = () => {
            let list = [...docs.keys()]
                .filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'))
                .map((p) => snapshot(p, fields));
            for (const [field, op, value] of filters) {
                list = list.filter((s) => {
                    const v = s.get(field);
                    if (op === '==') return v === value;
                    if (op === 'in') return value.includes(v);
                    throw new Error(`op ${op}`);
                });
            }
            if (order) {
                const [field, dir] = order;
                list = list.filter((s) => s.get(field) !== undefined).sort((a, b) => {
                    const av = a.get(field)?.toMillis?.() ?? a.get(field);
                    const bv = b.get(field)?.toMillis?.() ?? b.get(field);
                    return dir === 'desc' ? (bv > av ? 1 : -1) : (av > bv ? 1 : -1);
                });
            }
            return list.slice(0, max);
        };
        return {
            where: (f, op, v) => query(path, [...filters, [f, op, v]], order, max, fields),
            orderBy: (f, dir = 'asc') => query(path, filters, [f, dir], max, fields),
            limit: (n) => query(path, filters, order, n, fields),
            select: (...names) => query(path, filters, order, max, names),
            get: async () => ({ docs: run(), size: run().length }),
            count: () => ({ get: async () => ({ data: () => ({ count: run().length }) }) }),
        };
    }

    function collectionRef(path) {
        return {
            ...query(path),
            doc: (id = newId()) => docRef(`${path}/${id}`),
            add: async (data) => {
                const ref = docRef(`${path}/${newId()}`);
                await ref.set(data);
                return ref;
            },
        };
    }

    const db = {
        docs,
        collection: (name) => collectionRef(name),
        runTransaction: async (fn) => fn({
            get: (ref) => ref.get(),
            set: (ref, data, opts) => ref.set(data, opts),
            update: (ref, data) => ref.update(data),
        }),
        batch: () => {
            const ops = [];
            return { set: (ref, data) => ops.push(() => ref.set(data)), update: (ref, data) => ops.push(() => ref.update(data)), commit: async () => { for (const op of ops) await op(); } };
        },
    };
    return db;
}

function createBucket() {
    const files = new Map();
    return {
        name: 'test-bucket',
        files,
        file: (path) => ({
            save: async (bytes, opts) => { files.set(path, { bytes: Buffer.from(bytes), opts }); },
            download: async () => {
                if (!files.has(path)) throw new Error(`no file ${path}`);
                return [files.get(path).bytes];
            },
            delete: async () => { files.delete(path); },
        }),
    };
}

module.exports = { createDb, createBucket, Timestamp, FieldValue };
