(function(){
'use strict';

/* ================= constants & state ================= */
const NEWTAB = 'chrome://newtab';
const BOOKMARKS = ['google.com','youtube.com','github.com','leetcode.com'];
const MAX_ACTIVE = 3;          // simulated RAM limit
const MAX_LOG = 100;           // steps retained for time travel
const STORE_KEY = 'chronoTab.session.v1';

let nextId = 1, nodeSeq = 1, clock = 0, seq = 1;
let S = { tabs: [], active: 0, closed: [] };   // working state (live, or a time-travel view)
let LIVE = S;
let TT = null;                                  // { seq, entry } while time-travelling
const LOG = [];
let lastNote = '';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const deepCopy = o => JSON.parse(JSON.stringify(o));
const hostOf = u => u.split(/[/?]/)[0];
const byNum = (a, b) => parseInt(String(a).slice(1), 10) - parseInt(String(b).slice(1), 10);

/* ================= icons (inline SVG) ================= */
const svg = p => `<svg class="i" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICON = {
  back:    svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
  fwd:     svg('<path d="M6 3.5 10.5 8 6 12.5"/>'),
  refresh: svg('<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.8v3h-3"/>'),
  plus:    svg('<path d="M8 3v10M3 8h10"/>'),
  pin:     svg('<path d="M5.5 2.5h5l-.7 4 2 2.5H4.2l2-2.5z"/><path d="M8 9v4.5"/>'),
  close:   svg('<path d="M4 4l8 8M12 4l-8 8"/>')
};

/* ================= URL helpers ================= */
function normalize(raw){
  let u = (raw || '').trim();
  if(!u) return null;
  u = u.replace(/^https?:\/\//i,'').replace(/^www\./i,'').replace(/\/+$/,'');
  if(!u) return null;
  if(/\s/.test(u) || !/\./.test(hostOf(u))) u = 'google.com/search?q=' + encodeURIComponent(u);
  return u;
}
function titleFor(url){
  if(url === NEWTAB) return 'New Tab';
  if(url.startsWith('google.com/search?q=')){
    let q = url.slice(20); try{ q = decodeURIComponent(q); }catch(e){}
    return q + ' - Google Search';
  }
  const host = hostOf(url), path = url.slice(host.length);
  const known = {'google.com':'Google','youtube.com':'YouTube','github.com':'GitHub','leetcode.com':'LeetCode'};
  const parts = host.split('.');
  const base = known[host] || (parts.length > 1 ? parts[parts.length-2] : host).replace(/^./, c => c.toUpperCase());
  return path ? base + ' ' + path : base;
}
const label = url => url === NEWTAB ? 'New Tab' : url;
function fav(url, size){
  const s = `width:${size}px;height:${size}px;font-size:${Math.max(8, Math.round(size*.5))}px`;
  return url === NEWTAB
    ? `<span class="fav empty" style="${s}"></span>`
    : `<span class="fav" style="${s}">${esc(hostOf(url).charAt(0).toUpperCase())}</span>`;
}

/* ================= model: HistoryNode tree ================= */
function mkNode(url){
  return { id: 'n' + (nodeSeq++), url, title: titleFor(url), parentId: null, childrenIds: [], fwd: null };
}
function freshTab(){
  const n = mkNode(NEWTAB);
  return { id: nextId++, pinned: false, status: 'ACTIVE', lastUsed: ++clock, rootId: n.id, currentId: n.id, nodes: { [n.id]: n } };
}
const activeTab = () => S.tabs[S.active];
const pointerOk = t => !!(t && t.nodes && t.nodes[t.currentId]);
const touch = t => { t.lastUsed = ++clock; };

function forwardTarget(t, n){
  const N = t.nodes;
  if(n.fwd && n.childrenIds.includes(n.fwd) && N[n.fwd]) return n.fwd;
  const kids = n.childrenIds.filter(c => N[c]);
  return kids.length ? kids[kids.length - 1] : null;
}
function pathOf(t){
  const N = t.nodes;
  if(!N || !N[t.currentId]) return null;
  const past = [], seen = new Set();
  let n = N[t.currentId];
  while(n && n.parentId !== null && !seen.has(n.id)){
    seen.add(n.id);
    const p = N[n.parentId]; if(!p) break;
    past.unshift(p.id); n = p;
  }
  const future = []; let c = N[t.currentId]; const s2 = new Set([c.id]);
  for(;;){
    const f = forwardTarget(t, c);
    if(!f || s2.has(f) || !N[f]) break;
    s2.add(f); future.push(f); c = N[f];
  }
  return { past, future };
}
function depthOf(t, id){
  let d = 0, n = t.nodes[id]; const seen = new Set();
  while(n && n.parentId !== null && !seen.has(n.id)){ seen.add(n.id); n = t.nodes[n.parentId]; d++; }
  return d;
}
function countDesc(t, id){
  let c = 0; const seen = new Set(), st = [id];
  while(st.length){
    const n = t.nodes[st.pop()]; if(!n || seen.has(n.id)) continue;
    seen.add(n.id); n.childrenIds.forEach(k => { c++; st.push(k); });
  }
  return c;
}

/* ================= validation ================= */
function treeErrors(t){
  const e = [], N = t.nodes;
  if(!N || typeof N !== 'object') return ['node table missing'];
  const ids = Object.keys(N);
  if(!N[t.rootId]) e.push(`root "${t.rootId}" missing`);
  else if(N[t.rootId].parentId !== null) e.push('root has a parent');
  ids.forEach(id => {
    const n = N[id];
    if(n.parentId !== null){
      const p = N[n.parentId];
      if(!p) e.push(`${id}: parent ${n.parentId} missing`);
      else if(!p.childrenIds.includes(id)) e.push(`${id}: absent from parent's childrenIds`);
    }
    n.childrenIds.forEach(c => {
      const cn = N[c];
      if(!cn) e.push(`${id}: child ${c} missing`);
      else if(cn.parentId !== id) e.push(`${c}: parentId does not point to ${id}`);
    });
  });
  if(N[t.rootId]){
    const seen = new Set(), st = [t.rootId];
    while(st.length){
      const id = st.pop(); if(!N[id]) continue;
      if(seen.has(id)){ e.push(`cycle or duplicate link at ${id}`); continue; }
      seen.add(id); N[id].childrenIds.forEach(c => st.push(c));
    }
    if(seen.size !== ids.length) e.push(`${ids.length - seen.size} unreachable node(s)`);
  }
  return e;
}
function validate(){
  const checks = [], errors = [];
  const ne = Array.isArray(S.tabs) && S.tabs.length > 0;
  checks.push({ ok: ne, label: 'tabs[] is non-empty' });
  if(!ne) errors.push('tabs[] is empty');

  const inb = ne && Number.isInteger(S.active) && S.active >= 0 && S.active < S.tabs.length;
  checks.push({ ok: inb, label: `activeTabIndex (${S.active}) in [0, ${ne ? S.tabs.length - 1 : '-'}]` });
  if(!inb) errors.push(`activeTabIndex ${S.active} out of bounds`);

  let ptr = ne;
  if(ne) S.tabs.forEach((t, i) => {
    if(!pointerOk(t)){ ptr = false; errors.push(`tab #${t.id} (slot ${i}): currentId "${t.currentId}" not found in node table`); }
  });
  checks.push({ ok: ptr, label: 'every tab currentId resolves to a HistoryNode' });

  let tree = ne;
  if(ne) S.tabs.forEach(t => {
    const te = treeErrors(t);
    if(te.length){ tree = false; te.slice(0, 3).forEach(m => errors.push(`tab #${t.id} tree: ${m}`)); }
  });
  checks.push({ ok: tree, label: 'tree links consistent (parent/children, acyclic)' });

  let ram = ne;
  if(ne){
    const act = S.tabs.filter(t => t.status === 'ACTIVE').length;
    if(act > MAX_ACTIVE){ ram = false; errors.push(`${act} ACTIVE tabs exceeds RAM limit of ${MAX_ACTIVE}`); }
    if(inb && S.tabs[S.active].status !== 'ACTIVE'){ ram = false; errors.push(`focused tab #${S.tabs[S.active].id} is ${S.tabs[S.active].status}`); }
  }
  checks.push({ ok: ram, label: `<= ${MAX_ACTIVE} ACTIVE tabs, focused tab is ACTIVE` });
  return { valid: errors.length === 0, checks, errors };
}

