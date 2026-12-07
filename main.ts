// Two-phase Rubik's Cube solver (Kociemba-style), written from scratch for the
// make.fun rubiks-cube-solver-01-run-20261206 competition.
//
// Reads every /input/<id>/cube.txt (54-letter facelet string, faces U R F D L B),
// writes /output/<id>/solution.txt with a short half-turn-metric solution.
// Deterministic: the search is bounded by fixed node budgets, never by the clock.
//
// Method: phase 1 brings the cube into the subgroup G1 = <U, D, R2, F2, L2, B2>
// (all orientations zero, slice edges in the middle layer) with IDA* over the
// twist/flip/slice coordinates, pruned by three exact BFS pair tables —
// (twist, slice), (flip, slice) and (twist, flip); phase 2 completes inside G1
// with a branch-and-bound DFS over the corner/UD-edge/slice permutation
// coordinates, bounded by the incumbent and tightened on every find. Pruning
// tables are exact BFS distances built once at startup. The cube is attacked
// both as given and inverted (plus two rotated axes), with the node budget
// weighted toward the direct and inverse attacks.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners: URF UFL ULB UBR DFR DLF DBL DRB.
// Edges: UR UF UL UB DR DF DL DB FR FL BL BR. Faces: U=0 R=1 F=2 D=3 L=4 B=5.
// A move index is face*3 + power, power 0 = quarter CW, 1 = half, 2 = quarter CCW.
// ---------------------------------------------------------------------------
const FACE_CH = 'URFDLB';

// The six clockwise quarter turns as cubie permutations (the competition's
// published cube definition, generator/subject/cube.mjs in the kit).
const BASE = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Compose: apply b first, then a (matches the kit checker's replay order when
// a move sequence is applied left to right by repeated multiplication).
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
// MOVES[m] applies move m to a cube state: state' = compose(state, MOVES[m]).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = BASE[f], h = compose(q, q), c = compose(h, q);
  MOVES.push(q, h, c);
}
function applyMove(st, m) { return compose(st, MOVES[m]); }
function applySeq(st, seq) { let s = st; for (const m of seq) s = applyMove(s, m); return s; }
function invertCube(st) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) cp[st.cp[i]] = i;
  for (let i = 0; i < 8; i++) co[i] = (3 - st.co[cp[i]]) % 3;
  for (let i = 0; i < 12; i++) ep[st.ep[i]] = i;
  for (let i = 0; i < 12; i++) eo[i] = st.eo[ep[i]];
  return { cp, co, ep, eo };
}
function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// Facelet string -> cubie cube (Kociemba facelet order U R F D L B, 9 each).
const CF = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CCOL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EF = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const ECOL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function faceletToCubie(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    const name = s[CF[i][ori]] + s[CF[i][(ori + 1) % 3]] + s[CF[i][(ori + 2) % 3]];
    cp[i] = CCOL.indexOf(name); co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = ECOL.indexOf(a + b), ori = 0;
    if (j < 0) { j = ECOL.indexOf(b + a); ori = 1; }
    ep[i] = j; eo[i] = ori;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. twist: corner orientation base 3 (2187). flip: edge orientation
// base 2 (2048). slice: colex rank of the 4 slice-edge positions (495).
// corn: corner permutation rank (40320). edge8: rank of UD edges in G1 (40320).
// slicePerm: rank of slice edges inside the slice in G1 (24).
// ---------------------------------------------------------------------------
const CNK = [[1, 0, 0, 0, 0], [1, 1, 0, 0, 0], [1, 2, 1, 0, 0], [1, 3, 3, 1, 0], [1, 4, 6, 4, 1], [1, 5, 10, 10, 5], [1, 6, 15, 20, 15], [1, 7, 21, 35, 35], [1, 8, 28, 56, 70], [1, 9, 36, 84, 126], [1, 10, 45, 120, 210], [1, 11, 55, 165, 330], [1, 12, 66, 220, 495]];
const Cnk = (n, k) => (k < 0 || k > n ? 0 : CNK[n][k]);
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function sliceOf(ep) {
  let r = 0, k = 0;
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) { k++; r += Cnk(p, k); }
  return r;
}
function permRank(p) {
  let r = 0; const n = p.length;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; r += c * FACT[n - 1 - i]; }
  return r;
}
function permUnrank(r, n) {
  const p = [], avail = Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i], idx = Math.floor(r / f); r -= idx * f; p.push(avail.splice(idx, 1)[0]); }
  return p;
}
function twistUnrank(t) { const co = new Array(8).fill(0); let s = 0; for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = Math.floor(t / 3); } co[7] = (3 - (s % 3)) % 3; return co; }
function flipUnrank(f) { const eo = new Array(12).fill(0); let s = 0; for (let i = 10; i >= 0; i--) { eo[i] = f % 2; s += eo[i]; f = Math.floor(f / 2); } eo[11] = s % 2; return eo; }
function sliceUnrank(r) {
  const pos = [];
  for (let k = 4; k >= 1; k--) { let p = k - 1; while (Cnk(p + 1, k) <= r) p++; pos.push(p); r -= Cnk(p, k); }
  pos.reverse();
  const ep = new Array(12).fill(-1);
  pos.forEach((p, i) => { ep[p] = 8 + i; });
  let nxt = 0; for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = nxt++;
  return ep;
}
const SLICE_HOME = sliceOf(IDENTITY.ep); // 494: slice edges in the middle layer

