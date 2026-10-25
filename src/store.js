'use strict';
// Storage adapter. Uses MongoDB when MONGODB_URI is set (and the `mongodb`
// package is installed), otherwise a JSON-file store that is fine for local
// development and low-volume use. Both expose the same small API.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const newId = () => crypto.randomUUID();

class DuplicateError extends Error {
  constructor(field) { super(`Duplicate value for ${field}`); this.code = 'DUPLICATE'; this.field = field; }
}

function matches(doc, filter) {
  return Object.entries(filter || {}).every(([k, v]) => doc[k] === v);
}
function sorter(sort) {
  const [[field, dir]] = Object.entries(sort || { createdAt: -1 });
  return (a, b) => (a[field] > b[field] ? 1 : a[field] < b[field] ? -1 : 0) * dir;
}

/* ---------------- File backend ---------------- */
class FileCollection {
  constructor(dir, name, uniques) {
    this.file = path.join(dir, `${name}.json`);
    this.uniques = uniques;
    this.docs = [];
    try { this.docs = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* new collection */ }
  }
  _persist() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.docs));
    fs.renameSync(tmp, this.file);
  }
  async insert(doc) {
    for (const f of this.uniques) {
      if (doc[f] !== undefined && this.docs.some((d) => d[f] === doc[f])) throw new DuplicateError(f);
    }
    const saved = { _id: newId(), createdAt: new Date().toISOString(), ...doc };
    this.docs.push(saved);
    this._persist();
    return { ...saved };
  }
  async findOne(filter) { const d = this.docs.find((x) => matches(x, filter)); return d ? { ...d } : null; }
  async find(filter, { sort, limit } = {}) {
    let out = this.docs.filter((x) => matches(x, filter)).sort(sorter(sort));
    if (limit) out = out.slice(0, limit);
    return out.map((d) => ({ ...d }));
  }
  async count(filter) { return this.docs.filter((x) => matches(x, filter)).length; }
  async updateOne(id, patch) {
    const d = this.docs.find((x) => x._id === id);
    if (!d) return false;
    Object.assign(d, patch);
    this._persist();
    return true;
  }
  async deleteOne(id) {
    const n = this.docs.length;
    this.docs = this.docs.filter((x) => x._id !== id);
    if (this.docs.length !== n) this._persist();
    return this.docs.length !== n;
  }
  async purgeBefore(field, value) {
    const n = this.docs.length;
    this.docs = this.docs.filter((x) => !(x[field] < value));
    if (this.docs.length !== n) this._persist();
  }
}

function fileStore(dir) {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const cols = new Map();
  return {
    kind: 'file',
    col(name, uniques = []) {
      if (!cols.has(name)) cols.set(name, new FileCollection(dir, name, uniques));
      return cols.get(name);
    },
    async putFile(buf, meta) {
      const id = newId();
      fs.writeFileSync(path.join(dir, 'files', id), buf);
      fs.writeFileSync(path.join(dir, 'files', `${id}.meta.json`), JSON.stringify(meta));
      return id;
    },
    async getFile(id) {
      if (!/^[0-9a-f-]{36}$/.test(id)) return null;
      try {
        return {
          data: fs.readFileSync(path.join(dir, 'files', id)),
          meta: JSON.parse(fs.readFileSync(path.join(dir, 'files', `${id}.meta.json`), 'utf8')),
        };
      } catch { return null; }
    },
    async close() {},
  };
}

/* ---------------- MongoDB backend ---------------- */
async function mongoStore(uri, dbName) {
  const { MongoClient, ServerApiVersion } = require('mongodb');
  const client = new MongoClient(uri, { serverApi: { version: ServerApiVersion.v1, strict: false, deprecationErrors: true } });
  await client.connect();
  const db = client.db(dbName);
  const cols = new Map();

  const wrap = (name, uniques) => {
    const c = db.collection(name);
    for (const f of uniques) c.createIndex({ [f]: 1 }, { unique: true, sparse: true }).catch(() => {});
    return {
      async insert(doc) {
        const saved = { _id: newId(), createdAt: new Date().toISOString(), ...doc };
        try { await c.insertOne(saved); } catch (e) {
          if (e.code === 11000) throw new DuplicateError(Object.keys(e.keyPattern || {})[0] || 'field');
          throw e;
        }
        return saved;
      },
      findOne: (f) => c.findOne(f),
      async find(f, { sort, limit } = {}) {
        let cur = c.find(f || {}).sort(sort || { createdAt: -1 });
        if (limit) cur = cur.limit(limit);
        return cur.toArray();
      },
      count: (f) => c.countDocuments(f || {}),
      async updateOne(id, patch) { return (await c.updateOne({ _id: id }, { $set: patch })).matchedCount > 0; },
      async deleteOne(id) { return (await c.deleteOne({ _id: id })).deletedCount > 0; },
      async purgeBefore(field, value) { await c.deleteMany({ [field]: { $lt: value } }); },
    };
  };

  const files = db.collection('files');
  return {
    kind: 'mongo',
    col(name, uniques = []) {
      if (!cols.has(name)) cols.set(name, wrap(name, uniques));
      return cols.get(name);
    },
    async putFile(buf, meta) {
      const id = newId();
      await files.insertOne({ _id: id, data: buf, meta });
      return id;
    },
    async getFile(id) {
      const d = await files.findOne({ _id: id });
      return d ? { data: Buffer.from(d.data.buffer || d.data), meta: d.meta } : null;
    },
    close: () => client.close(),
  };
}

async function createStore(cfg) {
  if (cfg.mongoUri) {
    try {
      const s = await mongoStore(cfg.mongoUri, cfg.mongoDb);
      console.log('Storage: MongoDB connected');
      return s;
    } catch (e) {
      console.error(`Storage: MongoDB unavailable (${e.message}).`);
      if (cfg.isProd) throw e; // never silently fall back to ephemeral disk in production
    }
  }
  console.log(`Storage: JSON files in ${cfg.storeDir}${cfg.isProd ? ' (ephemeral on most hosts - set MONGODB_URI)' : ''}`);
  fs.mkdirSync(cfg.storeDir, { recursive: true });
  return fileStore(cfg.storeDir);
}

module.exports = { createStore, DuplicateError };
