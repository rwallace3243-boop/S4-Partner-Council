/* Bridge for the member web app. The council page was written against the `window.claude`
   interface it has inside Claude. This file supplies the same interface on a normal website:
   sign-in and storage through Supabase, council answers through /api/council. */
(function () {
  'use strict';
  const ready = (async () => {
    const cfg = await fetch('/api/config').then(r => r.json()).catch(() => ({}));
    if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !window.supabase) return { sb: null, session: null, profile: null, cfg };
    const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    const { data } = await sb.auth.getSession();
    const session = data && data.session;
    let profile = null;
    if (session) { const r = await sb.from('profiles').select('email, role').eq('id', session.user.id).maybeSingle(); profile = r.data || { email: session.user.email, role: 'member' }; }
    sb.auth.onAuthStateChange((event) => { if (event === 'SIGNED_IN' && !session) location.reload(); if (event === 'SIGNED_OUT') location.reload(); });
    return { sb, session, profile, cfg };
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
      const res = await fetch('/api/council', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ prompt, web: !!(opts && opts.web), tier: opts && opts.modelTier === 'quick' ? 'quick' : 'default' }) });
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
  /* Coach Luma's voice. With a voice service connected (see api/speak.js) signed-in members hear a natural voice.
     Otherwise, or if that fails, the browser's own voice is used, picking the most natural one it has. */
  function makeTts(sb, session, cfg) {
    const hasBrowser = 'speechSynthesis' in window, natural = !!(cfg && cfg.voice && sb && session);
    if (!hasBrowser && !natural) return null;
    const subs = new Set(), emit = (state, reason) => subs.forEach(f => f({ state, reason }));
    let best = null, audio = null, turn = 0;
    const pick = () => { if (!hasBrowser) return; const vs = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang)); if (!vs.length) return;
      const score = v => (/natural|neural/i.test(v.name) ? 50 : 0) + (/online/i.test(v.name) ? 15 : 0) + (/aria|jenny|ava|emma|michelle/i.test(v.name) ? 12 : 0) + (/google us english/i.test(v.name) ? 30 : 0)
        + (/samantha|allison|ava|zoe|serena/i.test(v.name) ? 20 : 0) + (/premium|enhanced/i.test(v.name) ? 25 : 0) + (/en[-_]US/i.test(v.lang) ? 8 : 0) + (/female|woman/i.test(v.name) ? 3 : 0) - (/david|mark|zira|desktop|espeak|compact/i.test(v.name) ? 20 : 0);
      best = vs.slice().sort((a, b) => score(b) - score(a))[0]; };
    if (hasBrowser) { pick(); try { speechSynthesis.addEventListener('voiceschanged', pick); } catch (e) { /* older browsers */ } }
    const browserSpeak = (text, opts) => new Promise((resolve, reject) => { if (!hasBrowser) return reject(Object.assign(new Error('no voice'), { code: 'unavailable' }));
      try { speechSynthesis.cancel(); if (!best) pick(); const u = new SpeechSynthesisUtterance(String(text).slice(0, 2000)); if (best) { u.voice = best; u.lang = best.lang; } u.rate = (opts && opts.rate) || 0.98; u.pitch = 1;
        u.onstart = () => emit('speaking'); u.onend = () => { emit('idle', 'completed'); resolve(); }; u.onerror = () => { emit('idle', 'stopped'); reject(Object.assign(new Error('speech stopped'), { code: 'aborted' })); }; speechSynthesis.speak(u); } catch (e) { reject(e); } });
    const stopAll = () => { turn++; try { if (hasBrowser) speechSynthesis.cancel(); } catch (e) {} if (audio) { try { audio.pause(); } catch (e) {} if (audio._done) audio._done('stopped'); audio = null; } };
    let naturalOk = natural;
    const naturalSpeak = async (text, opts) => { const my = ++turn;
      const { data } = await sb.auth.getSession(); const token = data && data.session && data.session.access_token; if (!token) throw new Error('no session');
      const res = await fetch('/api/speak', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ text: String(text).slice(0, 1500) }) });
      if (!res.ok) { if (res.status === 503 || res.status === 401) naturalOk = false; throw new Error('voice ' + res.status); }
      const url = URL.createObjectURL(await res.blob());
      if (my !== turn) { URL.revokeObjectURL(url); throw Object.assign(new Error('speech stopped'), { code: 'aborted', stopped: true }); }
      return new Promise((resolve, reject) => { const a = new Audio(url); audio = a; if (opts && opts.rate) a.playbackRate = opts.rate;
        a._done = (why) => { a._done = null; URL.revokeObjectURL(url); if (audio === a) audio = null; emit('idle', why);
          if (why === 'completed') resolve(); else reject(Object.assign(new Error('speech stopped'), { code: 'aborted', stopped: true })); };
        a.onplay = () => emit('speaking'); a.onended = () => a._done && a._done('completed'); a.onerror = () => a._done && a._done('stopped');
        a.play().catch(() => a._done && a._done('stopped')); }); };
    return {
      async speak(text, opts) { stopAll();
        if (naturalOk) { try { return await naturalSpeak(text, opts); } catch (e) { if (e && e.stopped) throw e; } }
        return browserSpeak(text, opts); },
      stop() { stopAll(); }, onState(fn) { subs.add(fn); return () => subs.delete(fn); },
    };
  }
  const downloads = { async save({ filename, data }) { const blob = data instanceof Blob ? data : new Blob([data]); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); return { status: 'saved' }; } };

  const caps = {};
  window.claude = { use(name) { return caps[name] || (caps[name] = ready.then(({ sb, session, profile, cfg }) => {
    const partner = !!profile && (profile.role === 'partner' || profile.role === 'owner');
    if (name === 'downloads') return downloads;
    /* The person's name: what they typed at sign-up, else read from a first.last@ email address. */
    const nameOf = (ses) => { if (!ses || !ses.user) return ''; const m = ses.user.user_metadata || {}; const n = String(m.full_name || m.name || '').trim(); if (n) return n.slice(0, 80);
      const local = String(ses.user.email || '').split('@')[0]; if (!/^[a-z]+[._-][a-z]+$/i.test(local)) return '';
      return local.split(/[._-]/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' '); };
    if (name === 'tts') return makeTts(sb, session, cfg);
    if (!sb) return null;
    if (name === 'user') return { me: async () => ({ id: session ? 'u_' + session.user.id : '', name: nameOf(session), avatarUrl: '', color: '' }), id: async () => (session ? 'u_' + session.user.id : null),
      can: async () => !!session, isOwner: async () => !!profile && profile.role === 'owner', canEdit: async () => !!profile && profile.role === 'owner' };
    if (!session) return null; // storage and live answers need a sign-in
    if (name === 'db') return makeDb(sb);
    if (name === 'sample') return makeSample(sb);
    return null;
  }).catch(() => null)); } };
  window.__standalone = true;

  /* ----- sign-in: email + password, email verified by a 6-digit code, optional text code ----- */
  ready.then(({ sb, session, profile, cfg }) => {
    const partner = !!profile && (profile.role === 'partner' || profile.role === 'owner');
    window.__s4partner = partner;
    const sms = (cfg && cfg.smsVerify) || 'off';
    const css = document.createElement('style');
    css.textContent = '#s4auth{position:fixed;right:12px;bottom:12px;z-index:50;display:flex;gap:8px;align-items:center;background:#002F5F;color:#fff;border-radius:999px;padding:7px 8px 7px 14px;font:600 13px system-ui,sans-serif;box-shadow:0 6px 22px rgba(0,20,45,.35)}#s4auth button,#s4dlg button{font:600 13px system-ui,sans-serif;border:0;border-radius:999px;padding:8px 14px;background:#fff;color:#002F5F;cursor:pointer}'
      + '#s4dlg{border:0;border-radius:16px;padding:0;width:min(380px,calc(100vw - 32px));background:#fff;color:#0b2540;font:400 14px system-ui,sans-serif;box-shadow:0 20px 60px rgba(0,20,45,.45)}#s4dlg::backdrop{background:rgba(0,20,45,.55)}#s4dlg form{display:grid;gap:10px;padding:20px}#s4dlg h2{margin:0;font:700 18px system-ui,sans-serif;color:#002F5F}#s4dlg p{margin:0;line-height:1.45}#s4dlg label{display:grid;gap:4px;font-weight:600;font-size:12px}#s4dlg input{font:400 15px system-ui,sans-serif;border:1px solid #9db2c9;border-radius:9px;padding:9px 11px;min-width:0}#s4dlg .s4go{background:#0D96D6;color:#fff;padding:10px 14px}#s4dlg .s4link{background:none;color:#0a6fa3;padding:2px 0;text-align:left;text-decoration:underline;border-radius:0}#s4dlg .s4msg{color:#a3261d;min-height:1.2em;font-size:13px}#s4dlg .s4code{letter-spacing:.35em;font-size:20px;text-align:center}'
      + '#s4mewrap{position:relative;display:inline-flex}#s4mewrap.s4float{position:fixed;top:12px;right:12px;z-index:50}#s4me{width:36px;height:36px;border-radius:50%;border:2px solid #fff;background:#002F5F;color:#fff;font:700 15px system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,20,45,.3)}#s4me:hover,#s4me:focus-visible{background:#0064D2;outline:0}'
      + '#s4menu{position:absolute;top:44px;right:0;z-index:60;min-width:220px;max-width:min(300px,calc(100vw - 24px));display:grid;gap:6px;padding:12px;background:#fff;color:#0b2540;border-radius:12px;box-shadow:0 12px 36px rgba(0,20,45,.35);font:400 13px system-ui,sans-serif;text-align:left}#s4menu[hidden]{display:none}#s4menu b{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#0064D2}#s4menu span{overflow-wrap:anywhere}#s4menu button{font:600 13px system-ui,sans-serif;border:1px solid #c9d6e6;border-radius:8px;padding:8px 10px;background:#fff;color:#002F5F;cursor:pointer;margin-top:4px}#s4menu button:hover{background:#eef4fb}'
      + (partner ? '' : '#pfDoor{display:none !important}');
    document.head.appendChild(css);
    const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props || {}); n.append(...kids); return n; };
    const bar = el('div', { id: 's4auth' }); const mount = () => document.body.appendChild(bar); if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
    if (!sb) { bar.append(el('span', { textContent: 'Sign-in is not set up yet' })); return; }

    const dlg = el('dialog', { id: 's4dlg' }); const mountDlg = () => document.body.appendChild(dlg); if (document.body) mountDlg(); else document.addEventListener('DOMContentLoaded', mountDlg);
    const st = { email: '' };
    const field = (label, props) => { const input = el('input', props); return { input, node: el('label', null, label, input) }; };
    const codeField = () => field('6-digit code', { className: 's4code', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 6, required: true, pattern: '[0-9]{6}' });
    const say = (m) => m.message && /rate|seconds|too many/i.test(m.message) ? 'Too many tries. Please wait a minute and try again.' : null;
    /* Draw one step: title, intro, fields, a main button and small links. `run` returns an error text or nothing. */
    const step = (title, intro, fields, goText, run, links) => {
      const msg = el('p', { className: 's4msg', role: 'status' });
      const go = el('button', { type: 'submit', className: 's4go', textContent: goText });
      const form = el('form', { noValidate: false }, el('h2', { textContent: title }), el('p', { textContent: intro }), ...fields.map(f => f.node), msg, go,
        ...(links || []).map(([t, fn]) => el('button', { type: 'button', className: 's4link', textContent: t, onclick: async () => { const r = await fn(); if (typeof r === 'string') msg.textContent = r; } })),
        el('button', { type: 'button', className: 's4link', textContent: 'Close', onclick: () => dlg.close() }));
      form.onsubmit = async (e) => { e.preventDefault(); go.disabled = true; msg.textContent = ''; let r; try { r = await run(); } catch (err) { r = 'Something went wrong. Please try again.'; } go.disabled = false; if (typeof r === 'string') msg.textContent = r; };
      dlg.replaceChildren(form); if (!dlg.open) dlg.showModal(); const first = form.querySelector('input'); if (first) first.focus();
    };
    const emailField = () => field('Email', { type: 'email', required: true, autocomplete: 'email', value: st.email, maxLength: 120 });
    const passField = (label, ac) => field(label, { type: 'password', required: true, minLength: 6, maxLength: 72, autocomplete: ac });

    const signIn = () => { const e = emailField(), p = passField('Password', 'current-password');
      step('Member sign-in', 'Sign in with your email and password.', [e, p], 'Sign in', async () => {
        st.email = e.input.value.trim().toLowerCase();
        const { error } = await sb.auth.signInWithPassword({ email: st.email, password: p.input.value });
        if (!error) { try { localStorage.removeItem('s4newpass'); } catch (err) { /* private window */ } return; }   // the page reloads itself once signed in
        if (/not confirmed/i.test(error.message || '')) { await sb.auth.resend({ type: 'signup', email: st.email, options: { emailRedirectTo: location.origin + '/' } }); return verify('signup'); }
        return say(error) || 'That email and password do not match. Try again, or use "Forgot password".';
      }, [['New here? Create your member login', () => { st.email = e.input.value.trim(); signUp(); }], ['Forgot password', () => { st.email = e.input.value.trim(); forgot(); }]]); };

    const signUp = () => { const n = field('Your name', { type: 'text', required: true, autocomplete: 'name', maxLength: 80, placeholder: 'First and last name' }), e = emailField(), p = passField('Choose a password (6 characters or more)', 'new-password');
      step('Create your member login', 'We will send you an email to confirm the address is yours.', [n, e, p], 'Sign up', async () => {
        st.email = e.input.value.trim().toLowerCase();
        if (p.input.value.length < 6) return 'Please choose a password with 6 characters or more.';
        const { data, error } = await sb.auth.signUp({ email: st.email, password: p.input.value, options: { emailRedirectTo: location.origin + '/', data: { full_name: n.input.value.replace(/\s+/g, ' ').trim().slice(0, 80) } } });
        if (error) return say(error) || (/password/i.test(error.message || '') ? 'Please choose a longer password.' : 'Could not create the login. Please check the email address.');
        if (data && data.session) return;                     // confirmation is off in Supabase: already signed in
        verify('signup');
      }, [['I already have a login', signIn]]); };

    /* kind: 'signup' confirms a new address; 'recovery' signs in someone who forgot their password. */
    const verify = (kind) => { const c = codeField();
      step('Check your email', 'We sent an email to ' + st.email + '. Click the link in it and you are signed in. If the email shows a 6-digit code instead, enter it here. It can take a minute, and may land in spam.', [c], 'Confirm code', async () => {
        const { error } = await sb.auth.verifyOtp({ email: st.email, token: c.input.value.trim(), type: 'email' });
        if (error) return say(error) || 'That code is not right or has expired. Check it, or send a new email.';
        
      }, [['Send the email again', async () => { const { error } = kind === 'signup' ? await sb.auth.resend({ type: 'signup', email: st.email }) : await sb.auth.signInWithOtp({ email: st.email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + '/' } }); return error ? (say(error) || 'Could not send another email yet. Please wait a few minutes.') : 'A new email is on its way.'; }]]); };

    const forgot = () => { const e = emailField();
      step('Forgot password', 'We will email you a sign-in link. After you use it you can choose a new password.', [e], 'Email me', async () => {
        st.email = e.input.value.trim().toLowerCase();
        const { error } = await sb.auth.signInWithOtp({ email: st.email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + '/' } });
        if (error && say(error)) return say(error);
        try { localStorage.setItem('s4newpass', '1'); } catch (err) { /* private window */ }
        verify('recovery');                                   // same screen whether or not the address has a login
      }, [['Back to sign-in', signIn]]); };

    const newPass = () => { const p = passField('New password (6 characters or more)', 'new-password');
      step('Choose a new password', 'You are signed in. Set a new password for next time.', [p], 'Save password', async () => {
        const { error } = await sb.auth.updateUser({ password: p.input.value });
        if (error) return say(error) || 'Could not save that password. Try a different one.';
        try { localStorage.removeItem('s4newpass'); } catch (err) { /* private window */ } dlg.close();
      }); };

    /* Text-message check of a cell phone. Needs a texting service connected in Supabase. */
    const phoneStep = () => { const ph = field('Cell phone, with country code', { type: 'tel', required: true, autocomplete: 'tel', placeholder: '+1 555 123 4567', maxLength: 24 });
      step('Verify your cell phone', 'We will text you a 6-digit code.', [ph], 'Text me the code', async () => {
        let n = ph.input.value.replace(/[^\d+]/g, ''); if (/^\d{10}$/.test(n)) n = '+1' + n; if (!/^\+\d{8,15}$/.test(n)) return 'Please enter the number with its country code, for example +1 555 123 4567.';
        const { error } = await sb.auth.updateUser({ phone: n });
        if (error) return say(error) || 'Could not text that number. Please check it.';
        const c = codeField();
        step('Enter the text code', 'We texted a 6-digit code to ' + n + '.', [c], 'Confirm', async () => {
          const r = await sb.auth.verifyOtp({ phone: n, token: c.input.value.trim(), type: 'phone_change' });
          if (r.error) return say(r.error) || 'That code is not right or has expired.';
          location.reload();
        }, [['Use a different number', phoneStep]]);
      }); };

    window.__s4signIn = signIn; window.__s4signUp = signUp;   // the landing page's buttons
    if (session) {
      window.__s4email = session.user.email || '';
      const phoneOk = !!session.user.phone_confirmed_at;
      /* Signed in: no bar. A profile circle sits with the buttons at the top right and opens a small menu. */
      bar.remove(); document.addEventListener('DOMContentLoaded', () => bar.remove());
      const noLanding = () => { if (window.s4HideLanding && location.hash !== '#welcome') window.s4HideLanding(); }; noLanding(); document.addEventListener('DOMContentLoaded', noLanding);
      const who = el('button', { type: 'button', id: 's4me', title: 'Your account', textContent: (session.user.email || '?').trim().charAt(0).toUpperCase() });
      who.setAttribute('aria-haspopup', 'true'); who.setAttribute('aria-expanded', 'false'); who.setAttribute('aria-label', 'Your account');
      const menu = el('div', { id: 's4menu', hidden: true },
        el('b', { textContent: partner ? 'Partner' : 'Member' }), el('span', { textContent: session.user.email + (phoneOk ? ' · cell verified' : '') }));
      if (sms !== 'off' && !phoneOk) menu.append(el('button', { type: 'button', textContent: 'Verify cell', onclick: () => { menu.hidden = true; phoneStep(); } }));
      menu.append(el('button', { type: 'button', textContent: 'My profile', onclick: () => { menu.hidden = true; if (window.s4OpenProfile) window.s4OpenProfile(); } }));
      /* Partner emails (a feedback request, a new gift) are sent by the server. Returns how many went out, or -1 if email is not connected. */
      if (partner) window.__s4notify = async (kind, to) => { const { data } = await sb.auth.getSession(); const token = data && data.session && data.session.access_token; if (!token) return -1;
        const r = await fetch('/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ kind, to: to || '' }) }).catch(() => null);
        if (!r || !r.ok) return -1; const b = await r.json().catch(() => ({})); return b.sent || 0; };
      /* A member's own files (their resume) live in a private storage folder named after their account. */
      window.__s4upload = async (file) => { const ext = (String(file.name).match(/\.[A-Za-z0-9]{1,6}$/) || [''])[0].toLowerCase(); const path = session.user.id + '/resume-' + Date.now() + ext;
        const { error } = await sb.storage.from('resumes').upload(path, file, { upsert: true, contentType: file.type || 'application/octet-stream' }); if (error) throw error; return path; };
      window.__s4removeFile = async (path) => { if (String(path).indexOf(session.user.id + '/') !== 0) return; await sb.storage.from('resumes').remove([path]); };
      menu.append(el('button', { type: 'button', textContent: 'Sign out', onclick: () => sb.auth.signOut() }));
      const wrap = el('div', { id: 's4mewrap' }, who, menu);
      const toggle = (on) => { menu.hidden = !on; who.setAttribute('aria-expanded', String(on)); };
      who.onclick = (e) => { e.stopPropagation(); toggle(menu.hidden); };
      document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) toggle(false); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
      const place = () => { const top = document.querySelector('.topr'); if (top) top.appendChild(wrap); else { wrap.classList.add('s4float'); document.body.appendChild(wrap); } };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', place); else place();
      let pending = false; try { pending = localStorage.getItem('s4newpass') === '1'; } catch (err) { /* private window */ }
      const open = () => pending ? newPass() : (sms === 'required' && !phoneOk ? phoneStep() : null);
      if (document.body) open(); else document.addEventListener('DOMContentLoaded', open);
      return;
    }
    bar.append(el('span', { textContent: 'Members' }), el('button', { type: 'button', textContent: 'Sign in', onclick: signIn }), el('button', { type: 'button', textContent: 'Sign up', onclick: signUp }));
  });
})();
