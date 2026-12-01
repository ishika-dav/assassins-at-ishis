// Assassins — target & mission assignment logic.
// Uses everyone's "people near me" answers to build a rough seating map,
// then gives each person a target ~2 seats-of-separation away (near, but not
// right next to them). Everyone hunts exactly one person and is hunted by
// exactly one person. Nobody gets their own mission.

export function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

const unique = (arr) => (arr.length === 1 ? arr[0].uid : null);

// Match a typed neighbour name ("sam", "Samuel K", "Priyaa") to a player uid, or null.
export function matchName(raw, players, selfUid) {
  const q = normalize(raw);
  if (!q) return null;
  const cands = players.filter((p) => p.uid !== selfUid).map((p) => ({ uid: p.uid, n: normalize(p.name) }));
  const qt = q.split(' ');

  // 1. exact full name
  let r = cands.filter((c) => c.n === q);
  if (r.length) return unique(r);

  // 2. first name (+ optional surname / initial)
  r = cands.filter((c) => c.n.split(' ')[0] === qt[0]);
  if (r.length > 1 && qt[1]) r = r.filter((c) => (c.n.split(' ')[1] || '').startsWith(qt[1]));
  if (r.length === 1) return r[0].uid;
  if (r.length > 1) return null; // ambiguous

  // 3. prefix ("Sam" -> "Samuel")
  if (q.length >= 3) {
    r = cands.filter((c) => c.n.startsWith(q) || c.n.split(' ')[0].startsWith(qt[0]));
    if (r.length === 1) return r[0].uid;
  }

  // 4. typo tolerance
  const tol = qt[0].length >= 5 ? 2 : 1;
  const scored = cands
    .map((c) => ({ uid: c.uid, d: Math.min(lev(q, c.n), lev(qt[0], c.n.split(' ')[0])) }))
    .filter((c) => c.d <= tol)
    .sort((a, b) => a.d - b.d);
  if (scored.length === 1 || (scored.length > 1 && scored[0].d < scored[1].d)) return scored[0].uid;
  return null;
}

export function buildGraph(players) {
  const n = players.length;
  const idx = new Map(players.map((p, i) => [p.uid, i]));
  const adj = players.map(() => new Set());
  const unmatched = {};
  players.forEach((p, i) => {
    (p.neighbours || []).forEach((raw) => {
      if (!normalize(raw)) return;
      const m = matchName(raw, players, p.uid);
      if (m == null) { (unmatched[p.uid] ||= []).push(raw); return; }
      const j = idx.get(m);
      adj[i].add(j); adj[j].add(i);
    });
  });
  const dist = [];
  for (let s = 0; s < n; s++) {
    const d = new Array(n).fill(Infinity);
    d[s] = 0;
    const q = [s];
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      for (const v of adj[u]) if (d[v] === Infinity) { d[v] = d[u] + 1; q.push(v); }
    }
    dist.push(d);
  }
  return { idx, adj, dist, unmatched };
}

// How good is "i hunts j", by seating distance (1 = beside/opposite, 2-3 = a few seats away).
// 1-3 are all fine and nearly equal, so heavy random jitter picks among them: no fixed pattern.
export const distCost = (d) => (d >= 1 && d <= 3 ? 0 : d === 4 ? 3 : 6);

function totalCost(t, C) {
  let c = 0;
  for (let i = 0; i < t.length; i++) {
    c += C[i][t[i]];
    if (t[t[i]] === i) c += 1; // discourage A<->B hunting each other
  }
  return c;
}

function shuffle(a, rng) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Random derangement (Sattolo: one big cycle, nobody maps to themselves).
function sattolo(n, rng) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function randomMissions(n, target, rng) {
  const ok = (i, a) => a !== i && a !== target[i];
  const m = shuffle(Array.from({ length: n }, (_, i) => i), rng);
  for (let pass = 0; pass < 50; pass++) {
    let bad = false;
    for (let i = 0; i < n; i++) {
      if (ok(i, m[i])) continue;
      bad = true;
      // swap with a random partner that fixes i without breaking the partner
      const order = shuffle(Array.from({ length: n }, (_, k) => k), rng);
      for (const j of order) {
        if (j !== i && ok(i, m[j]) && ok(j, m[i])) { [m[i], m[j]] = [m[j], m[i]]; break; }
      }
    }
    if (!bad) return m;
  }
  return m;
}

