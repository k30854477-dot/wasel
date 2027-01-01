// WASEL | واصل — Firebase data layer (Auth + Firestore), OFFLINE-FIRST.
// Every write is applied to the local cache immediately and queued by Firestore; it is uploaded when the network returns.
// The app only talks to window.FB and receives FB_onAuth / FB_onData / FB_onSync / FB_onWriteError callbacks.
const V = '10.12.2', B = 'https://www.gstatic.com/firebasejs/' + V + '/';
const cfg = window.WASEL_FIREBASE || {};
const FB = window.FB = { configured: !!cfg.apiKey && !/^YOUR_/i.test(cfg.apiKey) };
const emit = i => window.FB_onAuth && window.FB_onAuth(i);
const ERR = { 'auth/email-already-in-use': 'ex', 'auth/invalid-credential': 'bad', 'auth/wrong-password': 'bad', 'auth/user-not-found': 'bad',
  'auth/invalid-login-credentials': 'bad', 'auth/weak-password': 'weak', 'auth/too-many-requests': 'blk', 'auth/network-request-failed': 'net',
  'auth/operation-not-allowed': 'noauth', 'auth/configuration-not-found': 'noauth', 'auth/invalid-api-key': 'noauth',
  'auth/invalid-email': 'inv', 'permission-denied': 'perm', 'unavailable': 'net', 'not-found': 'nf', 'already-exists': 'dup' };
const wrap = async f => { try { return await f(); } catch (e) { if (e && e.code) throw new Error(ERR[e.code] || ERR[String(e.code).replace('firestore/', '')] || 'server'); throw e; } };
const token = () => [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
// ids made on the device (no server counter needed, so offline devices never collide): milliseconds * 1000 + random
const newId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);
// ----- sync status (pending uploads) -----
let pend = 0;
const syncInfo = () => window.FB_onSync && window.FB_onSync({ pending: pend, online: typeof navigator === 'undefined' || navigator.onLine !== false });
const track = p => { pend++; syncInfo(); Promise.resolve(p).then(() => { pend--; syncInfo(); }, e => { pend--; syncInfo(); window.FB_onWriteError && window.FB_onWriteError(e); }); };
if (typeof addEventListener === 'function') { addEventListener('online', syncInfo); addEventListener('offline', syncInfo); }