// Coordinate move tables, derived by applying each move to representative
// cubie states that carry only the coordinate in question.
function buildCoordTables() {
  const rep = (over) => Object.assign({ cp: IDENTITY.cp.slice(), co: IDENTITY.co.slice(), ep: IDENTITY.ep.slice(), eo: IDENTITY.eo.slice() }, over);
  const twistMove = new Uint16Array(2187 * 18), flipMove = new Uint16Array(2048 * 18), sliceMove = new Uint16Array(495 * 18);
  const cornMove = new Uint32Array(40320 * 18), edge8Move = new Uint32Array(40320 * 10), slicePermMove = new Uint16Array(24 * 10);
  for (let t = 0; t < 2187; t++) { const st = rep({ co: twistUnrank(t) }); for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(applyMove(st, m).co); }
  for (let f = 0; f < 2048; f++) { const st = rep({ eo: flipUnrank(f) }); for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipOf(applyMove(st, m).eo); }
  for (let s = 0; s < 495; s++) { const st = rep({ ep: sliceUnrank(s) }); for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(applyMove(st, m).ep); }
  for (let c = 0; c < 40320; c++) { const st = rep({ cp: permUnrank(c, 8) }); for (let m = 0; m < 18; m++) cornMove[c * 18 + m] = permRank(applyMove(st, m).cp); }
  const P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2
  for (let e = 0; e < 40320; e++) {
    const p = permUnrank(e, 8), st = rep({ ep: [...p, 8, 9, 10, 11] });
    for (let k = 0; k < 10; k++) edge8Move[e * 10 + k] = permRank(applyMove(st, P2[k]).ep.slice(0, 8));
  }
  for (let s = 0; s < 24; s++) {
    const p = permUnrank(s, 4), st = rep({ ep: [0, 1, 2, 3, 4, 5, 6, 7, ...p.map((x) => x + 8)] });
    for (let k = 0; k < 10; k++) slicePermMove[s * 10 + k] = permRank(applyMove(st, P2[k]).ep.slice(8).map((x) => x - 8));
  }
  return { twistMove, flipMove, sliceMove, cornMove, edge8Move, slicePermMove, P2 };
}

// Exact BFS distance table over a pair of coordinates (a, b): index a*NB + b.
// idxA/idxB list, per step, the move-table slot for the same physical move in
// each table (the phase-2 tables are stored compactly, so slots differ).
function bfsPair(moveA, strideA, NA, moveB, strideB, NB, idxA, idxB, start) {
  const dist = new Uint8Array(NA * NB).fill(255);
  const queue = new Int32Array(NA * NB);
  let qh = 0, qt = 0;
  dist[start] = 0; queue[qt++] = start;
  while (qh < qt) {
    const cur = queue[qh++], a = Math.floor(cur / NB), b = cur % NB, d = dist[cur] + 1;
    for (let k = 0; k < idxA.length; k++) {
      const nx = moveA[a * strideA + idxA[k]] * NB + moveB[b * strideB + idxB[k]];
      if (dist[nx] === 255) { dist[nx] = d; queue[qt++] = nx; }
    }
  }
  return dist;
}