function improve(t, C, rng) {
  const n = t.length;
  let cur = totalCost(t, C);
  let improved = true;
  const order = Array.from({ length: n }, (_, i) => i);
  while (improved) {
    improved = false;
    shuffle(order, rng);
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        const i = order[a], j = order[b];
        const ti = t[i], tj = t[j];
        if (tj === i || ti === j) continue;
        t[i] = tj; t[j] = ti;
        const c = totalCost(t, C);
        if (c < cur - 1e-9) { cur = c; improved = true; } else { t[i] = ti; t[j] = tj; }
      }
    }
  }
  return cur;
}

// players: [{uid, name, neighbours: [..], mission}]
export function buildPlan(players, { restarts = 40, rng = Math.random } = {}) {
  const n = players.length;
  if (n < 3) throw new Error('Need at least 3 players');
  const { dist, unmatched } = buildGraph(players);
  const base = dist.map((row) => row.map(distCost));
  let best = null, bestCost = Infinity;
  for (let r = 0; r < restarts; r++) {
    const C = base.map((row) => row.map((c) => c + rng() * 1.5)); // big jitter = no predictable pattern
    const t = sattolo(n, rng);
    improve(t, C, rng);
    const real = totalCost(t, base);
    if (real < bestCost) { bestCost = real; best = t.slice(); }
  }
  // Missions: fully random, but never your own and never one written by your target
  // (they'd recognise it when you try it on them).
  const m = randomMissions(n, best, rng);
  const assignments = players.map((p, i) => ({
    uid: p.uid,
    name: p.name,
    targetUid: players[best[i]].uid,
    targetName: players[best[i]].name,
    mission: players[m[i]].mission,
    missionFrom: players[m[i]].uid,
    dist: Number.isFinite(dist[i][best[i]]) ? dist[i][best[i]] : null,
  }));
  return { assignments, unmatched, cost: bestCost };
}

// Fit late joiners into a running game: pick the hunter X whose chain
// X -> T best absorbs X -> Late -> T. Only X's target changes.
// assigns: {uid: {targetUid, targetName, mission, missionFrom, name}}
export function slotIn(players, assigns, lateUids, done = {}, rng = Math.random) {
  const { idx, dist } = buildGraph(players);
  const byUid = Object.fromEntries(players.map((p) => [p.uid, p]));
  const cost = (a, b) => distCost(dist[idx.get(a)][idx.get(b)]);
  const changes = {};
  const live = { ...assigns };
  for (const L of lateUids) {
    const hunters = Object.keys(live).filter((x) => live[x] && byUid[x] && byUid[live[x].targetUid]);
    if (!hunters.length) break;
    const pool = hunters.filter((x) => !done[x]);
    const cands = pool.length ? pool : hunters;
    let bestX = null, bestD = Infinity;
    for (const X of cands) {
      const T = live[X].targetUid;
      const d = cost(X, L) + cost(L, T) - cost(X, T) + rng() * 0.3;
      if (d < bestD) { bestD = d; bestX = X; }
    }
    const T = live[bestX].targetUid;
    // Late joiner gets a random existing mission (not their own).
    const others = players.filter((p) => p.uid !== L && p.mission);
    const mp = others[Math.floor(rng() * others.length)];
    const dXL = dist[idx.get(bestX)][idx.get(L)];
    const dLT = dist[idx.get(L)][idx.get(T)];
    live[bestX] = { ...live[bestX], targetUid: L, targetName: byUid[L].name, dist: Number.isFinite(dXL) ? dXL : null };
    live[L] = { name: byUid[L].name, targetUid: T, targetName: byUid[T].name, mission: mp.mission, missionFrom: mp.uid, dist: Number.isFinite(dLT) ? dLT : null };
    changes[bestX] = live[bestX];
    changes[L] = live[L];
  }
  return changes;
}