if (!FB.configured) { emit({ state: 'noconfig' }); }
else try {
  const [{ initializeApp }, A, F] = await Promise.all([import(B + 'firebase-app.js'), import(B + 'firebase-auth.js'), import(B + 'firebase-firestore.js')]);
  const app = initializeApp(cfg), auth = A.getAuth(app);
  let db;
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch (e) { db = F.getFirestore(app); }
  const uid = () => auth.currentUser.uid;
  const D = (...p) => F.doc(db, ...p), C = (...p) => F.collection(db, ...p);
  const getFast = async ref => { try { const s = await F.getDocFromCache(ref); if (s.exists()) return s; } catch (e) { /* not cached yet */ } return F.getDoc(ref); };

  // ----- shapes used by the app (old documents without "id" still load: id falls back to the old counter) -----
  const storeJ = (sid, d) => ({ id: sid, owner: sid, name: d.name, phone: d.phone || '', addr: '', cur: d.cur, curs: d.curs || [d.cur], cc: d.cc, tpl: d.tpl || '', dlim: d.dlim || 0, grace: d.grace || 0, rn: d.rn || 0, qr: d.qr });
  const custJ = (sid, id, d) => ({ id: +id, store: sid, no: d.no, name: d.name, phone: d.phone || '', limit: d.limit || 0, qr: d.qr, uid: null, active: d.active !== false });
  const ledJ = (sid, docId, d) => ({ id: d.id ?? d.no, docId, store: sid, cust: d.cust, kind: d.kind, amt: d.amt, cur: d.cur, no: d.no, method: d.method || '', note: d.note || '', due: d.due || '', rev: d.rev ?? null, idem: d.idem, at: d.at, by: d.by });
  const promJ = (sid, id, d) => ({ id: +id, store: sid, cust: d.cust, date: d.date, amt: d.amt || 0, cur: d.cur, note: d.note || '', done: d.done || 0 });

  // ----- live data (served from the local cache first, so it works offline) -----
  let unsub = [];
  const stop = () => { unsub.forEach(f => f()); unsub = []; };
  const watch = sid => {
    stop(); const st = {}, push = () => window.FB_onData && window.FB_onData({ ...st });
    const bad = e => emit({ state: 'error', code: e && e.code });
    unsub.push(F.onSnapshot(D('stores', sid), s => { if (s.exists()) { st.store = storeJ(sid, s.data()); push(); } }, bad));
    unsub.push(F.onSnapshot(C('stores', sid, 'customers'), s => { st.customers = s.docs.map(d => custJ(sid, d.id, d.data())).filter(c => c.active); push(); }, bad));
    unsub.push(F.onSnapshot(C('stores', sid, 'ledger'), s => { st.ledger = s.docs.map(d => ledJ(sid, d.id, d.data())).sort((a, b) => a.id - b.id); push(); }, bad));
    unsub.push(F.onSnapshot(C('stores', sid, 'promises'), s => { st.promises = s.docs.map(d => promJ(sid, d.id, d.data())).sort((a, b) => a.id - b.id); push(); }, bad));
  };

  // ----- customer account: the statements of the customer files it is linked to -----
  const watchCustomer = uid => {
    stop();
    const st = {}, subs = {}, push = () => window.FB_onData && window.FB_onData({ portal: Object.values(st) });
    unsub.push(F.onSnapshot(C('users', uid, 'links'), s => {
      const keep = new Set();
      s.docs.forEach(d => {
        const l = d.data(); keep.add(d.id);
        if (!subs[d.id]) subs[d.id] = F.onSnapshot(D('stores', l.sid, 'portal', String(l.cid)),
          ps => { if (ps.exists()) st[d.id] = { ...ps.data(), sid: l.sid, lid: d.id }; else delete st[d.id]; push(); },
          () => { delete st[d.id]; push(); });
      });
      Object.keys(subs).forEach(k => { if (!keep.has(k)) { subs[k](); delete subs[k]; delete st[k]; } });
      push();
    }, e => emit({ state: 'error', code: e && e.code })));
    unsub.push(() => Object.values(subs).forEach(f => f()));
  };

  // ----- auth state -> app state (a cached session restores with no network) -----
  let seq = 0;
  const resolve = async u => {
    const my = ++seq;
    try {
      if (!u) { stop(); return emit({ state: 'out' }); }
      if (!u.emailVerified) return emit({ state: 'unverified', email: u.email });
      const [us, ss] = await Promise.all([getFast(D('users', u.uid)), getFast(D('stores', u.uid))]);
      if (my !== seq) return;
      if (!us.exists()) {
        const p = JSON.parse(localStorage.getItem('wasel_pend_' + u.uid) || 'null');
        if (p) { try { await FB.initStore(p); return; } catch (e) { return emit({ state: 'nostore', name: p.name || u.displayName || '', type: p.type || 'owner', error: e.message }); } }
        return emit({ state: 'nostore', name: u.displayName || '' });
      }
      const ud = us.data();
      // accounts listed in the "admins" collection (created only from the Firebase console) may use many accounts on their device
      F.getDoc(D('admins', u.uid)).then(x => x.exists() && window.FB_onMulti && window.FB_onMulti()).catch(() => {});
      if (ud.role === 'customer') {                       // a customer account: no store, only linked statements
        watchCustomer(u.uid);
        return emit({ state: 'ready', user: { id: u.uid, email: u.email, name: ud.name, phone: ud.phone || '', role: 'customer', perms: [] }, store: null });
      }
      if (/^(71|73|77|78)[0-9]{7}$/.test(ud.phone || '')) F.getDoc(D('phones', ud.phone)).then(x => x.exists() || F.setDoc(D('phones', ud.phone), { uid: u.uid, createdAt: Date.now() })).catch(() => {});
      watch(u.uid);
      emit({ state: 'ready', user: { id: u.uid, email: u.email, name: ud.name, phone: ud.phone || '', role: 'owner', perms: [] }, store: storeJ(u.uid, ss.data()) });
    } catch (e) { emit({ state: 'error', code: e && (e.code || e.message) }); }
  };
  A.onAuthStateChanged(auth, resolve);

  // ----- account (needs the internet) -----
  FB.signUp = (email, pw, info) => wrap(async () => {
    const c = await A.createUserWithEmailAndPassword(auth, email, pw);
    localStorage.setItem('wasel_pend_' + c.user.uid, JSON.stringify({ type: info.type || 'owner', store: info.store, name: info.name, phone: info.phone }));
    await A.updateProfile(c.user, { displayName: info.name });
    await A.sendEmailVerification(c.user);
  });
  FB.signIn = (email, pw) => wrap(() => A.signInWithEmailAndPassword(auth, email, pw));
  FB.signOut = () => wrap(async () => { stop(); await A.signOut(auth); });
  FB.resend = () => wrap(() => A.sendEmailVerification(auth.currentUser));
  FB.reset = email => wrap(() => A.sendPasswordResetEmail(auth, email));
  FB.checkVerified = () => wrap(async () => {
    const u = auth.currentUser; if (!u) return false;
    await u.reload();
    if (u.emailVerified) { await u.getIdToken(true); await resolve(u); }
    return u.emailVerified;
  });
  FB.initStore = info => wrap(async () => {
    const u = auth.currentUser, sid = u.uid, now = Date.now(), cust = info.type === 'customer';
    const ph = await F.getDoc(D('phones', info.phone));                         // one account per phone number
    if (ph.exists() && ph.data().uid !== sid) throw new Error('phonedup');
    const b = F.writeBatch(db);
    if (cust) b.set(D('users', sid), { name: info.name, phone: info.phone, email: u.email, createdAt: now, role: 'customer' });
    else {
      b.set(D('users', sid), { storeId: sid, role: 'owner', name: info.name, phone: info.phone, email: u.email, createdAt: now });
      b.set(D('stores', sid), { ownerUid: sid, name: info.store, phone: info.phone, cur: 'YER', curs: ['YER'], cc: '967', tpl: '', dlim: 0, grace: 0, rn: 0, cn: 0, pn: 0, qr: token(), createdAt: now });
    }
    if (!ph.exists()) b.set(D('phones', info.phone), { uid: sid, createdAt: now });
    await b.commit();
    localStorage.removeItem('wasel_pend_' + sid);
    await resolve(u);
  });
  // customer account: link to a customer file with its code  (storeId.customerId.secret)
  FB.linkAccount = async code => {
    const m = String(code || '').trim().replace(/^wasel:/, '').match(/^([A-Za-z0-9]{2,40})\.(\d{1,17})\.([0-9a-f]{32})$/);
    if (!m) throw new Error('linkbad');
    const u = auth.currentUser, sid = m[1], cid = +m[2], ref = D('users', u.uid, 'links', sid + '_' + cid);
    try {
      if ((await F.getDoc(ref)).exists()) throw new Error('linkdup');
      await F.setDoc(ref, { sid, cid, qr: m[3], createdAt: Date.now() });
    } catch (e) {
      if (e && e.message === 'linkdup') throw e;
      throw new Error(e && e.code === 'permission-denied' ? 'linkbad' : (ERR[e && e.code] || 'server'));
    }
  };
  FB.unlinkAccount = lid => wrap(() => F.deleteDoc(D('users', uid(), 'links', lid)));

  // ----- data (works offline: nothing here waits for the server) -----
  FB.addCustomer = async d => {
    const sid = uid(), id = newId(), data = { id, no: d.no, name: d.name, phone: d.phone || '', limit: d.limit || 0, qr: token(), active: true, createdAt: Date.now() };
    track(F.setDoc(D('stores', sid, 'customers', String(id)), data));
    return custJ(sid, id, data);
  };
  FB.tx = async d => {
    const sid = uid(), ref = D('stores', sid, 'ledger', 'e' + d.idem);   // doc id = idempotency key: a retry can never post twice
    const data = { id: newId(), cust: +d.customer, kind: d.kind, amt: d.kind === 'debt' ? d.amount : -d.amount, cur: d.cur, no: d.no, method: d.method || '', note: d.note || '', due: d.due || '', idem: d.idem, at: Date.now(), by: sid };
    track(F.setDoc(ref, data));
    return { entry: ledJ(sid, ref.id, data) };
  };
  FB.reverse = async e => {
    const sid = uid(), ref = D('stores', sid, 'ledger', 'rev-' + e.docId);   // one reversal per entry (the id is unique)
    const data = { id: newId(), cust: e.cust, kind: 'reversal', amt: -e.amt, cur: e.cur, no: e.no, method: '', note: '', due: '', rev: e.id, revDoc: e.docId, idem: 'rev-' + e.docId, at: Date.now(), by: sid };
    track(F.setDoc(ref, data));
    return ledJ(sid, ref.id, data);
  };
  FB.addPromise = async d => {
    const sid = uid(), id = newId(), data = { id, cust: +d.customer, date: d.date, amt: d.amount || 0, cur: d.cur, note: d.note || '', done: 0 };
    track(F.setDoc(D('stores', sid, 'promises', String(id)), data));
    return promJ(sid, id, data);
  };
  FB.syncPortal = async d => { track(F.setDoc(D('stores', uid(), 'portal', String(d.cid)), { cid: d.cid, name: d.name, store: d.store, bals: d.bals, entries: d.entries, updatedAt: Date.now() })); };
  FB.donePromise = async id => { track(F.updateDoc(D('stores', uid(), 'promises', String(id)), { done: 1 })); };
  FB.editCustomer = async d => { track(F.updateDoc(D('stores', uid(), 'customers', String(d.id)), { name: d.name, phone: d.phone || '', limit: d.limit || 0 })); };
  FB.archiveCustomer = async id => { const sid = uid(), b = F.writeBatch(db); b.update(D('stores', sid, 'customers', String(id)), { active: false }); b.delete(D('stores', sid, 'portal', String(id))); track(b.commit()); };
  FB.saveSettings = async d => {
    const cs = String(d.curs || '').toUpperCase().split(/[^A-Z]+/).filter(x => x.length >= 2 && x.length <= 5);
    const upd = { dlim: d.dlim || 0, grace: d.grace || 0, curs: [...new Set([d.cur, ...cs])].slice(0, 8), cc: String(d.cc || '').replace(/\D/g, '') || '967', tpl: String(d.tpl || '').slice(0, 300) };
    track(F.updateDoc(D('stores', uid()), upd));
    return upd;
  };
  FB.deleteCustomer = async (id, promiseIds) => {
    const sid = uid(), b = F.writeBatch(db);
    (promiseIds || []).forEach(p => b.delete(D('stores', sid, 'promises', String(p))));
    b.delete(D('stores', sid, 'customers', String(id)));
    b.delete(D('stores', sid, 'portal', String(id)));
    track(b.commit());
  };
} catch (e) {
  console.error(e); emit({ state: 'loaderr' });
}