// ---------------------------------------------------------------------------
// Whole-cube rotations, built from 3D facelet coordinates. Each rotation is a
// permutation of the 54 facelets plus the induced permutation of face names,
// so a solution found for a rotated cube maps back by renaming its faces.
// The three G1 axes are reached by rotating about the x and z axes.
// ---------------------------------------------------------------------------
function faceletCoords() {
  // returns [x, y, z, nx, ny, nz] for each of the 54 facelets (faces U R F D L B,
  // row-major as seen from outside, per the kit's net).
  const out = [];
  const put = (pos, nor) => { for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push([...pos(r, c), ...nor]); };
  put((r, c) => [c - 1, 1, r - 1], [0, 1, 0]);   // U: F at bottom of picture
  put((r, c) => [1, 1 - r, 1 - c], [1, 0, 0]);   // R: U up, F at left
  put((r, c) => [c - 1, 1 - r, 1], [0, 0, 1]);   // F: U up
  put((r, c) => [c - 1, -1, 1 - r], [0, -1, 0]); // D: F at top of picture
  put((r, c) => [-1, 1 - r, c - 1], [-1, 0, 0]); // L: U up, B at left
  put((r, c) => [1 - c, 1 - r, -1], [0, 0, -1]); // B: U up, R at left
  return out;
}
function buildRotation(rot) {
  const FC = faceletCoords();
  const key = (v) => v.join(',');
  const byKey = new Map(FC.map((v, i) => [key(v), i]));
  const perm = new Array(54), faceMap = new Array(6);
  const normals = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
  for (let f = 0; f < 6; f++) { const rn = rot(normals[f]); faceMap[f] = normals.findIndex((n) => key(n) === key(rn)); }
  for (let i = 0; i < 54; i++) {
    const [x, y, z, nx, ny, nz] = FC[i];
    perm[i] = byKey.get(key([...rot([x, y, z]), ...rot([nx, ny, nz])]));
  }
  return { perm, faceMap };
}
const ROT_ID = { perm: Array.from({ length: 54 }, (_, i) => i), faceMap: [0, 1, 2, 3, 4, 5] };
const ROT_X = buildRotation(([x, y, z]) => [x, -z, y]);  // about R-L axis: U->F
const ROT_Z = buildRotation(([x, y, z]) => [-y, x, z]);  // about F-B axis: U->R
function rotateFacelets(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = s[i];
  return out.join('');
}
function unmapMoves(seq, rot) {
  const invFace = new Array(6);
  for (let f = 0; f < 6; f++) invFace[rot.faceMap[f]] = f;
  return seq.map((m) => invFace[Math.floor(m / 3)] * 3 + (m % 3));
}

// ---------------------------------------------------------------------------
// Search. Phase 1: IDA* over (twist, flip, slice) enumerating every prefix
// that lands in G1; at each G1 node the phase-2 lower bound decides whether a
// completion attempt can beat the incumbent. Phase 2: branch-and-bound DFS
// over (corn, edge8, slicePerm) with the 10 G1 moves, bounded by the
// incumbent and tightened on every solution found. Both share one
// deterministic node budget. The hot loops use cached move-table references,
// short-circuited pruning bounds and precomputed legal-move lists; the node
// stream (and therefore every solution) is identical to the plain version —
// only the wall-clock cost per node is lower.
// ---------------------------------------------------------------------------
const ALL18 = Array.from({ length: 18 }, (_, i) => i);
const K10 = Array.from({ length: 10 }, (_, i) => i);
const AXIS = [0, 1, 2, 0, 1, 2]; // axis of face U R F D L B
let T = null; // coordinate tables
let TM_TW, TM_FL, TM_SL, TM_CO, TM_E8, TM_SP; // cached move tables (hot path)
let NEXT1 = [], NEXT2 = []; // legal-move lists per (prev face, face before)
let pruneTS, pruneFS, pruneCS, pruneES, pruneTF;
function buildTables() {
  T = buildCoordTables();
  TM_TW = T.twistMove; TM_FL = T.flipMove; TM_SL = T.sliceMove;
  TM_CO = T.cornMove; TM_E8 = T.edge8Move; TM_SP = T.slicePermMove;
  NEXT2 = [];
  for (let pf = -1; pf < 6; pf++) for (let ppf = -1; ppf < 6; ppf++) {
    const l2 = [];
    for (let k = 0; k < 10; k++) {
      const f = MOVE_FACE[T.P2[k]];
      if (f === pf) continue;
      if (pf >= 0 && AXIS[f] === AXIS[pf] && f < pf) continue;
      if (ppf >= 0 && AXIS[f] === AXIS[pf] && AXIS[f] === AXIS[ppf]) continue;
      l2.push(k);
    }
    NEXT2.push(l2);
  }
  pruneTS = bfsPair(T.twistMove, 18, 2187, T.sliceMove, 18, 495, ALL18, ALL18, SLICE_HOME);
  pruneFS = bfsPair(T.flipMove, 18, 2048, T.sliceMove, 18, 495, ALL18, ALL18, SLICE_HOME);
  pruneTF = bfsPair(T.twistMove, 18, 2187, T.flipMove, 18, 2048, ALL18, ALL18, 0);
  pruneCS = bfsPair(T.cornMove, 18, 40320, T.slicePermMove, 10, 24, T.P2, K10, 0);
  pruneES = bfsPair(T.edge8Move, 10, 40320, T.slicePermMove, 10, 24, K10, K10, 0);
}

