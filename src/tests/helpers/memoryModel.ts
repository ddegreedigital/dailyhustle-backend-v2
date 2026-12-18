/**
 * A small in-memory stand-in for a Mongoose model, for unit tests that need
 * real MongoDB query and update behaviour ($elemMatch, $expr, positional "$"
 * updates, $push/$pull, upserts) without a database server. Uses mingo.
 * Ids are stored as strings, so compare with String(id).
 */
// Load every query, update and expression operator (mingo only loads the basics by default).
require("mingo/init/system");
const { Query } = require("mingo");
const { updateObject } = require("mingo/updater");
const mongoose = require("mongoose");

const norm = (v) => {
  if (v && v._bsontype === "ObjectId") return String(v);
  if (v instanceof RegExp || v instanceof Date) return v;
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
  return v;
};
const clone = (d) => (d ? JSON.parse(JSON.stringify(d), (k, v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v) : v)) : d);
const ownKeys = (f) => Object.keys(f || {});

function positional(doc, filter, path) {
  // "answers.$.paid" -> index of the first array element the filter matched.
  const arr = path.split(".$.")[0];
  const cond = filter[arr] && filter[arr].$elemMatch;
  const list = doc[arr] || [];
  let i = -1;
  if (cond) i = list.findIndex((x) => new Query(cond).test(x));
  else {
    const k = ownKeys(filter).find((x) => x.startsWith(arr + "."));
    if (k) i = list.findIndex((x) => new Query({ [k.slice(arr.length + 1)]: filter[k] }).test(x));
  }
  if (i < 0) throw new Error(`positional: no match for ${path}`);
  return path.replace(".$.", `.${i}.`);
}

function applyUpdate(doc, update, filter) {
  const u = norm(update);
  const hasOps = ownKeys(u).some((k) => k.startsWith("$"));
  if (!hasOps) return Object.assign(doc, u);
  for (const op of ownKeys(u)) {
    if (op === "$setOnInsert") continue;
    const fields = {};
    for (const [p, v] of Object.entries(u[op])) fields[p.includes(".$.") ? positional(doc, norm(filter), p) : p] = v;
    for (const [p, v] of Object.entries(fields)) updateObject(doc, { [op]: { [p]: v } });
  }
  return doc;
}

function memoryModel({ hidden = [], defaults = {} } = {}) {
  const rows = [];
  const strip = (d, sel?: string) => {
    if (!d) return d;
    const c = clone(d);
    if (!(sel && hidden.some((h) => sel.includes(`+${h}`)))) hidden.forEach((h) => delete c[h]);
    c.toObject = function toObject() { const o = { ...this }; delete o.toObject; return o; };
    return c;
  };
  const match = (f) => rows.filter((r) => new Query(norm(f || {})).test(r));
  const chain = (getter) => {
    const st = { sel: "", skip: 0, limit: 0, sort: null };
    const run = () => {
      let out = getter();
      if (st.sort) { const [[k, dir]] = Object.entries(st.sort as Record<string, number>); out = [...out].sort((a, b) => (a[k] > b[k] ? dir : -dir)); }
      return out.slice(st.skip, st.limit ? st.skip + st.limit : undefined).map((d) => strip(d, st.sel));
    };
    interface ChainApi {
      select: (s: string) => ChainApi;
      skip: (n: number) => ChainApi;
      limit: (n: number) => ChainApi;
      sort: (s: Record<string, number>) => ChainApi;
      lean: () => ChainApi;
      session: () => ChainApi;
      then: Promise<unknown>["then"];
    }
    const api: ChainApi = {
      select(s) { st.sel = s; return api; }, skip(n) { st.skip = n; return api; }, limit(n) { st.limit = n; return api; },
      sort(s) { st.sort = s; return api; }, lean() { return api; }, session() { return api; },
      then(ok, bad) { return Promise.resolve(run()).then(ok, bad); },
    };
    return api;
  };
  const one = (getter) => {
    const c = chain(getter);
    const api: Record<string, unknown> = { ...c, then(ok, bad) { return Promise.resolve(chain(getter).then((r: unknown[]) => r[0] || null)).then(ok, bad); } };
    ["select", "skip", "sort", "lean", "session"].forEach((m) => { api[m] = (a) => { c[m](a); return api; }; });
    api.then = (ok, bad) => c.then((r) => r[0] || null).then(ok, bad);
    return api;
  };
  const m = {
    rows,
    insert(d) { const r = { _id: String(new mongoose.Types.ObjectId()), ...clone(defaults), ...norm(d) }; rows.push(r); return r; },
    create: async (d) => (Array.isArray(d) ? d.map((x) => strip(m.insert(x))) : strip(m.insert(d))),
    insertMany: async (ds) => ds.map((x) => strip(m.insert(x))),
    find: (f) => chain(() => match(f)),
    findOne: (f) => one(() => match(f)),
    findById: (id) => one(() => match({ _id: String(id) })),
    countDocuments: async (f) => match(f).length,
    findOneAndUpdate: async (f, u: Record<string, unknown>, o: { sort?: Record<string, number>; upsert?: boolean; new?: boolean } = {}) => {
      let list = match(f);
      if (o.sort) { const [[k, dir]] = Object.entries(o.sort); list = [...list].sort((a, b) => (a[k] > b[k] ? dir : -dir)); }
      let d = list[0];
      if (!d && o.upsert) {
        const base = Object.fromEntries(Object.entries(norm(f)).filter(([k, v]) => !k.startsWith("$") && (typeof v !== "object" || v === null)));
        d = m.insert({ ...base, ...((u && (u.$setOnInsert as Record<string, unknown>)) || {}) });
      }
      if (!d) return null;
      const before = clone(d);
      applyUpdate(d, u, f);
      return strip(o.new ? d : before);
    },
    findByIdAndUpdate: async (id, u, o) => m.findOneAndUpdate({ _id: String(id) }, u, o),
    updateOne: async (f, u) => { const d = match(f)[0]; if (!d) return { modifiedCount: 0 }; applyUpdate(d, u, f); return { modifiedCount: 1 }; },
    updateMany: async (f, u) => { const ds = match(f); ds.forEach((d) => applyUpdate(d, u, f)); return { modifiedCount: ds.length }; },
    deleteOne: async (f) => { const d = match(f)[0]; if (d) rows.splice(rows.indexOf(d), 1); return { deletedCount: d ? 1 : 0 }; },
    aggregate: async () => [],
  };
  return m;
}

module.exports = { memoryModel };
