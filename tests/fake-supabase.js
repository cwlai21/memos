// In-browser stand-in for supabase-js, injected by smoke.test.js in place of the CDN
// script. Data comes from window.__FAKE (set before page scripts run); every write
// is recorded in window.__WRITES so tests can assert on it.
(() => {
  const F = window.__FAKE || {};
  const tables = { memos: F.memos || [], recaps: F.recaps || [] };
  const writes = (window.__WRITES = []);
  let user = F.loggedIn === false ? null : { id: 'u1', email: 'me@example.com', user_metadata: { categories: F.categories || [] } };

  function query(table) {
    const filters = [];
    let order = null, lim = Infinity, from = 0, to = Infinity, single = false, pending = null, ids;
    const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const run = () => {
      if (pending) {
        writes.push({ table, ...pending, ...(ids ? { ids } : {}) });
        // Apply the write so later reads see it.
        const hit = r => filters.every(f => f(r));
        if (pending.op === 'update') tables[table].filter(hit).forEach(r => Object.assign(r, pending.patch));
        if (pending.op === 'delete') tables[table] = tables[table].filter(r => !hit(r));
        if (pending.op === 'insert') tables[table].push({ id: 1000 + writes.length, attachments: [], archived: false, pinned: false, ...pending.row });
        return { data: pending.op === 'insert' ? { id: 'new-id' } : null, error: null };
      }
      let rows = tables[table].filter(r => filters.every(f => f(r)));
      if (order) rows = rows.slice().sort((a, b) => order.asc ? cmp(a[order.col], b[order.col]) : cmp(b[order.col], a[order.col]));
      rows = rows.slice(from, Math.min(to + 1, from + lim));
      return { data: single ? rows[0] || null : rows, error: null };
    };
    const q = {
      select() { return q; },
      eq(c, v) { filters.push(r => r[c] === v); if (c === 'id') ids = [v]; return q; },
      in(c, v) { filters.push(r => v.includes(r[c])); if (c === 'id') ids = [...v]; return q; },
      is(c, v) { filters.push(r => (r[c] ?? null) === v); return q; },
      gte(c, v) { filters.push(r => r[c] != null && r[c] >= v); return q; },
      lte(c, v) { filters.push(r => r[c] != null && r[c] <= v); return q; },
      lt(c, v) { filters.push(r => r[c] != null && r[c] < v); return q; },
      contains(c, v) { filters.push(r => v.every(x => (r[c] || []).includes(x))); return q; },
      overlaps(c, v) { filters.push(r => v.some(x => (r[c] || []).includes(x))); return q; },
      ilike(c, v) { const s = v.replace(/^%|%$/g, '').toLowerCase(); filters.push(r => String(r[c]).toLowerCase().includes(s)); return q; },
      or() { filters.push(() => false); return q; },
      order(col, o = {}) { if (!order) order = { col, asc: o.ascending !== false }; return q; },
      limit(n) { lim = n; return q; },
      range(a, b) { from = a; to = b; return q; },
      single() { single = true; return q; },
      insert(row) { pending = { op: 'insert', row }; return q; },
      update(patch) { pending = { op: 'update', patch }; return q; },
      delete() { pending = { op: 'delete' }; return q; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return q;
  }

  const listeners = [];
  window.supabase = {
    createClient: () => ({
      from: query,
      rpc: async (fn, args) => {
        writes.push({ rpc: fn, args });
        return { data: F.sharedRecap ? [F.sharedRecap] : [], error: null };
      },
      storage: { from: () => ({
        // Paths containing "big" get a 2400×1600 picture (for zoom tests); others a 1×1 gif.
        createSignedUrls: async paths => ({ data: paths.map(p => ({ path: p, signedUrl: /big/.test(p)
          ? 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1600"><rect width="2400" height="1600" fill="#3b82f6"/><text x="40" y="200" font-size="160" fill="#fff">${p}</text></svg>`)
          : `data:image/gif;base64,R0lGODlhAQABAAAAACw=#${encodeURIComponent(p)}` })), error: null }),
        upload: async () => ({ error: null }),
        remove: async () => ({ error: null }),
      }) },
      auth: {
        getSession: async () => ({ data: { session: user ? { user } : null } }),
        // Server copy of the user; F.serverCategories simulates edits made on another device.
        getUser: async () => ({ data: { user: user && F.serverCategories ? { ...user, user_metadata: { ...user.user_metadata, categories: F.serverCategories } } : user }, error: null }),
        onAuthStateChange: cb => listeners.push(cb),
        signInWithPassword: async () => { user = { id: 'u1', user_metadata: { categories: [] } }; listeners.forEach(cb => cb('SIGNED_IN', { user })); return { error: null }; },
        signOut: async () => { user = null; listeners.forEach(cb => cb('SIGNED_OUT', null)); },
        updateUser: async ({ data }) => {
          writes.push({ op: 'updateUser', data });
          user = { ...user, user_metadata: { ...user.user_metadata, ...data } };
          return { data: { user }, error: null };
        },
      },
    }),
  };
})();