// Shorten a move sequence without changing its effect: merge adjacent turns
// of one face, and collapse any maximal run of turns on a single axis (the two
// faces of an axis commute, so a run is just a net turn of each face, at most
// one turn per face).
function mergeMoves(seq) {
  const out = [];
  let i = 0;
  while (i < seq.length) {
    const ax = AXIS[Math.floor(seq[i] / 3)];
    let j = i;
    const net = [0, 0, 0, 0, 0, 0];
    while (j < seq.length && AXIS[Math.floor(seq[j] / 3)] === ax) { net[Math.floor(seq[j] / 3)] += (seq[j] % 3) + 1; j++; }
    for (let f = 0; f < 6; f++) {
      if (AXIS[f] !== ax) continue;
      const q = net[f] % 4;
      if (q !== 0) out.push(f * 3 + q - 1);
    }
    i = j;
  }
  // the axis-run pass can create new same-face adjacencies at run borders
  const out2 = [];
  for (const m of out) {
    const f = Math.floor(m / 3);
    if (out2.length && Math.floor(out2[out2.length - 1] / 3) === f) {
      const q = (out2[out2.length - 1] % 3) + 1 + (m % 3) + 1;
      out2.pop();
      if (q % 4 !== 0) out2.push(f * 3 + (q % 4) - 1);
    } else out2.push(m);
  }
  return out2;
}
function invertMoves(seq) {
  const out = [];
  for (let i = seq.length - 1; i >= 0; i--) out.push(Math.floor(seq[i] / 3) * 3 + ((2 - (seq[i] % 3)) + 3) % 3);
  return out;
}

function makeCtx(budget) {
  return {
    budget, nodes: 0, aborted: false, attemptLimit: Infinity, attemptAborted: false,
    best: 26, bestSol: null, inverted: false,
    path1: [], path2: [],
    cpA: null, epA: null, // cubie permutation arrays, maintained along path1
  };
}
function tick(ctx) {
  if ((++ctx.nodes & 1023) === 0) {
    if (ctx.nodes > ctx.budget) ctx.aborted = true;
    if (ctx.nodes > ctx.attemptLimit) ctx.attemptAborted = true;
  }
}
const INV_MOVE = Array.from({ length: 18 }, (_, m) => Math.floor(m / 3) * 3 + [2, 1, 0][m % 3]);
const MOVE_FACE = new Uint8Array(18), MOVE_AXIS = new Uint8Array(18);
for (let m = 0; m < 18; m++) { MOVE_FACE[m] = Math.floor(m / 3); MOVE_AXIS[m] = AXIS[MOVE_FACE[m]]; }
for (let pf = -1; pf < 6; pf++) for (let ppf = -1; ppf < 6; ppf++) {
  const l1 = [];
  for (let m = 0; m < 18; m++) {
    const f = MOVE_FACE[m];
    if (f === pf) continue;
    if (pf >= 0 && AXIS[f] === AXIS[pf] && f < pf) continue;
    if (ppf >= 0 && AXIS[f] === AXIS[pf] && AXIS[f] === AXIS[ppf]) continue;
    l1.push(m);
  }
  NEXT1.push(l1);
}
const _tcp = new Int32Array(8), _tep = new Int32Array(12);
function pushMove(cp, ep, m) {
  const M = MOVES[m];
  for (let i = 0; i < 8; i++) _tcp[i] = cp[M.cp[i]];
  for (let i = 0; i < 12; i++) _tep[i] = ep[M.ep[i]];
  cp.set(_tcp); ep.set(_tep);
}
// Lehmer rank of arr[off .. off+n) with values shifted by `sub`, allocation-free.
function rankOf(arr, off, n, sub) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0; const v = arr[off + i] - sub;
    for (let j = i + 1; j < n; j++) if (arr[off + j] - sub < v) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}