/* ================= persistence ================= */
function snapshot(){
  return deepCopy({ tabs: S.tabs, activeTabIndex: S.active, closedStack: S.closed, tabCounter: nextId, nodeSeq, clock });
}
function saveSession(){
  const payload = { tabs: S.tabs, activeTabIndex: S.active, closedStack: S.closed, tabCounter: nextId, nodeSeq, clock, entries: LOG };
  try{ localStorage.setItem(STORE_KEY, JSON.stringify(payload)); }
  catch(e){
    try{ localStorage.setItem(STORE_KEY, JSON.stringify(Object.assign({}, payload, { entries: LOG.slice(-25) }))); }catch(e2){}
  }
}
function loadSession(){
  let raw;
  try{ raw = localStorage.getItem(STORE_KEY); }catch(e){ return { status: 'unavailable' }; }
  if(raw === null) return { status: 'none' };
  try{
    const d = JSON.parse(raw);
    const okNode = n => n && typeof n.id === 'string' && typeof n.url === 'string' && typeof n.title === 'string' &&
      (n.parentId === null || typeof n.parentId === 'string') && Array.isArray(n.childrenIds) && n.childrenIds.every(c => typeof c === 'string');
    const okTab = t => t && Number.isInteger(t.id) && typeof t.pinned === 'boolean' && (t.status === 'ACTIVE' || t.status === 'DISCARDED') &&
      Number.isInteger(t.lastUsed) && typeof t.rootId === 'string' && typeof t.currentId === 'string' &&
      t.nodes && typeof t.nodes === 'object' && Object.keys(t.nodes).length > 0 && Object.values(t.nodes).every(okNode);
    if(!d || typeof d !== 'object') throw new Error('not an object');
    if(!Array.isArray(d.tabs) || !d.tabs.length || !d.tabs.every(okTab)) throw new Error('bad tabs');
    if(!Number.isInteger(d.activeTabIndex)) throw new Error('bad activeTabIndex');
    if(!Array.isArray(d.closedStack) || !d.closedStack.every(c => c && Number.isInteger(c.index) && okTab(c.tab))) throw new Error('bad closedStack');
    if(!Number.isInteger(d.tabCounter)) throw new Error('bad tabCounter');
    if(!Array.isArray(d.entries) || !d.entries.every(e => e && Number.isInteger(e.seq) && typeof e.action === 'string' &&
        typeof e.time === 'string' && e.snapshot && Array.isArray(e.snapshot.tabs))) throw new Error('bad entries');
    return { status: 'ok', data: d };
  }catch(e){
    return { status: 'corrupt', reason: e.message };
  }
}

