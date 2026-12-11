// WASEL | واصل — Firebase data layer (Auth + Firestore). Loaded as an ES module.
// The app (index.html) only talks to window.FB and receives window.FB_onAuth / window.FB_onData callbacks.
const V = '10.12.2', B = 'https://www.gstatic.com/firebasejs/' + V + '/';
const cfg = window.WASEL_FIREBASE || {};
const FB = window.FB = { configured: !!cfg.apiKey && !/^YOUR_/i.test(cfg.apiKey) };
const emit = i => window.FB_onAuth && window.FB_onAuth(i);
const ERR = { 'auth/email-already-in-use': 'ex', 'auth/invalid-credential': 'bad', 'auth/wrong-password': 'bad', 'auth/user-not-found': 'bad',
  'auth/invalid-login-credentials': 'bad', 'auth/weak-password': 'weak', 'auth/too-many-requests': 'blk', 'auth/network-request-failed': 'net', 'auth/operation-not-allowed': 'noauth', 'auth/configuration-not-found': 'noauth', 'auth/invalid-api-key': 'noauth', 'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'noauth',
  'auth/invalid-email': 'inv', 'permission-denied': 'perm', 'unavailable': 'net', 'not-found': 'nf', 'already-exists': 'dup' };
const wrap = async f => { try { return await f(); } catch (e) { if (e && e.code) throw new Error(ERR[e.code] || ERR[String(e.code).replace('firestore/', '')] || 'server'); throw e; } };
const token = () => [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');

if (!FB.configured) { emit({ state: 'noconfig' }); }
else try {
  const [{ initializeApp }, A, F] = await Promise.all([import(B + 'firebase-app.js'), import(B + 'firebase-auth.js'), import(B + 'firebase-firestore.js')]);
  const app = initializeApp(cfg), auth = A.getAuth(app);
  let db;
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch (e) { db = F.getFirestore(app); }
  const uid = () => auth.currentUser.uid;
  const D = (...p) => F.doc(db, ...p), C = (...p) => F.collection(db, ...p);

  // ----- shapes used by the app -----
  const storeJ = (sid, d) => ({ id: sid, owner: sid, name: d.name, phone: d.phone || '', addr: '', cur: d.cur, curs: d.curs || [d.cur], cc: d.cc, tpl: d.tpl || '', dlim: d.dlim || 0, grace: d.grace || 0, rn: d.rn || 0, qr: d.qr });
  const custJ = (sid, id, d) => ({ id: +id, store: sid, no: d.no, name: d.name, phone: d.phone || '', limit: d.limit || 0, qr: d.qr, uid: null, active: d.active !== false });
  const ledJ = (sid, docId, d) => ({ id: d.no, docId, store: sid, cust: d.cust, kind: d.kind, amt: d.amt, cur: d.cur, no: d.no, method: d.method || '', note: d.note || '', due: d.due || '', rev: d.rev ?? null, idem: d.idem, at: d.at, by: d.by });
  const promJ = (sid, id, d) => ({ id: +id, store: sid, cust: d.cust, date: d.date, amt: d.amt || 0, cur: d.cur, note: d.note || '', done: d.done || 0 });

  // ----- watchers (live sync between devices) -----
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

  // ----- auth state -> app state -----
  let seq = 0;
  const resolve = async u => {
    const my = ++seq;
    try {
      if (!u) { stop(); return emit({ state: 'out' }); }
      if (!u.emailVerified) return emit({ state: 'unverified', email: u.email });
      const [us, ss0] = await Promise.all([F.getDoc(D('users', u.uid)), F.getDoc(D('stores', u.uid))]);
      if (my !== seq) return;
      if (!us.exists()) {
        const p = JSON.parse(localStorage.getItem('wasel_pend_' + u.uid) || 'null');
        if (p) { await FB.initStore(p); return; }
        return emit({ state: 'nostore', name: u.displayName || '' });
      }
      const ss = ss0;
      const ud = us.data();
      watch(u.uid);
      emit({ state: 'ready', user: { id: u.uid, email: u.email, name: ud.name, phone: ud.phone || '', role: 'owner', perms: [] }, store: storeJ(u.uid, ss.data()) });
    } catch (e) { emit({ state: 'error', code: e && (e.code || e.message) }); }
  };
  A.onAuthStateChanged(auth, resolve);

  // ----- account -----
  FB.signUp = (email, pw, info) => wrap(async () => {
    const c = await A.createUserWithEmailAndPassword(auth, email, pw);
    localStorage.setItem('wasel_pend_' + c.user.uid, JSON.stringify({ store: info.store, name: info.name, phone: info.phone }));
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
    const u = auth.currentUser, sid = u.uid, now = Date.now(), b = F.writeBatch(db);
    b.set(D('users', sid), { storeId: sid, name: info.name, phone: info.phone, email: u.email, createdAt: now });
    b.set(D('stores', sid), { ownerUid: sid, name: info.store, phone: info.phone, cur: 'YER', curs: ['YER'], cc: '967', tpl: '', dlim: 0, grace: 0, rn: 0, cn: 0, pn: 0, qr: token(), createdAt: now });
    await b.commit();
    localStorage.removeItem('wasel_pend_' + sid);
    await resolve(u);
  });

  // ----- data -----
  FB.addCustomer = d => wrap(() => F.runTransaction(db, async tx => {
    const sid = uid(), sref = D('stores', sid), s = await tx.get(sref), sd = s.data(), n = (sd.cn || 0) + 1;
    const data = { no: n, name: d.name, phone: d.phone || '', limit: d.limit || sd.dlim || 0, qr: token(), active: true, createdAt: Date.now() };
    tx.update(sref, { cn: n }); tx.set(D('stores', sid, 'customers', String(n)), data);
    return custJ(sid, n, data);
  }));
  FB.tx = d => wrap(() => F.runTransaction(db, async tx => {
    const sid = uid(), sref = D('stores', sid), lref = D('stores', sid, 'ledger', 'e' + d.idem);
    const [s, cu, old] = await Promise.all([tx.get(sref), tx.get(D('stores', sid, 'customers', String(d.customer))), tx.get(lref)]);
    if (old.exists()) return { dup: true, entry: ledJ(sid, old.id, old.data()) };
    if (!cu.exists() || cu.data().active === false) throw new Error('nf');
    const sd = s.data(), n = (sd.rn || 0) + 1;
    const data = { cust: +d.customer, kind: d.kind, amt: d.kind === 'debt' ? d.amount : -d.amount, cur: d.cur, no: n, method: d.method || '', note: d.note || '', due: d.due || '', idem: d.idem, at: Date.now(), by: sid };
    tx.update(sref, { rn: n }); tx.set(lref, data);
    return { entry: ledJ(sid, lref.id, data) };
  }));
  FB.reverse = e => wrap(() => F.runTransaction(db, async tx => {
    const sid = uid(), sref = D('stores', sid), oref = D('stores', sid, 'ledger', e.docId), rref = D('stores', sid, 'ledger', 'rev-' + e.docId);
    const [s, o, r] = await Promise.all([tx.get(sref), tx.get(oref), tx.get(rref)]);
    if (!o.exists() || o.data().kind === 'reversal') throw new Error('inv');
    if (r.exists()) throw new Error('already');
    const od = o.data(), n = (s.data().rn || 0) + 1;
    const data = { cust: od.cust, kind: 'reversal', amt: -od.amt, cur: od.cur, no: n, method: '', note: '', due: '', rev: od.no, revDoc: e.docId, idem: 'rev-' + e.docId, at: Date.now(), by: sid };
    tx.update(sref, { rn: n }); tx.set(rref, data);
    return ledJ(sid, rref.id, data);
  }));
  FB.addPromise = d => wrap(() => F.runTransaction(db, async tx => {
    const sid = uid(), sref = D('stores', sid), s = await tx.get(sref), n = (s.data().pn || 0) + 1;
    const data = { cust: +d.customer, date: d.date, amt: d.amount || 0, cur: d.cur, note: d.note || '', done: 0 };
    tx.update(sref, { pn: n }); tx.set(D('stores', sid, 'promises', String(n)), data);
    return promJ(sid, n, data);
  }));
  FB.editCustomer = d => wrap(() => F.updateDoc(D('stores', uid(), 'customers', String(d.id)), { name: d.name, phone: d.phone || '', limit: d.limit || 0 }));
  FB.archiveCustomer = id => wrap(() => F.updateDoc(D('stores', uid(), 'customers', String(id)), { active: false }));
  FB.donePromise = id => wrap(() => F.updateDoc(D('stores', uid(), 'promises', String(id)), { done: 1 }));
  FB.saveSettings = d => wrap(async () => {
    const sid = uid(), s = (await F.getDoc(D('stores', sid))).data();
    const cs = String(d.curs || '').toUpperCase().split(/[^A-Z]+/).filter(x => x.length >= 2 && x.length <= 5);
    const curs = [...new Set([s.cur, ...cs])].slice(0, 8), cc = String(d.cc || '').replace(/\D/g, '') || s.cc;
    const upd = { dlim: d.dlim || 0, grace: d.grace || 0, curs, cc, tpl: String(d.tpl || '').slice(0, 300) };
    await F.updateDoc(D('stores', sid), upd);
    return upd;
  });
  FB.saveProfile = d => wrap(async () => {
    const sid = uid(), b = F.writeBatch(db);
    b.update(D('stores', sid), { name: d.store }); b.update(D('users', sid), { name: d.name });
    await b.commit(); await A.updateProfile(auth.currentUser, { displayName: d.name });
  });
} catch (e) {
  console.error(e); emit({ state: 'loaderr' });
}