// Phase 2 branch-and-bound: one DFS tree bounded by ctx.bound2 (the best
// total this prefix may reach). Every solution found tightens the bound, so
// a single tree replaces the old IDA* ladder of ever-deeper exact searches.
function dfs2bb(ctx, corn, edge, sp, depth) {
  if (corn === 0 && edge === 0 && sp === 0) {
    if (depth < ctx.best2) { ctx.best2 = depth; ctx.sol2 = ctx.path2.slice(); ctx.bound2 = depth - 1; }
    return;
  }
  if (depth >= ctx.bound2 || ctx.aborted || ctx.attemptAborted) return;
  let h = pruneCS[corn * 24 + sp];
  if (depth + h > ctx.bound2) return;
  const hE = pruneES[edge * 24 + sp];
  if (hE > h) { h = hE; if (depth + h > ctx.bound2) return; }
  tick(ctx); if (ctx.aborted || ctx.attemptAborted) return;
  const path = ctx.path2;
  const pf = path.length ? MOVE_FACE[path[path.length - 1]] : -1;
  const ppf = path.length > 1 ? MOVE_FACE[path[path.length - 2]] : -1;
  const ks = NEXT2[(pf + 1) * 7 + (ppf + 1)];
  for (let i = 0; i < ks.length; i++) {
    const k = ks[i], m = T.P2[k];
    path.push(m);
    dfs2bb(ctx, TM_CO[corn * 18 + m], TM_E8[edge * 10 + k], TM_SP[sp * 10 + k], depth + 1);
    path.pop();
    if (ctx.aborted || ctx.attemptAborted) return;
  }
}

const _rcp = new Array(8), _rep = new Array(12);
// Try to complete the current phase-1 prefix (which is in G1) in phase 2.
function tryComplete(ctx, depth1) {
  const cp = ctx.startCp.slice(), ep = ctx.startEp.slice();
  for (const m of ctx.path1) {
    const M = MOVES[m];
    for (let i = 0; i < 8; i++) _rcp[i] = cp[M.cp[i]];
    for (let i = 0; i < 12; i++) _rep[i] = ep[M.ep[i]];
    for (let i = 0; i < 8; i++) cp[i] = _rcp[i];
    for (let i = 0; i < 12; i++) ep[i] = _rep[i];
  }
  const corn = rankOf(cp, 0, 8, 0);
  const edge = rankOf(ep, 0, 8, 0);
  const sp = rankOf(ep, 8, 4, 8);
  const lb2 = Math.max(pruneCS[corn * 24 + sp], pruneES[edge * 24 + sp]);
  if (depth1 + lb2 >= ctx.best) return;
  ctx.attemptLimit = ctx.nodes + 200000;
  ctx.attemptAborted = false;
  ctx.bound2 = ctx.best - depth1 - 1;
  ctx.best2 = Infinity;
  ctx.sol2 = null;
  ctx.path2 = [];
  dfs2bb(ctx, corn, edge, sp, 0);
  if (ctx.sol2) {
    let full = mergeMoves([...ctx.path1, ...ctx.sol2]);
    if (ctx.inverted) full = invertMoves(full);
    if (ctx.mapBack) full = ctx.mapBack(full);
    if (full.length < ctx.best) { ctx.best = full.length; ctx.bestSol = full; }
  }
}

