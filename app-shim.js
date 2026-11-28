/* Bridge for the member web app. The council page was written against the `window.claude`
   interface it has inside Claude. This file supplies the same interface on a normal website:
   sign-in and storage through Supabase, council answers through /api/council. */
(function () {
  'use strict';
  const ready = (async () => {
    const cfg = await fetch('/api/config').then(r => r.json()).catch(() => ({}));
    if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !window.supabase) return { sb: null, session: null, profile: null };
    const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    const { data } = await sb.auth.getSession();
    const session = data && data.session;
    let profile = null;
    if (session) { const r = await sb.from('profiles').select('email, role').eq('id', session.user.id).maybeSingle(); profile = r.data || { email: session.user.email, role: 'member' }; }
    sb.auth.onAuthStateChange((event) => { if (event === 'SIGNED_IN' && !session) location.reload(); if (event === 'SIGNED_OUT') location.reload(); });
    return { sb, session, profile };
  })();

  /* ----- storage: a small document store over the `docs` table ----- */
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/-/g, '').slice(0, 20);
  const fail = (error) => Object.assign(new Error(error.message || 'storage error'), { code: error.code === '42501' ? 'permission_denied' : 'unavailable' });
  const snapDoc = (id, data) => ({ id, exists: data !== undefined && data !== null, data: () => (data === null ? undefined : data), metadata: {} });
  function makeDb(sb) {
    const listeners = {}; // collection name -> Set of refetch functions
    const poke = (col) => (listeners[col] || []).forEach(fn => fn());
    sb.channel('docs-changes').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, (payload) => {
      const row = payload.new && payload.new.col ? payload.new : payload.old; if (row && row.col) poke(row.col);
    }).subscribe();
    function docRef(col, id) {
      return {
        id,
        async get() { const { data, error } = await sb.from('docs').select('data').eq('col', col).eq('id', id).maybeSingle(); if (error) throw fail(error); return snapDoc(id, data ? data.data : null); },
        async set(value) { const { error } = await sb.from('docs').upsert({ col, id, data: value, updated_at: new Date().toISOString() }); if (error) throw fail(error); poke(col); },
        async update(patch) {
          const cur = await sb.from('docs').select('data').eq('col', col).eq('id', id).maybeSingle(); if (cur.error) throw fail(cur.error);
          if (!cur.data) throw Object.assign(new Error('not found'), { code: 'not_found' });
          const { data, error } = await sb.from('docs').update({ data: Object.assign({}, cur.data.data, patch), updated_at: new Date().toISOString() }).eq('col', col).eq('id', id).select('id');
          if (error) throw fail(error); if (!data || !data.length) throw Object.assign(new Error('not allowed'), { code: 'permission_denied' }); poke(col);
        },
        async delete() { const { error } = await sb.from('docs').delete().eq('col', col).eq('id', id); if (error) throw fail(error); poke(col); },
      };
    }
    function colRef(col) {
      let lim = 1000, order = null;
      const load = async () => {
        const { data, error } = await sb.from('docs').select('id, data').eq('col', col).order('updated_at', { ascending: false }).limit(lim); if (error) throw fail(error);
        let rows = data || [];
        if (order) rows = rows.slice().sort((a, b) => { const x = a.data[order[0]], y = b.data[order[0]]; return (x > y ? 1 : x < y ? -1 : 0) * (order[1] === 'desc' ? -1 : 1); });
        return { docs: rows.map(r => snapDoc(r.id, r.data)), size: rows.length, empty: !rows.length };
      };
      const q = {
        doc: (id) => docRef(col, id || newId()),
        async add(value) { const id = newId(); const { error } = await sb.from('docs').insert({ col, id, data: value }); if (error) throw fail(error); poke(col); return docRef(col, id); },
        limit(n) { lim = n; return q; }, orderBy(field, dir) { order = [field, dir || 'asc']; return q; }, where() { return q; },
        get: load,
        onSnapshot(onNext, onError) {
          let alive = true, timer = null, running = false;
          const run = async () => { if (!alive || running) return; running = true; try { const s = await load(); if (alive) onNext(s); } catch (e) { if (alive && onError) onError(e); } running = false; };
          const debounced = () => { clearTimeout(timer); timer = setTimeout(run, 150); };
          (listeners[col] = listeners[col] || new Set()).add(debounced); run();
          const poll = setInterval(run, 30000); // safety net if a live update is missed
          return () => { alive = false; clearInterval(poll); listeners[col].delete(debounced); };
        },
      };
      return q;
    }
    return {
      collection: (name) => colRef(name),
      doc: (path) => { const i = path.indexOf('/'); return docRef(path.slice(0, i), path.slice(i + 1)); },
    };
  }

  /* ----- council answers ----- */
  function makeSample(sb) {
    const call = async (input, opts) => {
      const prompt = typeof input === 'string' ? input : (input || []).map(m => m.content).join('\n\n');
      const { data } = await sb.auth.getSession(); const token = data && data.session && data.session.access_token;
      if (!token) throw Object.assign(new Error('sign in first'), { code: 'not_granted' });
      const res = await fetch('/api/council', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ prompt, web: !!(opts && opts.web) }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(body.message || 'council unavailable'), { code: body.code === 'rate_limited' ? 'rate_limited' : body.code === 'not_signed_in' ? 'not_granted' : 'unavailable' });
      if (body.code === 'refused') throw Object.assign(new Error('declined'), { code: 'unavailable' });
      return { text: body.text || '', truncated: !!body.truncated };
    };
    const sample = (input, opts) => call(input, opts);
    sample.json = async (input, opts) => {
      const { text } = await call(input, opts);
      const t = text.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
      try { return JSON.parse(t); } catch (e) { const a = t.indexOf('{'), b = t.lastIndexOf('}'); if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1)); throw Object.assign(new Error('bad answer'), { code: 'unavailable' }); }
    };
    sample.limits = async () => ({ images: false });
    return sample;
  }

  /* ----- voice: the browser's own speech, where it has one ----- */
  function makeTts() {
    if (!('speechSynthesis' in window)) return null;
    const subs = new Set(), emit = (state, reason) => subs.forEach(f => f({ state, reason }));
    return {
      speak(text, opts) { return new Promise((resolve, reject) => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(String(text).slice(0, 2000)); if (opts && opts.rate) u.rate = opts.rate;
        u.onstart = () => emit('speaking'); u.onend = () => { emit('idle', 'completed'); resolve(); }; u.onerror = () => { emit('idle', 'stopped'); reject(Object.assign(new Error('speech stopped'), { code: 'aborted' })); }; speechSynthesis.speak(u); } catch (e) { reject(e); } }); },
      stop() { try { speechSynthesis.cancel(); } catch (e) {} }, onState(fn) { subs.add(fn); return () => subs.delete(fn); },
    };
  }
  const downloads = { async save({ filename, data }) { const blob = data instanceof Blob ? data : new Blob([data]); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); return { status: 'saved' }; } };

  const caps = {};
  window.claude = { use(name) { return caps[name] || (caps[name] = ready.then(({ sb, session, profile }) => {
    const partner = !!profile && (profile.role === 'partner' || profile.role === 'owner');
    if (name === 'downloads') return downloads;
    if (name === 'tts') return makeTts();
    if (!sb) return null;
    if (name === 'user') return { me: async () => ({ id: session ? 'u_' + session.user.id : '', name: '', avatarUrl: '', color: '' }), id: async () => (session ? 'u_' + session.user.id : null),
      can: async () => !!session, isOwner: async () => !!profile && profile.role === 'owner', canEdit: async () => !!profile && profile.role === 'owner' };
    if (!session) return null; // storage and live answers need a sign-in
    if (name === 'db') return makeDb(sb);
    if (name === 'sample') return makeSample(sb);
    return null;
  }).catch(() => null)); } };
  window.__standalone = true;

  /* ----- sign-in bar ----- */
  ready.then(({ sb, session, profile }) => {
    const partner = !!profile && (profile.role === 'partner' || profile.role === 'owner');
    const css = document.createElement('style');
    css.textContent = '#s4auth{position:fixed;right:12px;bottom:12px;z-index:50;display:flex;gap:8px;align-items:center;background:#002F5F;color:#fff;border-radius:999px;padding:7px 8px 7px 14px;font:600 13px system-ui,sans-serif;box-shadow:0 6px 22px rgba(0,20,45,.35)}#s4auth button{font:inherit;border:0;border-radius:999px;padding:7px 13px;background:#fff;color:#002F5F;cursor:pointer}#s4auth input{font:inherit;font-weight:400;border:0;border-radius:999px;padding:7px 12px;width:210px;max-width:46vw}' + (partner ? '' : '#pfDoor{display:none !important}');
    document.head.appendChild(css);
    const bar = document.createElement('form'); bar.id = 's4auth'; const mount = () => document.body.appendChild(bar); if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
    const label = (t) => { const s = document.createElement('span'); s.textContent = t; return s; };
    if (!sb) { bar.appendChild(label('Sign-in is not set up yet')); return; }
    if (session) {
      bar.appendChild(label((partner ? 'Partner · ' : 'Member · ') + session.user.email));
      const out = document.createElement('button'); out.type = 'button'; out.textContent = 'Sign out'; out.onclick = () => sb.auth.signOut(); bar.appendChild(out); return;
    }
    const email = document.createElement('input'); email.type = 'email'; email.required = true; email.placeholder = 'Your email'; email.setAttribute('aria-label', 'Your email'); email.autocomplete = 'email';
    const go = document.createElement('button'); go.type = 'submit'; go.textContent = 'Sign in or sign up';
    bar.append(label('Members'), email, go);
    bar.onsubmit = async (e) => { e.preventDefault(); go.disabled = true; go.textContent = 'Sending…';
      const { error } = await sb.auth.signInWithOtp({ email: email.value.trim(), options: { emailRedirectTo: location.origin + location.pathname } });
      bar.replaceChildren(label(error ? 'Could not send the link. Please try again later.' : 'Check your email for your sign-in link.')); };
  });
})();