/* ================= log / commit ================= */
const pad = n => String(n).padStart(3, '0');
function fmtTime(d){ return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0'); }
function commit(action, detail, status){
  const v = validate();
  LOG.push({ seq: seq++, time: new Date().toISOString(), action, detail: detail || '', status: status || 'ok',
             stateValid: v.valid, errors: v.errors, snapshot: snapshot() });
  while(LOG.length > MAX_LOG) LOG.shift();
  saveSession();
  render(v);
}
function toast(msg, type){
  const el = document.createElement('div');
  el.className = 'toast' + (type === 'info' ? ' info' : '');
  el.innerHTML = `<b>${type === 'info' ? 'INFO' : 'WARN'}</b>${esc(msg)}`;
  $('toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 250); }, 2800);
}
function block(action, msg){ toast(msg); lastNote = ''; commit(action, 'BLOCKED - ' + msg, 'blocked'); }

/* ================= LRU memory manager ================= */
function canAdmit(target){
  const others = S.tabs.filter(t => t !== target && t.status === 'ACTIVE');
  return others.length < MAX_ACTIVE || others.some(t => !t.pinned);
}
function makeRoom(focus){
  const out = [];
  while(S.tabs.filter(t => t.status === 'ACTIVE').length > MAX_ACTIVE){
    const c = S.tabs.filter(t => t.status === 'ACTIVE' && !t.pinned && t !== focus).sort((a, b) => a.lastUsed - b.lastUsed)[0];
    if(!c) break;
    c.status = 'DISCARDED'; out.push(c);
  }
  return out;
}
function logEvictions(ev, cause){
  ev.forEach(t => commit('LRU_EVICT',
    `tab #${t.id} ACTIVE -> DISCARDED (Sleeping): least-recently-used unpinned tab (lastUsed=${t.lastUsed}) evicted to hold ${MAX_ACTIVE}-tab RAM limit` + (cause ? ' - ' + cause : '')));
}
const RAM_BLOCK = 'RAM limit: 3 tabs active and every other tab is pinned - unpin one first.';

/* ================= actions ================= */
function newTab(){
  if(!canAdmit(null)) return block('NEW_TAB', RAM_BLOCK);
  const t = freshTab();
  S.tabs.push(t); S.active = S.tabs.length - 1; lastNote = '';
  const ev = makeRoom(t);
  commit('NEW_TAB', `opened tab #${t.id} (root ${t.rootId})`);
  logEvictions(ev, `opening tab #${t.id}`);
  $('addr').focus();
}
function switchTab(i){
  const t = S.tabs[i]; if(!t) return;
  if(i === S.active && t.status === 'ACTIVE') return;
  lastNote = '';
  if(t.status === 'DISCARDED'){
    if(!canAdmit(t)) return block('LRU_HYDRATE', RAM_BLOCK);
    t.status = 'ACTIVE'; touch(t); S.active = i;
    const ev = makeRoom(t);
    commit('LRU_HYDRATE', `tab #${t.id} DISCARDED -> ACTIVE (hydrated ${Object.keys(t.nodes).length} history node(s))`);
    logEvictions(ev, `waking tab #${t.id}`);
  } else {
    S.active = i; touch(t);
    commit('SWITCH_TAB', `focus tab #${t.id} (slot ${i})`);
  }
}
function togglePin(){
  const t = activeTab(); if(!t) return;
  const id = t.id;
  t.pinned = !t.pinned;
  S.tabs = S.tabs.filter(x => x.pinned).concat(S.tabs.filter(x => !x.pinned));
  S.active = S.tabs.findIndex(x => x.id === id);
  commit(t.pinned ? 'PIN_TAB' : 'UNPIN_TAB', `tab #${id}`);
}
function duplicateTab(){
  const t = activeTab(); if(!t) return;
  if(!canAdmit(null)) return block('DUPLICATE_TAB', RAM_BLOCK);
  const copy = deepCopy(t);                  // deep copy: node table and arrays are not shared
  copy.id = nextId++; copy.pinned = false; copy.status = 'ACTIVE'; copy.lastUsed = ++clock;
  S.tabs.splice(S.active + 1, 0, copy);
  S.active = S.active + 1; lastNote = '';
  const ev = makeRoom(copy);
  commit('DUPLICATE_TAB', `tab #${t.id} -> tab #${copy.id} (${Object.keys(copy.nodes).length} nodes deep-copied)`);
  logEvictions(ev, `duplicating tab #${t.id}`);
}
function closeTab(i){
  const t = S.tabs[i]; if(!t) return;
  if(t.pinned) return block('CLOSE_TAB', 'Pinned tabs can’t be closed - unpin it first.');
  S.closed.push({ tab: deepCopy(t), index: i });
  S.tabs.splice(i, 1);
  let detail = `closed tab #${t.id}`;
  if(S.tabs.length === 0){
    S.tabs.push(freshTab()); S.active = 0;
    detail += ' (last tab -> reset to fresh tab)';
    toast('Last tab closed - started a fresh tab.', 'info');
  } else if(i < S.active) S.active--;
  else if(i === S.active) S.active = Math.min(i, S.tabs.length - 1);
  const nt = S.tabs[S.active];
  let woke = null;
  if(nt.status === 'DISCARDED'){ nt.status = 'ACTIVE'; touch(nt); woke = nt; }
  const ev = makeRoom(nt);
  lastNote = '';
  commit('CLOSE_TAB', detail);
  if(woke) commit('LRU_HYDRATE', `tab #${woke.id} DISCARDED -> ACTIVE (focus moved after close)`);
  logEvictions(ev);
}
function reopenTab(){
  if(!S.closed.length) return block('REOPEN_TAB', 'No recently closed tabs to reopen.');
  const top = S.closed[S.closed.length - 1].tab;
  if(!canAdmit(top)) return block('REOPEN_TAB', RAM_BLOCK);
  const { tab, index } = S.closed.pop();
  const was = tab.status;
  tab.status = 'ACTIVE'; touch(tab);
  const at = Math.min(index, S.tabs.length);
  S.tabs.splice(at, 0, tab);
  S.active = at; lastNote = '';
  const ev = makeRoom(tab);
  commit('REOPEN_TAB', `restored tab #${tab.id} at slot ${at} with ${Object.keys(tab.nodes).length} history node(s), HEAD ${tab.currentId}`);
  if(was === 'DISCARDED') commit('LRU_HYDRATE', `tab #${tab.id} DISCARDED -> ACTIVE (rehydrated on reopen)`);
  logEvictions(ev, `reopening tab #${tab.id}`);
}
function visit(raw){
  const url = normalize(raw);
  if(!url) return block('VISIT', 'Please enter a URL first.');
  const t = activeTab();
  if(!pointerOk(t)) return block('VISIT', 'Tab state is corrupted - click “Auto-Repair State” first.');
  const cur = t.nodes[t.currentId];
  if(cur.url === url){
    lastNote = ''; touch(t);
    toast('Same page - reloaded instead of adding a duplicate.', 'info');
    return commit('REFRESH', `Reloaded current page (${url})`);
  }
  const kept = countDesc(t, cur.id), hadKids = cur.childrenIds.length;
  const n = mkNode(url);
  n.parentId = cur.id; cur.childrenIds.push(n.id); cur.fwd = n.id;
  t.nodes[n.id] = n; t.currentId = n.id; touch(t);
  let detail = `${url} -> ${n.id} (depth ${depthOf(t, n.id)}, parent ${cur.id})`;
  if(hadKids){
    lastNote = `Fork at ${cur.id}: new branch created, ${kept} forward page${kept === 1 ? '' : 's'} preserved on ${hadKids === 1 ? 'a sibling branch' : hadKids + ' sibling branches'}. Switch back from the tree below.`;
    detail += ` - forked, ${kept} forward page(s) preserved`;
    toast(`Branch created - ${kept} forward page${kept === 1 ? '' : 's'} preserved.`, 'info');
  } else lastNote = '';
  commit('VISIT', detail);
}
function refresh(){
  const t = activeTab();
  if(!pointerOk(t)) return block('REFRESH', 'Tab state is corrupted - click “Auto-Repair State” first.');
  touch(t); lastNote = '';
  commit('REFRESH', `Reloaded current page (${label(t.nodes[t.currentId].url)})`);
}
function goBack(){
  const t = activeTab();
  if(!pointerOk(t)) return block('BACK', 'Tab state is corrupted - click “Auto-Repair State” first.');
  const cur = t.nodes[t.currentId];
  if(cur.parentId === null || !t.nodes[cur.parentId]) return block('BACK', 'Already at the first page - nothing to go back to.');
  const p = t.nodes[cur.parentId];
  p.fwd = cur.id; t.currentId = p.id; touch(t); lastNote = '';
  commit('BACK', `${cur.id} -> ${p.id} (${label(p.url)})`);
}
function goForward(){
  const t = activeTab();
  if(!pointerOk(t)) return block('FORWARD', 'Tab state is corrupted - click “Auto-Repair State” first.');
  const cur = t.nodes[t.currentId];
  const f = forwardTarget(t, cur);
  if(!f) return block('FORWARD', 'Already at the newest page - no forward history.');
  t.currentId = f; touch(t); lastNote = '';
  commit('FORWARD', `${cur.id} -> ${f} (${label(t.nodes[f].url)})`);
}
function jumpTo(id){
  const t = activeTab();
  if(!pointerOk(t) || !t.nodes[id] || id === t.currentId) return;
  const P = pathOf(t);
  const onPath = P.past.includes(id) || P.future.includes(id);
  const from = t.currentId;
  const anc = new Set(); { let n = t.nodes[from], g = 0; while(n && g++ < 10000){ anc.add(n.id); n = n.parentId !== null ? t.nodes[n.parentId] : null; } }
  let lca = null; { let n = t.nodes[id], g = 0; while(n && g++ < 10000){ if(anc.has(n.id)){ lca = n.id; break; } n = n.parentId !== null ? t.nodes[n.parentId] : null; } }
  { let n = t.nodes[id], g = 0; while(n && n.parentId !== null && g++ < 10000){ const p = t.nodes[n.parentId]; if(!p) break; p.fwd = n.id; n = p; } }
  t.currentId = id; touch(t); lastNote = '';
  if(onPath) commit('JUMP_HISTORY', `${from} -> ${id} (${label(t.nodes[id].url)}) on current path`);
  else commit('SWITCH_BRANCH', `${from} -> ${id} (${label(t.nodes[id].url)}) - branch switched at fork ${lca || 'root'}`);
}
function openExternal(){
  const t = activeTab();
  if(!pointerOk(t)) return block('OPEN_EXTERNAL', 'Tab state is corrupted - click “Auto-Repair State” first.');
  const url = t.nodes[t.currentId].url;
  if(url === NEWTAB) return block('OPEN_EXTERNAL', 'New Tab isn’t a real website - visit a page first.');
  const fullUrl = /^https?:\/\//i.test(url) ? url : 'https://' + url;
  window.open(fullUrl, '_blank', 'noopener,noreferrer');
  commit('OPEN_EXTERNAL', `Launched external site "${fullUrl}" in real browser`);
}
function corrupt(){
  const t = activeTab(); if(!t) return;
  t.currentId = 'n999';
  commit('SIMULATE_CORRUPTION', `set tab #${t.id}.currentId = "n999" (dangling pointer)`);
}
function relink(t){
  const N = t.nodes, ids = Object.keys(N).sort(byNum);
  ids.forEach(id => { N[id].childrenIds = []; });
  ids.forEach(id => { if(id !== t.rootId) N[N[id].parentId].childrenIds.push(id); });
  ids.forEach(id => { const n = N[id]; if(n.fwd && !n.childrenIds.includes(n.fwd)) n.fwd = null; });
}
function repairTree(t, fixes){
  const N = t.nodes, ids = Object.keys(N).sort(byNum);
  if(!N[t.rootId] || N[t.rootId].parentId !== null){
    const r = ids.find(id => N[id].parentId === null || !N[N[id].parentId]) || ids[0];
    fixes.push(`tab #${t.id}: root re-elected -> ${r}`); t.rootId = r;
  }
  N[t.rootId].parentId = null;
  ids.forEach(id => { const n = N[id]; if(id !== t.rootId && (n.parentId === null || !N[n.parentId])) n.parentId = t.rootId; });
  relink(t);
  if(treeErrors(t).length){
    ids.forEach(id => { if(id !== t.rootId) N[id].parentId = t.rootId; });
    relink(t);
    fixes.push(`tab #${t.id}: cyclic links flattened under root`);
  } else fixes.push(`tab #${t.id}: tree links rebuilt`);
}
function repair(){
  const fixes = [];
  if(!Array.isArray(S.tabs) || !S.tabs.length){ S.tabs = [freshTab()]; fixes.push('recreated missing tab'); }
  S.tabs.forEach(t => {
    if(t.status !== 'ACTIVE' && t.status !== 'DISCARDED'){ t.status = 'ACTIVE'; fixes.push(`tab #${t.id}: status reset to ACTIVE`); }
    if(!t.nodes || typeof t.nodes !== 'object' || !Object.keys(t.nodes).length){
      const n = mkNode(NEWTAB); t.nodes = { [n.id]: n }; t.rootId = n.id; t.currentId = n.id;
      fixes.push(`tab #${t.id}: node table rebuilt`);
    } else {
      if(treeErrors(t).length) repairTree(t, fixes);
      if(!t.nodes[t.currentId]){
        const ids = Object.keys(t.nodes).sort(byNum), nid = ids[ids.length - 1];
        fixes.push(`tab #${t.id}: currentId "${t.currentId}" -> "${nid}"`); t.currentId = nid;
      }
    }
  });
  if(!Number.isInteger(S.active) || S.active < 0 || S.active >= S.tabs.length){
    const na = Math.max(0, Math.min(S.tabs.length - 1, Number.isInteger(S.active) ? S.active : 0));
    fixes.push(`activeTabIndex ${S.active} -> ${na}`); S.active = na;
  }
  const f = S.tabs[S.active];
  if(f.status !== 'ACTIVE'){ f.status = 'ACTIVE'; touch(f); fixes.push(`focused tab #${f.id} hydrated`); }
  const ev = makeRoom(f);
  ev.forEach(t => fixes.push(`tab #${t.id} discarded (RAM limit)`));
  toast(fixes.length ? `State repaired: ${fixes.length} fix${fixes.length > 1 ? 'es' : ''} applied.` : 'State already valid - nothing to repair.', 'info');
  lastNote = '';
  commit('AUTO_REPAIR', fixes.length ? fixes.join('; ') : 'no changes needed');
}
function resetEngine(){
  try{ localStorage.removeItem(STORE_KEY); }catch(e){}
  S.tabs = [freshTab()]; S.active = 0; S.closed = []; lastNote = '';
  $('addr').dataset.sync = '1';
  toast('Engine reset to a single fresh tab.', 'info');
  commit('RESET_ENGINE', 'cleared localStorage, reset to 1 fresh tab, emptied closed-tab stack');
}
function downloadLog(){
  const payload = {
    exportedAt: new Date().toISOString(),
    validation: (function(){ const keep = S; S = LIVE; const v = validate(); S = keep; return v; })(),
    state: deepCopy({ tabs: LIVE.tabs, activeTabIndex: LIVE.active, closedStack: LIVE.closed }),
    entries: LOG.map(e => ({ seq: e.seq, time: e.time, action: e.action, detail: e.detail, status: e.status, stateValid: e.stateValid, errors: e.errors }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'chronotab-audit-log.json';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  toast(`Exported ${LOG.length} log entries.`, 'info');
}

/* ================= time travel ================= */
function enterTT(n){
  const e = LOG.find(x => x.seq === n);
  if(!e || !e.snapshot) return;
  if(e === LOG[LOG.length - 1]){
    if(TT) exitTT(); else toast('That is the live state.', 'info');
    return;
  }
  if(!TT) LIVE = S;
  S = deepCopy({ tabs: e.snapshot.tabs, active: e.snapshot.activeTabIndex, closed: e.snapshot.closedStack });
  TT = { seq: e.seq, entry: e };
  render();
}
function exitTT(){
  if(!TT) return;
  TT = null; S = LIVE; render();
}
const G = fn => (...a) => {
  if(TT){ toast('Time-travel view is read-only - return to live to make changes.'); return; }
  return fn(...a);
};

/* ================= render ================= */
function render(v){
  v = v || validate();
  renderTabs(); renderToolbar(); renderTT(); renderViewport(); renderEngine(v);
}

function renderTabs(){
  const strip = $('tabstrip'); strip.innerHTML = '';
  S.tabs.forEach((t, i) => {
    const cur = t.nodes && t.nodes[t.currentId] || (t.nodes && t.nodes[t.rootId]) || { url: NEWTAB, title: 'Tab' };
    const el = document.createElement('div');
    el.className = 'tab' + (i === S.active ? ' active' : '') + (t.pinned ? ' pinned' : '') + (t.status === 'DISCARDED' ? ' sleep' : '');
    el.setAttribute('role', 'tab');
    el.title = `${cur.title} - ${label(cur.url)}\n#${t.id} - ${t.status}`;
    el.innerHTML = fav(cur.url, 14) +
      (t.pinned ? `<span class="pinic" title="Pinned">${ICON.pin}</span>` :
        `<span class="t">${esc(cur.title)}</span>` +
        (t.status === 'DISCARDED' ? '<span class="pill warn">SLEEPING</span>' : '') +
        `<button class="x" title="Close tab" aria-label="Close tab">${ICON.close}</button>`);
    el.addEventListener('click', () => G(switchTab)(i));
    el.addEventListener('auxclick', e => { if(e.button === 1){ e.preventDefault(); G(closeTab)(i); } });
    const x = el.querySelector('.x');
    if(x) x.addEventListener('click', e => { e.stopPropagation(); G(closeTab)(i); });
    strip.appendChild(el);
  });
}

function renderToolbar(){
  const t = activeTab(); if(!t) return;
  const inp = $('addr');
  inp.readOnly = !!TT;
  if(pointerOk(t)){
    const cur = t.nodes[t.currentId];
    if(document.activeElement !== inp || inp.dataset.sync === '1' || TT) inp.value = cur.url !== NEWTAB ? cur.url : '';
    $('btnBack').setAttribute('aria-disabled', cur.parentId === null ? 'true' : 'false');
    $('btnFwd').setAttribute('aria-disabled', forwardTarget(t, cur) ? 'false' : 'true');
  } else {
    $('btnBack').setAttribute('aria-disabled', 'true'); $('btnFwd').setAttribute('aria-disabled', 'true');
  }
  inp.dataset.sync = '0';
  $('btnPin').innerHTML = ICON.pin + (t.pinned ? 'Unpin' : 'Pin');
  $('btnReopen').setAttribute('aria-disabled', S.closed.length ? 'false' : 'true');
}

function renderTT(){
  const bar = $('ttbar');
  if(!TT){ bar.hidden = true; return; }
  bar.hidden = false;
  const e = TT.entry;
  $('ttmsg').innerHTML = `Viewing engine state after step <span class="mono">#${pad(e.seq)} ${esc(e.action)}</span> at <span class="mono">${fmtTime(new Date(e.time))}</span>. Read-only.`;
}

function metaHTML(t, cur){
  return `<dl class="meta">
    <dt>tab</dt><dd>#${t.id} &middot; ${esc(t.status)}${t.pinned ? ' &middot; pinned' : ''}</dd>
    <dt>node</dt><dd>${esc(cur.id)} &middot; depth ${depthOf(t, cur.id)}</dd>
    <dt>parent</dt><dd>${cur.parentId === null ? 'null (root)' : esc(cur.parentId)}</dd>
    <dt>children</dt><dd>${cur.childrenIds.length}${cur.childrenIds.length ? ' [' + cur.childrenIds.map(esc).join(', ') + ']' : ''}</dd>
    <dt>history</dt><dd>${Object.keys(t.nodes).length} node(s)</dd>
  </dl>`;
}

function renderViewport(){
  const vp = $('viewport'); const t = activeTab();
  if(!t){ vp.innerHTML = '<div class="sheet"><h2>No active tab</h2></div>'; return; }
  const ptrBad = !pointerOk(t);
  const cur = ptrBad ? (t.nodes && t.nodes[t.rootId]) : t.nodes[t.currentId];
  const warn = ptrBad ? `<div class="warnstrip mono">currentId "${esc(t.currentId)}" does not exist in this tab's node table. Run Auto-Repair State.</div>` : '';
  if(!cur){ vp.innerHTML = `<div class="sheet"><h2>Tab unavailable</h2>${warn}</div>`; return; }
  if(t.status === 'DISCARDED'){
    vp.innerHTML = `<div class="sheet"><div class="head">${fav(cur.url, 40)}<h2>Tab discarded</h2></div>
      <div class="urlbox">${esc(label(cur.url))}</div>
      <p style="color:var(--mute);margin:14px 0 0">This tab is sleeping to save simulated RAM. Selecting it hydrates it again.</p>${metaHTML(t, cur)}</div>`;
    return;
  }
  if(cur.url === NEWTAB){
    vp.innerHTML = `<div class="sheet"><div class="head">${fav(cur.url, 40)}<h2>New Tab</h2></div>
      <div class="urlbox">${NEWTAB}</div>
      <div class="skel"><span style="width:88%"></span><span style="width:64%"></span><span style="width:76%"></span></div>
      ${metaHTML(t, cur)}${warn}</div><div class="mockflag">mock page, no iframe</div>`;
    return;
  }
  vp.innerHTML = `<div class="sheet"><div class="head">${fav(cur.url, 40)}<h2>${esc(cur.title)}</h2></div>
    <div class="urlbox">https://${esc(cur.url)}</div>
    <div class="row"><button class="btn link" id="btnExternal" title="Open this URL in a new real browser tab">Open in Real Browser ↗</button></div>
    <div class="skel"><span style="width:92%"></span><span style="width:78%"></span><span style="width:85%"></span><span style="width:52%"></span></div>
    ${metaHTML(t, cur)}${warn}</div><div class="mockflag">mock page, no iframe</div>`;
}

function renderEngine(v){
  // consistency
  const b = $('banner');
  b.className = 'status ' + (v.valid ? 'ok' : 'bad');
  b.innerHTML = v.valid
    ? `<strong>STATE VALID</strong><small>All ${v.checks.length} invariants hold${TT ? ' at this step' : ' after the last action'}.</small>`
    : `<strong>STATE INVALID</strong><small>${v.errors.length} violation${v.errors.length > 1 ? 's' : ''} detected${TT ? ' at this step' : ' - run Auto-Repair State'}.</small>`;
  $('checks').innerHTML = v.checks.map(c => `<div><span class="pill ${c.ok ? 'ok' : 'bad'}">${c.ok ? 'PASS' : 'FAIL'}</span><span>${esc(c.label)}</span></div>`).join('');
  $('checkCount').textContent = `${v.checks.filter(c => c.ok).length}/${v.checks.length}`;
  $('errs').innerHTML = v.errors.slice(0, 8).map(e => `<div>! ${esc(e)}</div>`).join('');

  renderMemory();
  renderInspector();
  renderLog();
}

function renderMemory(){
  const act = S.tabs.filter(t => t.status === 'ACTIVE');
  const sleeping = S.tabs.length - act.length;
  const slots = Math.max(MAX_ACTIVE, act.length);
  let m = '';
  for(let i = 0; i < slots; i++) m += `<span class="slot ${i < act.length ? (i >= MAX_ACTIVE ? 'over' : 'on') : ''}"></span>`;
  $('meter').innerHTML = m + `<span class="n">${act.length}/${MAX_ACTIVE} active &middot; ${sleeping} sleeping</span>`;
  const focus = activeTab();
  const victim = S.tabs.filter(t => t.status === 'ACTIVE' && !t.pinned && t !== focus).sort((a, b) => a.lastUsed - b.lastUsed)[0];
  $('mem').innerHTML = '<tr><th>tab</th><th>state</th><th>pin</th><th>last used</th><th></th></tr>' +
    S.tabs.map(t => `<tr class="${t === focus ? 'focus' : ''}"><td>#${t.id}</td>
      <td><span class="pill ${t.status === 'ACTIVE' ? 'ok' : 'warn'}">${t.status === 'ACTIVE' ? 'ACTIVE' : 'SLEEPING'}</span></td>
      <td>${t.pinned ? 'yes' : '-'}</td><td>t=${esc(t.lastUsed)}</td>
      <td>${t === focus ? '<span class="tag head">FOCUS</span>' : t === victim && act.length >= MAX_ACTIVE ? '<span class="pill warn">NEXT EVICT</span>' : ''}</td></tr>`).join('');
  $('closedlist').textContent = S.closed.length
    ? 'closed stack (top first): ' + S.closed.slice().reverse().map(c => '#' + c.tab.id).join(', ')
    : 'closed stack: empty';
}

function renderInspector(){
  const t = activeTab();
  if(!t || !t.nodes){ $('path').innerHTML = ''; $('tree').innerHTML = ''; $('sibs').innerHTML = ''; $('ptr').textContent = ''; $('noteBox').innerHTML = ''; return; }
  const N = t.nodes, P = pathOf(t);
  const cur = N[t.currentId];
  const forks = Object.values(N).filter(n => n.childrenIds.length > 1).length;
  $('ptr').textContent = P ? `tab #${t.id} - HEAD ${t.currentId} - depth ${depthOf(t, t.currentId)}` : `tab #${t.id} - HEAD "${t.currentId}" (invalid)`;

  $('path').innerHTML = P
    ? P.past.map(id => `<span class="pp">${esc(id)}</span>`).concat(`<span class="pp cur">${esc(t.currentId)}</span>`, P.future.map(id => `<span class="pp fut">${esc(id)}</span>`)).join('<span class="sep">&rsaquo;</span>')
    : `<span class="pp" style="border-color:var(--bad);color:var(--bad)">HEAD "${esc(t.currentId)}" not found</span>`;

  let sibs = '';
  if(cur){
    const par = cur.parentId !== null ? N[cur.parentId] : null;
    if(par && par.childrenIds.length > 1)
      sibs += `<div class="sibline"><span>Sibling branches at ${esc(par.id)}:</span>${par.childrenIds.map((s, i) =>
        `<button class="sib ${s === cur.id ? 'on' : ''}" data-node="${esc(s)}" title="${esc(N[s] ? label(N[s].url) : '')}">${i + 1}/${par.childrenIds.length} ${esc(s)}</button>`).join('')}</div>`;
    if(cur.childrenIds.length > 1)
      sibs += `<div class="sibline"><span>Branches ahead of HEAD:</span>${cur.childrenIds.map((s, i) =>
        `<button class="sib" data-node="${esc(s)}" title="${esc(N[s] ? label(N[s].url) : '')}">${i + 1}/${cur.childrenIds.length} ${esc(s)}</button>`).join('')}</div>`;
  }
  $('sibs').innerHTML = sibs;

  const pastSet = new Set(P ? P.past : []), futSet = new Set(P ? P.future : []);
  const seen = new Set();
  function row(id, depth){
    if(seen.has(id) || !N[id]) return '';
    seen.add(id);
    const n = N[id];
    const cls = id === t.currentId ? 'cur' : pastSet.has(id) ? 'past' : futSet.has(id) ? 'fut' : 'off';
    const kids = n.childrenIds.map(c => row(c, depth + 1)).join('');
    return `<li><button class="node ${cls}" data-node="${esc(id)}" title="${esc(n.title)}">
      <span class="idx">${depth}</span><span class="nid">${esc(id)}</span><span class="nurl">${esc(label(n.url))}</span>
      ${id === t.currentId ? '<span class="tag head">HEAD</span>' : ''}${n.childrenIds.length > 1 ? `<span class="pill warn">FORK x${n.childrenIds.length}</span>` : ''}</button>${kids ? `<ul>${kids}</ul>` : ''}</li>`;
  }
  const html = N[t.rootId] ? row(t.rootId, 0) : '';
  $('tree').innerHTML = html ? `<ul class="tree">${html}</ul>` : '<div class="mono" style="color:var(--bad);font-size:12px">tree unavailable - run Auto-Repair State</div>';
  $('noteBox').innerHTML = lastNote ? `<div class="note">${esc(lastNote)}</div>`
    : `<div class="closedlist">${Object.keys(N).length} node(s) &middot; ${forks} fork${forks === 1 ? '' : 's'}</div>`;
}

function renderLog(){
  const log = $('log');
  const prev = log.scrollTop;
  log.innerHTML = LOG.map(e => {
    const sel = TT && TT.seq === e.seq, fut = TT && e.seq > TT.seq;
    return `<div class="lr ${e.status === 'blocked' ? 'blk' : ''} ${sel ? 'sel' : ''} ${fut ? 'fut' : ''}" data-seq="${e.seq}" role="listitem" tabindex="0" title="Restore state at step ${e.seq}">
      <div class="l1"><span class="sq">${pad(e.seq)}</span><span class="ts">${fmtTime(new Date(e.time))}</span><span class="ac">${esc(e.action)}</span>
      ${e.status === 'blocked' ? '<span class="pill bad">BLOCKED</span>' : ''}<span class="pill ${e.stateValid ? 'ok' : 'bad'} vl">${e.stateValid ? 'VALID' : 'INVALID'}</span></div>
      <div class="dt">${esc(e.detail)}</div></div>`;
  }).join('');
  log.scrollTop = TT ? prev : log.scrollHeight;
}

/* ================= wiring ================= */
$('btnNew').innerHTML = ICON.plus;
$('btnBack').innerHTML = ICON.back;
$('btnFwd').innerHTML = ICON.fwd;
$('btnRefresh').innerHTML = ICON.refresh;
$('btnClose').innerHTML = ICON.close + 'Close Tab';

BOOKMARKS.forEach(u => {
  const b = document.createElement('button');
  b.className = 'chip';
  b.innerHTML = fav(u, 14) + `<span>${u}</span>`;
  b.addEventListener('click', () => G(visit)(u));
  $('chips').appendChild(b);
});
$('btnNew').addEventListener('click', G(newTab));
$('btnBack').addEventListener('click', G(goBack));
$('btnFwd').addEventListener('click', G(goForward));
$('btnRefresh').addEventListener('click', G(refresh));
$('btnVisit').addEventListener('click', () => G(visit)($('addr').value));
$('addr').addEventListener('keydown', e => { if(e.key === 'Enter'){ e.preventDefault(); G(visit)($('addr').value); } });
$('btnPin').addEventListener('click', G(togglePin));
$('btnDup').addEventListener('click', G(duplicateTab));
$('btnClose').addEventListener('click', () => G(closeTab)(S.active));
$('btnReopen').addEventListener('click', G(reopenTab));
$('btnCorrupt').addEventListener('click', G(corrupt));
$('btnRepair').addEventListener('click', G(repair));
$('btnReset').addEventListener('click', G(resetEngine));
$('btnDl').addEventListener('click', downloadLog);
$('btnLive').addEventListener('click', exitTT);
$('viewport').addEventListener('click', e => { if(e.target.closest('#btnExternal')) G(openExternal)(); });
$('inspector').addEventListener('click', e => { const b = e.target.closest('[data-node]'); if(b) G(jumpTo)(b.dataset.node); });
$('log').addEventListener('click', e => { const r = e.target.closest('[data-seq]'); if(r) enterTT(parseInt(r.dataset.seq, 10)); });
$('log').addEventListener('keydown', e => {
  if(e.key === 'Enter' || e.key === ' '){ const r = e.target.closest('[data-seq]'); if(r){ e.preventDefault(); enterTT(parseInt(r.dataset.seq, 10)); } }
});
document.addEventListener('keydown', e => {
  if(e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 't'){ e.preventDefault(); G(reopenTab)(); }
  else if(e.altKey && e.key === 'ArrowLeft'){ e.preventDefault(); G(goBack)(); }
  else if(e.altKey && e.key === 'ArrowRight'){ e.preventDefault(); G(goForward)(); }
  else if(e.key === 'Escape' && TT){ exitTT(); }
});

/* ================= boot ================= */
$('addr').dataset.sync = '1';
const restored = loadSession();
if(restored.status === 'ok'){
  const d = restored.data;
  S.tabs = d.tabs; S.active = d.activeTabIndex; S.closed = d.closedStack;
  LOG.push(...d.entries);
  seq = Math.max(...d.entries.map(e => e.seq), 0) + 1;
  const allTabs = S.tabs.concat(S.closed.map(c => c.tab));
  const maxNode = Math.max(0, ...allTabs.flatMap(t => Object.keys(t.nodes).map(k => parseInt(k.slice(1), 10) || 0)));
  nodeSeq = Math.max(Number.isInteger(d.nodeSeq) ? d.nodeSeq : 0, maxNode + 1);
  clock = Math.max(Number.isInteger(d.clock) ? d.clock : 0, ...allTabs.map(t => t.lastUsed));
  nextId = Math.max(d.tabCounter, 1 + Math.max(...allTabs.map(t => t.id)));
  toast('Previous session restored.', 'info');
  commit('SESSION_RESTORED', `restored ${S.tabs.length} tab(s), ${S.closed.length} closed tab(s), ${d.entries.length} log entr${d.entries.length === 1 ? 'y' : 'ies'} from localStorage`);
} else {
  S.tabs.push(freshTab()); S.active = 0;
  if(restored.status === 'corrupt'){
    try{ localStorage.removeItem(STORE_KEY); }catch(e){}
    toast('Saved session was unreadable - started with a clean tab.');
    commit('INIT', `saved session corrupted (${restored.reason}); discarded and started with 1 fresh tab`);
  } else commit('INIT', 'engine started with 1 fresh tab');
}
})();