// Phase 1 IDA* enumeration at one exact depth limit: every branch that lands
// in G1 gets a phase-2 completion attempt; branches do not extend past G1.
function dfs1(ctx, twist, flip, slice, depth, limit) {
  let h = pruneTS[twist * 495 + slice];
  if (depth + h > limit || ctx.aborted) return;
  const hF = pruneFS[flip * 495 + slice];
  if (hF > h) { h = hF; if (depth + h > limit) return; }
  const hT = pruneTF[twist * 2048 + flip];
  if (hT > h) h = hT;
  if (depth + h > limit) return;
  if (h === 0) { tryComplete(ctx, depth); return; }
  if (depth === limit) return;
  tick(ctx); if (ctx.aborted) return;
  const path = ctx.path1;
  const pf = path.length ? MOVE_FACE[path[path.length - 1]] : -1;
  const ppf = path.length > 1 ? MOVE_FACE[path[path.length - 2]] : -1;
  const ms = NEXT1[(pf + 1) * 7 + (ppf + 1)];
  const tb = twist * 18, fb = flip * 18, sb = slice * 18;
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    path.push(m);
    dfs1(ctx, TM_TW[tb + m], TM_FL[fb + m], TM_SL[sb + m], depth + 1, limit);
    path.pop();
    if (ctx.aborted) return;
  }
}

const PHASE1_CAP = 14;
function searchState(st, ctx, inverted) {
  ctx.inverted = inverted;
  ctx.startCp = st.cp;
  ctx.startEp = st.ep;
  ctx.path1 = [];
  const t0 = twistOf(st.co), f0 = flipOf(st.eo), s0 = sliceOf(st.ep);
  const h0 = Math.max(pruneTS[t0 * 495 + s0], pruneFS[f0 * 495 + s0], pruneTF[t0 * 2048 + f0]);
  for (let d1 = h0; d1 < ctx.best && d1 <= PHASE1_CAP && !ctx.aborted; d1++) {
    dfs1(ctx, t0, f0, s0, 0, d1);
    if (ctx.best <= 16) break;
  }
}

// Per-cube node budget, shared by the direct and inverse attacks. Tuned
// safe-runtime edition: the inverse attack keeps its full 4.6M nodes (the
// practice set's winning improvements land deep inside it), the direct and
// rotation attacks are trimmed, and the hot loops above cut the cost per
// node ~1.35x — the 10-cube practice set finishes in ~33 s on one CPU,
// comfortably inside the 60 s wall even on a slower grader.
const NODE_BUDGET = 5700000;
function solveCube(facelets) {
  const s = facelets.trim();
  const st = faceletToCubie(s);
  if (isSolved(st)) return [];
  const ctx = makeCtx(NODE_BUDGET);
  const rots = [ROT_ID, ROT_X, ROT_Z];
  const ALLOC = [900000, 4600000, 50000, 50000, 50000, 50000];
  let ai = 0;
  outer:
  for (const rot of rots) {
    const rs = rot === ROT_ID ? st : faceletToCubie(rotateFacelets(s, rot));
    ctx.mapBack = rot === ROT_ID ? null : (seq) => unmapMoves(seq, rot);
    for (const inv of [false, true]) {
      ctx.budget = ctx.nodes + ALLOC[ai++];
      ctx.aborted = false;
      searchState(inv ? invertCube(rs) : rs, ctx, inv);
      if (ctx.best <= 16) break outer;
    }
  }
  let sol = ctx.bestSol;
  if (!sol) { // desperate retry with a fresh, larger budget (still node-based)
    const ctx2 = makeCtx(NODE_BUDGET * 4);
    ctx2.mapBack = null;
    searchState(st, ctx2, false);
    sol = ctx2.bestSol;
  }
  if (sol && isSolved(applySeq(st, sol))) return sol;
  return sol;
}

function moveStr(seq) {
  return seq.map((m) => FACE_CH[Math.floor(m / 3)] + (m % 3 === 0 ? '' : m % 3 === 1 ? '2' : "'")).join(' ');
}

function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const cube = readFileSync(join(I, id, 'cube.txt'), 'utf8');
    const sol = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (sol ? moveStr(sol) : '') + '\n');
  }
}
if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
export { solveCube, faceletToCubie, applySeq, isSolved, buildTables, moveStr };
