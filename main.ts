// Rubik's Cube near-optimal solver: Symmetry-reduced exact Phase-1 FlipSliceTwist
// (16-fold D4h symmetry, 140.9M states packed into 2-bit mod-3 + 1-bit depth bitsets),
// exact 8-Corner pruning (CornerPerm x Twist, 6.05M sym-states), and Sliding G1 Window
// search (left-shifts r=0..6 across all 3 axes in both directions, ordered by total
// non-G1 budget S = r + d1) with two-pass deterministic global work-budget scheduling.
// Written from scratch for rubiks-cube-solver-01-run-20261206.
// Reads /input/<id>/cube.txt (54-letter Kociemba facelet strings, faces U R F D L B),
// writes /output/<id>/solution.txt (moves separated by blanks, half-turn metric).
// Fully deterministic: no clock reads, no randomness; truncated strictly by work counts.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
const FACES = 'URFDLB';
const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'",
];
const INV_MOVE = [2, 1, 0, 5, 4, 3, 8, 7, 6, 11, 10, 9, 14, 13, 12, 17, 16, 15];

const BCP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BCO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BEP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BEO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

type Cubie = { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array };

function mulCubie(a: Cubie, b: Cubie): Cubie {
  const cp = new Int8Array(8);
  const co = new Int8Array(8);
  const ep = new Int8Array(12);
  const eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    const ao = a.co[b.cp[i]];
    const bo = b.co[i];
    if (ao < 3 && bo < 3) co[i] = (ao + bo) % 3;
    else if (ao < 3 && bo >= 3) co[i] = ((ao + bo - 3) % 3) + 3;
    else if (ao >= 3 && bo < 3) co[i] = ((ao - 3 - bo + 3) % 3) + 3;
    else co[i] = (ao - 3 - (bo - 3) + 3) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = a.eo[b.ep[i]] ^ b.eo[i];
  }
  return { cp, co, ep, eo };
}

function invCubie(a: Cubie): Cubie {
  const cp = new Int8Array(8);
  const co = new Int8Array(8);
  const ep = new Int8Array(12);
  const eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) {
    const c = a.cp[i];
    cp[c] = i;
    const o = a.co[i];
    co[c] = o < 3 ? (3 - o) % 3 : o;
  }
  for (let i = 0; i < 12; i++) {
    ep[a.ep[i]] = i;
    eo[a.ep[i]] = a.eo[i];
  }
  return { cp, co, ep, eo };
}

function cubieEq(a: Cubie, b: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (a.cp[i] !== b.cp[i] || a.co[i] !== b.co[i]) return false;
  for (let i = 0; i < 12; i++) if (a.ep[i] !== b.ep[i] || a.eo[i] !== b.eo[i]) return false;
  return true;
}

function isSolvedCubie(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

const SOLVED: Cubie = {
  cp: new Int8Array([0, 1, 2, 3, 4, 5, 6, 7]),
  co: new Int8Array(8),
  ep: new Int8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
  eo: new Int8Array(12),
};

const MOVES: Cubie[] = [];
for (let f = 0; f < 6; f++) {
  const q: Cubie = {
    cp: new Int8Array(BCP[f]),
    co: new Int8Array(BCO[f]),
    ep: new Int8Array(BEP[f]),
    eo: new Int8Array(BEO[f]),
  };
  let cur = SOLVED;
  for (let p = 0; p < 3; p++) {
    cur = mulCubie(cur, q);
    MOVES.push(cur);
  }
}
const MOV_CP = MOVES.map((x) => x.cp);
const MOV_CO = MOVES.map((x) => x.co);
const MOV_EP = MOVES.map((x) => x.ep);
const MOV_EO = MOVES.map((x) => x.eo);
const MOV_EP_SLICE = MOV_EP.map((ep) => Uint8Array.from(ep, (v) => (v >= 8 ? 1 : 0)));

// ------------------------------------------------------- facelet <-> cubie
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Int8Array(8);
  const co = new Int8Array(8);
  const ep = new Int8Array(12);
  const eo = new Int8Array(12);
  let seenC = 0;
  let seenE = 0;
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const str =
      s[CORNER_FACELET[i][ori]] +
      s[CORNER_FACELET[i][(ori + 1) % 3]] +
      s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COLOR[k] === str) { j = k; break; }
    if (j < 0 || (seenC & (1 << j))) return null;
    seenC |= 1 << j;
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k] === a + b) { j = k; break; }
    if (j < 0) {
      for (let k = 0; k < 12; k++) if (EDGE_COLOR[k] === b + a) { j = k; break; }
      o = 1;
    }
    if (j < 0 || (seenE & (1 << j))) return null;
    seenE |= 1 << j;
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function cubieToFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let f = 0; f < 6; f++) out[f * 9 + 4] = FACES[f];
  for (let i = 0; i < 8; i++) {
    const col = CORNER_COLOR[c.cp[i]];
    const o = c.co[i];
    for (let k = 0; k < 3; k++) out[CORNER_FACELET[i][(o + k) % 3]] = col[k];
  }
  for (let i = 0; i < 12; i++) {
    const col = EDGE_COLOR[c.ep[i]];
    const o = c.eo[i];
    out[EDGE_FACELET[i][o]] = col[0];
    out[EDGE_FACELET[i][o ^ 1]] = col[1];
  }
  return out.join('');
}

function verifySolution(cube: Cubie, moves: number[]): boolean {
  let cur = cube;
  for (let i = 0; i < moves.length; i++) cur = mulCubie(cur, MOVES[moves[i]]);
  return isSolvedCubie(cur);
}

// --------------------------------------------------- 3-axis 120-deg rotations
const FACE_BASIS = [
  [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0, -1], [0, -1, 0]],
  [[0, 0, 1], [1, 0, 0], [0, -1, 0]],
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
  [[-1, 0, 0], [0, 0, 1], [0, -1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, -1, 0]],
];

function buildAxisRotation(steps: number): { rotFacelets: (s: string) => string; moveBack: Uint8Array } {
  const rotVec = (v: number[]): number[] => (steps === 1 ? [v[1], v[2], v[0]] : [v[2], v[0], v[1]]);
  const posKey = (n: number[], p: number[]): string => `${n[0]},${n[1]},${n[2]}|${p[0]},${p[1]},${p[2]}`;
  const keyToIdx = new Map<string, number>();
  const idxInfo: [number[], number[]][] = [];
  for (let f = 0; f < 6; f++) {
    const [n, ri, dn] = FACE_BASIS[f];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const dr = r - 1;
        const dc = c - 1;
        const p = [
          n[0] * 2 + ri[0] * dc + dn[0] * dr,
          n[1] * 2 + ri[1] * dc + dn[1] * dr,
          n[2] * 2 + ri[2] * dc + dn[2] * dr,
        ];
        keyToIdx.set(posKey(n, p), f * 9 + r * 3 + c);
        idxInfo.push([n, p]);
      }
    }
  }
  const faceMap = new Int8Array(6);
  const colorMap = new Array<string>(6);
  for (let f = 0; f < 6; f++) {
    const rn = rotVec(FACE_BASIS[f][0]);
    for (let f2 = 0; f2 < 6; f2++) {
      if (FACE_BASIS[f2][0][0] === rn[0] && FACE_BASIS[f2][0][1] === rn[1] && FACE_BASIS[f2][0][2] === rn[2]) {
        faceMap[f] = f2;
        colorMap[f] = FACES[f2];
        break;
      }
    }
  }
  const perm = new Int8Array(54);
  for (let i = 0; i < 54; i++) {
    const [n, p] = idxInfo[i];
    perm[i] = keyToIdx.get(posKey(rotVec(n), rotVec(p)))!;
  }
  const invPerm = new Int8Array(54);
  for (let i = 0; i < 54; i++) invPerm[perm[i]] = i;
  const rotFacelets = (s: string): string => {
    const out = new Array<string>(54);
    for (let i = 0; i < 54; i++) out[i] = colorMap[FACES.indexOf(s[invPerm[i]])];
    return out.join('');
  };
  const moveBack = new Uint8Array(18);
  for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) moveBack[faceMap[f] * 3 + p] = f * 3 + p;
  return { rotFacelets, moveBack };
}

const AXIS1 = buildAxisRotation(1);
const AXIS2 = buildAxisRotation(2);
const AXIS_ROT_FACELETS = [(s: string): string => s, AXIS1.rotFacelets, AXIS2.rotFacelets];
const AXIS_MOVE_BACK = [
  Uint8Array.from({ length: 18 }, (_, i) => i),
  AXIS1.moveBack,
  AXIS2.moveBack,
];

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: Int32Array[] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Int32Array(5));
  CNK[n][0] = 1;
  for (let k = 1; k <= Math.min(n, 4); k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const SLICE_COMB_SOLVED = 494;
const MASK_TO_INVSC = new Uint16Array(4096);
for (let mask = 0; mask < 4096; mask++) {
  let k = 0;
  let comb = 0;
  for (let i = 0; i < 12; i++) if (mask & (1 << i)) { k++; if (k <= 4) comb += CNK[i][k]; }
  if (k === 4) MASK_TO_INVSC[mask] = 494 - comb;
}
const MOD3_6 = new Uint8Array([0, 1, 2, 0, 1, 2]);

function twistOf(co: Int8Array): number {
  return co[0] + co[1] * 3 + co[2] * 9 + co[3] * 27 + co[4] * 81 + co[5] * 243 + co[6] * 729;
}
function twistToCo(t: number, co: Int8Array): void {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo: Int8Array): number {
  return (
    eo[0] | (eo[1] << 1) | (eo[2] << 2) | (eo[3] << 3) | (eo[4] << 4) | (eo[5] << 5) |
    (eo[6] << 6) | (eo[7] << 7) | (eo[8] << 8) | (eo[9] << 9) | (eo[10] << 10)
  );
}
function flipToEo(f: number, eo: Int8Array): void {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (f >>> i) & 1; s ^= eo[i]; }
  eo[11] = s;
}
function sliceCombOf(ep: Int8Array): number {
  let k = 0;
  let comb = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { k++; comb += CNK[i][k]; }
  return comb;
}
function sliceCombToEp(sc: number, ep: Int8Array): void {
  let rem = sc;
  ep.fill(-1);
  let e = 11;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= rem) p++;
    ep[p] = e--;
    rem -= CNK[p][k];
  }
  let u = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = u++;
}
function sliceFullOf(ep: Int8Array): number {
  let k = 0; let comb = 0;
  let p0 = 0; let p1 = 0; let p2 = 0; let p3 = 0;
  for (let i = 0; i < 12; i++) {
    const v = ep[i];
    if (v >= 8) {
      k++; comb += CNK[i][k];
      if (k === 1) p0 = v; else if (k === 2) p1 = v; else if (k === 3) p2 = v; else p3 = v;
    }
  }
  let l0 = 0; let l1 = 0; let l2 = 0;
  if (p1 < p0) l0++; if (p2 < p0) l0++; if (p3 < p0) l0++;
  if (p2 < p1) l1++; if (p3 < p1) l1++;
  if (p3 < p2) l2 = 1;
  return comb * 24 + l0 * 6 + l1 * 2 + l2;
}
function sliceFullToEp(s: number, ep: Int8Array): void {
  let rem = (s / 24) | 0;
  const perm = s - rem * 24;
  ep.fill(-1);
  const pos = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= rem) p++;
    pos[k - 1] = p;
    rem -= CNK[p][k];
  }
  const l0 = (perm / 6) | 0; const r = perm - l0 * 6;
  const l1 = (r / 2) | 0; const l2 = r - l1 * 2;
  const av = [0, 1, 2, 3];
  ep[pos[0]] = av.splice(l0, 1)[0] + 8;
  ep[pos[1]] = av.splice(l1, 1)[0] + 8;
  ep[pos[2]] = av.splice(l2, 1)[0] + 8;
  ep[pos[3]] = av[0] + 8;
  let u = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = u++;
}
function cornerPermOf(cp: Int8Array): number {
  let p = 0;
  for (let i = 0; i < 7; i++) {
    let c = 0; const ci = cp[i];
    for (let j = i + 1; j < 8; j++) if (cp[j] < ci) c++;
    p += c * FACT[7 - i];
  }
  return p;
}
function cornerPermToCp(p: number, cp: Int8Array): void {
  let mask = 0xff;
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    let d = (p / f) | 0; p -= d * f;
    for (let v = 0; v < 8; v++) {
      if (mask & (1 << v)) { if (d === 0) { cp[i] = v; mask ^= 1 << v; break; } d--; }
    }
  }
}
function edgePermUDOf(ep: Int8Array): number {
  let p = 0;
  for (let i = 0; i < 7; i++) {
    let c = 0; const ei = ep[i];
    for (let j = i + 1; j < 8; j++) if (ep[j] < ei) c++;
    p += c * FACT[7 - i];
  }
  return p;
}
function edgePermUDToEp(p: number, ep: Int8Array): void {
  let mask = 0xff;
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    let d = (p / f) | 0; p -= d * f;
    for (let v = 0; v < 8; v++) {
      if (mask & (1 << v)) { if (d === 0) { ep[i] = v; mask ^= 1 << v; break; } d--; }
    }
  }
  ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
}
function slicePermOf(ep: Int8Array): number {
  const a0 = ep[8] - 8; const a1 = ep[9] - 8; const a2 = ep[10] - 8; const a3 = ep[11] - 8;
  let l0 = 0; let l1 = 0; let l2 = 0;
  if (a1 < a0) l0++; if (a2 < a0) l0++; if (a3 < a0) l0++;
  if (a2 < a1) l1++; if (a3 < a1) l1++;
  if (a3 < a2) l2 = 1;
  return l0 * 6 + l1 * 2 + l2;
}
function slicePermToEp(p: number, ep: Int8Array): void {
  for (let i = 0; i < 8; i++) ep[i] = i;
  const l0 = (p / 6) | 0; const r = p % 6;
  const l1 = (r / 2) | 0; const l2 = r % 2;
  const av = [0, 1, 2, 3];
  ep[8] = av.splice(l0, 1)[0] + 8;
  ep[9] = av.splice(l1, 1)[0] + 8;
  ep[10] = av.splice(l2, 1)[0] + 8;
  ep[11] = av[0] + 8;
}

// -------------------------------------------------- D4h symmetry & tables
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const IN_G1 = new Uint8Array(18);
for (const m of G1_MOVES) IN_G1[m] = 1;
const NON_G1_MOVES = new Uint8Array([3, 5, 6, 8, 12, 14, 15, 17]);
const MOVE_FACE = new Uint8Array(18);
for (let m = 0; m < 18; m++) MOVE_FACE[m] = (m / 3) | 0;

const NEXT1: Uint8Array[] = [];
const NEXT2: Uint8Array[] = [];
const PREV1: Uint8Array[] = [];
const PREV_NON_G1: Uint8Array[] = [];
for (let last = 0; last <= 6; last++) {
  const n1: number[] = [];
  for (let f = 0; f < 6; f++) {
    if (last !== 6 && (f === last || f === last - 3)) continue;
    for (let p = 0; p < 3; p++) n1.push(f * 3 + p);
  }
  NEXT1.push(new Uint8Array(n1));

  const n2: number[] = [];
  for (let g = 0; g < 10; g++) {
    const f = MOVE_FACE[G1_MOVES[g]];
    if (last !== 6 && (f === last || f === last - 3)) continue;
    n2.push(g);
  }
  NEXT2.push(new Uint8Array(n2));

  const p1: number[] = [];
  for (let f = 0; f < 6; f++) {
    if (last !== 6 && (f === last || f === last + 3)) continue;
    for (let p = 0; p < 3; p++) p1.push(f * 3 + p);
  }
  PREV1.push(new Uint8Array(p1));

  const pn: number[] = [];
  for (let i = 0; i < NON_G1_MOVES.length; i++) {
    const m = NON_G1_MOVES[i];
    const f = MOVE_FACE[m];
    if (last !== 6 && (f === last || f === last + 3)) continue;
    pn.push(m);
  }
  PREV_NON_G1.push(new Uint8Array(pn));
}

let SYM_MULT: Uint8Array;
let MOVE_CONJ: Uint8Array;
let TWM: Uint16Array;
let TWIST_CONJ: Uint16Array;
let FS_RAW_TO_SYM: Int32Array;
let FSM: Int32Array;
let CPM18: Uint16Array;
let SLM18: Uint16Array;
let CP_RAW_TO_SYM: Int32Array;
let CORNER_PRUN: Uint8Array;
let CPM2: Uint16Array;
let EPM2: Uint16Array;
let SPM2: Uint8Array;
let CSLICE: Uint8Array;
let ESLICE: Uint8Array;
let FST2: Uint32Array;
let FST_LE7: Uint32Array;
let FST_LE8: Uint32Array;
let FST_LE9: Uint32Array;
const NEXT_H = new Uint8Array(64);

function buildTables(): void {
  const S_F2: Cubie = {
    cp: new Int8Array([5, 4, 7, 6, 1, 0, 3, 2]),
    co: new Int8Array(8),
    ep: new Int8Array([6, 5, 4, 7, 2, 1, 0, 3, 9, 8, 11, 10]),
    eo: new Int8Array(12),
  };
  const S_U4: Cubie = {
    cp: new Int8Array([3, 0, 1, 2, 7, 4, 5, 6]),
    co: new Int8Array(8),
    ep: new Int8Array([3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10]),
    eo: new Int8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]),
  };
  const S_LR2: Cubie = {
    cp: new Int8Array([1, 0, 3, 2, 5, 4, 7, 6]),
    co: new Int8Array([3, 3, 3, 3, 3, 3, 3, 3]),
    ep: new Int8Array([2, 1, 0, 3, 6, 5, 4, 7, 9, 8, 11, 10]),
    eo: new Int8Array(12),
  };

  const SYM: Cubie[] = [];
  let cf = SOLVED;
  for (let f2 = 0; f2 < 2; f2++) {
    let cu = cf;
    for (let u4 = 0; u4 < 4; u4++) {
      let cl = cu;
      for (let lr2 = 0; lr2 < 2; lr2++) { SYM.push(cl); cl = mulCubie(cl, S_LR2); }
      cu = mulCubie(cu, S_U4);
    }
    cf = mulCubie(cf, S_F2);
  }
  const SYM_INV = new Uint8Array(16);
  SYM_MULT = new Uint8Array(16 * 16);
  MOVE_CONJ = new Uint8Array(16 * 18);
  for (let i = 0; i < 16; i++) {
    const inv = invCubie(SYM[i]);
    for (let j = 0; j < 16; j++) if (cubieEq(inv, SYM[j])) { SYM_INV[i] = j; break; }
    for (let j = 0; j < 16; j++) {
      const prod = mulCubie(SYM[i], SYM[j]);
      for (let t = 0; t < 16; t++) if (cubieEq(prod, SYM[t])) { SYM_MULT[i * 16 + j] = t; break; }
    }
  }
  for (let s = 0; s < 16; s++) {
    const sinv = SYM[SYM_INV[s]];
    for (let m = 0; m < 18; m++) {
      const conj = mulCubie(mulCubie(SYM[s], MOVES[m]), sinv);
      for (let m2 = 0; m2 < 18; m2++) if (cubieEq(conj, MOVES[m2])) { MOVE_CONJ[s * 18 + m] = m2; break; }
    }
  }

  TWM = new Uint16Array(2187 * 18);
  TWIST_CONJ = new Uint16Array(2187 * 16);
  {
    const co = new Int8Array(8);
    const c: Cubie = { cp: SOLVED.cp, co, ep: SOLVED.ep, eo: SOLVED.eo };
    for (let t = 0; t < 2187; t++) {
      twistToCo(t, co);
      for (let m = 0; m < 18; m++) TWM[t * 18 + m] = twistOf(mulCubie(c, MOVES[m]).co);
      for (let s = 0; s < 16; s++) TWIST_CONJ[t * 16 + s] = twistOf(mulCubie(mulCubie(SYM[s], c), SYM[SYM_INV[s]]).co);
    }
  }
  const TW_MC = new Uint16Array(18 * 16 * 2187);
  for (let m = 0; m < 18; m++) {
    for (let ds = 0; ds < 16; ds++) {
      const b = (m * 16 + ds) * 2187;
      for (let tw = 0; tw < 2187; tw++) TW_MC[b + tw] = TWIST_CONJ[TWM[tw * 18 + m] * 16 + ds];
    }
  }

  const N_RAW_FS = 2048 * 495;
  const FLM = new Uint16Array(2048 * 18);
  const SCM = new Uint16Array(495 * 18);
  const SC_CONJ = new Uint16Array(495 * 16);
  const SC_FLIP_MASK = new Uint16Array(495 * 16);
  const FLIP_PERM = new Uint16Array(2048 * 16);
  {
    const eo = new Int8Array(12);
    const ep = new Int8Array(12);
    for (let f = 0; f < 2048; f++) {
      flipToEo(f, eo);
      const c: Cubie = { cp: SOLVED.cp, co: SOLVED.co, ep: SOLVED.ep, eo };
      for (let m = 0; m < 18; m++) FLM[f * 18 + m] = flipOf(mulCubie(c, MOVES[m]).eo);
    }
    for (let sc = 0; sc < 495; sc++) {
      sliceCombToEp(sc, ep);
      const c: Cubie = { cp: SOLVED.cp, co: SOLVED.co, ep, eo: SOLVED.eo };
      for (let m = 0; m < 18; m++) SCM[sc * 18 + m] = sliceCombOf(mulCubie(c, MOVES[m]).ep);
      for (let s = 0; s < 16; s++) {
        const conj = mulCubie(mulCubie(SYM[s], c), SYM[SYM_INV[s]]);
        SC_CONJ[sc * 16 + s] = sliceCombOf(conj.ep);
        SC_FLIP_MASK[sc * 16 + s] = flipOf(conj.eo);
      }
    }
    for (let f = 0; f < 2048; f++) {
      flipToEo(f, eo);
      const c: Cubie = { cp: SOLVED.cp, co: SOLVED.co, ep: SOLVED.ep, eo };
      for (let s = 0; s < 16; s++) {
        FLIP_PERM[f * 16 + s] =
          flipOf(mulCubie(mulCubie(SYM[s], c), SYM[SYM_INV[s]]).eo) ^
          SC_FLIP_MASK[SLICE_COMB_SOLVED * 16 + s];
      }
    }
  }

  FS_RAW_TO_SYM = new Int32Array(N_RAW_FS).fill(-1);
  const FS_SYM_TO_RAW = new Int32Array(64430);
  const FS_SELF_SYM = new Uint16Array(64430);
  let nFS = 0;
  for (let r = 0; r < N_RAW_FS; r++) {
    if (FS_RAW_TO_SYM[r] !== -1) continue;
    const f = (r / 495) | 0;
    const sc = 494 - (r % 495);
    const cls = nFS++;
    FS_SYM_TO_RAW[cls] = r;
    let selfMask = 0;
    for (let s = 0; s < 16; s++) {
      const sinv = SYM_INV[s];
      const sc2 = SC_CONJ[sc * 16 + sinv];
      const f2 = FLIP_PERM[f * 16 + sinv] ^ SC_FLIP_MASK[sc * 16 + sinv];
      const r2 = f2 * 495 + (494 - sc2);
      if (r2 === r) selfMask |= 1 << s;
      if (FS_RAW_TO_SYM[r2] === -1) FS_RAW_TO_SYM[r2] = (cls << 4) | s;
    }
    FS_SELF_SYM[cls] = selfMask;
  }
  FSM = new Int32Array(nFS * 18);
  for (let cls = 0; cls < nFS; cls++) {
    const r = FS_SYM_TO_RAW[cls];
    const f = (r / 495) | 0;
    const sc = 494 - (r % 495);
    const f18 = f * 18;
    const sc18 = sc * 18;
    const base = cls * 18;
    for (let m = 0; m < 18; m++) FSM[base + m] = FS_RAW_TO_SYM[FLM[f18 + m] * 495 + (494 - SCM[sc18 + m])];
  }

  CPM18 = new Uint16Array(40320 * 18);
  SLM18 = new Uint16Array(11880 * 18);
  CP_RAW_TO_SYM = new Int32Array(40320).fill(-1);
  const CP_SYM_TO_RAW = new Uint16Array(2768);
  const CP_SELF_SYM = new Uint16Array(2768);
  let nCP = 0;
  CORNER_PRUN = new Uint8Array(2768 * 2187).fill(255);
  {
    const cp = new Int8Array(8);
    const tmp8 = new Int8Array(8);
    const ep = new Int8Array(12);
    const tmp12 = new Int8Array(12);
    const symCp = SYM.map((x) => x.cp);
    const symInvCp = Array.from({ length: 16 }, (_, s) => SYM[SYM_INV[s]].cp);
    for (let p = 0; p < 40320; p++) {
      cornerPermToCp(p, cp);
      const b = p * 18;
      for (let m = 0; m < 18; m++) {
        const mc = MOV_CP[m];
        for (let i = 0; i < 8; i++) tmp8[i] = cp[mc[i]];
        CPM18[b + m] = cornerPermOf(tmp8);
      }
      if (CP_RAW_TO_SYM[p] === -1) {
        const cls = nCP++;
        CP_SYM_TO_RAW[cls] = p;
        let selfMask = 0;
        for (let s = 0; s < 16; s++) {
          const si = symInvCp[s];
          const ss = symCp[s];
          for (let i = 0; i < 8; i++) tmp8[i] = si[cp[ss[i]]];
          const p2 = cornerPermOf(tmp8);
          if (p2 === p) selfMask |= 1 << s;
          if (CP_RAW_TO_SYM[p2] === -1) CP_RAW_TO_SYM[p2] = (cls << 4) | s;
        }
        CP_SELF_SYM[cls] = selfMask;
      }
    }
    const CPM_SYM = new Int32Array(nCP * 18);
    for (let cls = 0; cls < nCP; cls++) {
      const b = CP_SYM_TO_RAW[cls] * 18;
      const cb = cls * 18;
      for (let m = 0; m < 18; m++) CPM_SYM[cb + m] = CP_RAW_TO_SYM[CPM18[b + m]];
    }
    CORNER_PRUN[0] = 0;
    const todo = new Int16Array(2187);
    for (let d = 0; d < 11; d++) {
      const nextD = d + 1;
      if (d <= 8) {
        for (let cls = 0; cls < nCP; cls++) {
          const rowBase = cls * 2187;
          let nTw = 0;
          for (let tw = 0; tw < 2187; tw++) if (CORNER_PRUN[rowBase + tw] === d) todo[nTw++] = tw;
          if (nTw === 0) continue;
          const mBase = cls * 18;
          for (let m = 0; m < 18; m++) {
            const packed = CPM_SYM[mBase + m];
            const ncls = packed >>> 4;
            const nBase = ncls * 2187;
            const twOff = (m * 16 + (packed & 15)) * 2187;
            const sm = CP_SELF_SYM[ncls];
            if (sm === 1) {
              for (let i = 0; i < nTw; i++) {
                const idx = nBase + TW_MC[twOff + todo[i]];
                if (CORNER_PRUN[idx] === 255) CORNER_PRUN[idx] = nextD;
              }
            } else {
              for (let i = 0; i < nTw; i++) {
                const ntw = TW_MC[twOff + todo[i]];
                if (CORNER_PRUN[nBase + ntw] === 255) {
                  CORNER_PRUN[nBase + ntw] = nextD;
                  for (let ss = 1; ss < 16; ss++) {
                    if (sm & (1 << ss)) CORNER_PRUN[nBase + TWIST_CONJ[ntw * 16 + ss]] = nextD;
                  }
                }
              }
            }
          }
        }
      } else {
        for (let cls = 0; cls < nCP; cls++) {
          const rowBase = cls * 2187;
          let nTodo = 0;
          for (let tw = 0; tw < 2187; tw++) if (CORNER_PRUN[rowBase + tw] === 255) todo[nTodo++] = tw;
          if (nTodo === 0) continue;
          const mBase = cls * 18;
          for (let m = 0; m < 18 && nTodo > 0; m++) {
            const packed = CPM_SYM[mBase + m];
            const nBase = (packed >>> 4) * 2187;
            const twOff = (m * 16 + (packed & 15)) * 2187;
            for (let i = 0; i < nTodo; i++) {
              const tw = todo[i];
              if (CORNER_PRUN[nBase + TW_MC[twOff + tw]] === d) {
                CORNER_PRUN[rowBase + tw] = nextD;
                todo[i] = todo[--nTodo];
                i--;
              }
            }
          }
        }
      }
    }
    for (let s = 0; s < 11880; s++) {
      sliceFullToEp(s, ep);
      const b = s * 18;
      for (let m = 0; m < 18; m++) {
        const me = MOV_EP[m];
        for (let i = 0; i < 12; i++) tmp12[i] = ep[me[i]];
        SLM18[b + m] = sliceFullOf(tmp12);
      }
    }
  }

  CPM2 = new Uint16Array(40320 * 10);
  EPM2 = new Uint16Array(40320 * 10);
  SPM2 = new Uint8Array(24 * 10);
  CSLICE = new Uint8Array(40320 * 24).fill(255);
  ESLICE = new Uint8Array(40320 * 24).fill(255);
  {
    const ep = new Int8Array(12);
    const tmp8 = new Int8Array(8);
    const tmp12 = new Int8Array(12);
    const g1ep = G1_MOVES.map((m) => MOVES[m].ep);
    for (let c = 0; c < 40320; c++) {
      const b18 = c * 18;
      const b10 = c * 10;
      for (let g = 0; g < 10; g++) CPM2[b10 + g] = CPM18[b18 + G1_MOVES[g]];
    }
    for (let e = 0; e < 40320; e++) {
      edgePermUDToEp(e, ep);
      const b = e * 10;
      for (let g = 0; g < 10; g++) {
        const me = g1ep[g];
        for (let i = 0; i < 8; i++) tmp8[i] = ep[me[i]];
        EPM2[b + g] = edgePermUDOf(tmp8);
      }
    }
    for (let sp = 0; sp < 24; sp++) {
      slicePermToEp(sp, ep);
      const b = sp * 10;
      for (let g = 0; g < 10; g++) {
        const me = g1ep[g];
        for (let i = 8; i < 12; i++) tmp12[i] = ep[me[i]];
        SPM2[b + g] = slicePermOf(tmp12);
      }
    }
    const bfsP2 = (moveA: Uint16Array, dist: Uint8Array): void => {
      dist[0] = 0;
      const q = new Int32Array(40320 * 24);
      q[0] = 0;
      let qh = 0;
      let qt = 1;
      while (qh < qt) {
        const s = q[qh++];
        const d = dist[s] + 1;
        const a = (s / 24) | 0;
        const sp = s - a * 24;
        const bA = a * 10;
        const bS = sp * 10;
        for (let g = 0; g < 10; g++) {
          const ns = moveA[bA + g] * 24 + SPM2[bS + g];
          if (dist[ns] === 255) { dist[ns] = d; q[qt++] = ns; }
        }
      }
    };
    bfsP2(CPM2, CSLICE);
    bfsP2(EPM2, ESLICE);
  }

  // FlipSliceTwist exact 0..9 (capped at 10) -> 2-bit mod-3 (35.2 MB) + 1-bit LE7/LE8/LE9 (17.6 MB each).
  const N_FST = nFS * 2187;
  const FST = new Uint8Array(N_FST).fill(10);
  FST[0] = 0;
  {
    let hasD: Uint8Array | null = new Uint8Array(nFS);
    hasD[0] = 1;
    const todo = new Int16Array(2187);
    for (let d = 0; d <= 8; d++) {
      const nextD = d + 1;
      const nextHasD = d < 8 ? new Uint8Array(nFS) : null;
      for (let cls = 0; cls < nFS; cls++) {
        if (!hasD![cls]) continue;
        const rowBase = cls * 2187;
        let nTw = 0;
        for (let tw = 0; tw < 2187; tw++) if (FST[rowBase + tw] === d) todo[nTw++] = tw;
        if (nTw === 0) continue;
        const mBase = cls * 18;
        for (let m = 0; m < 18; m++) {
          const packed = FSM[mBase + m];
          const ncls = packed >>> 4;
          const nBase = ncls * 2187;
          const twOff = (m * 16 + (packed & 15)) * 2187;
          const sm = FS_SELF_SYM[ncls];
          if (sm === 1) {
            for (let i = 0; i < nTw; i++) {
              const idx = nBase + TW_MC[twOff + todo[i]];
              if (FST[idx] === 10) { FST[idx] = nextD; if (nextHasD) nextHasD[ncls] = 1; }
            }
          } else {
            for (let i = 0; i < nTw; i++) {
              const ntw = TW_MC[twOff + todo[i]];
              if (FST[nBase + ntw] === 10) {
                FST[nBase + ntw] = nextD;
                if (nextHasD) nextHasD[ncls] = 1;
                for (let ss = 1; ss < 16; ss++) {
                  if (sm & (1 << ss)) FST[nBase + TWIST_CONJ[ntw * 16 + ss]] = nextD;
                }
              }
            }
          }
        }
      }
      hasD = nextHasD;
    }
  }

  const MOD3 = new Uint8Array([0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0]);
  FST2 = new Uint32Array((N_FST + 15) >>> 4);
  FST_LE7 = new Uint32Array((N_FST + 31) >>> 5);
  FST_LE8 = new Uint32Array((N_FST + 31) >>> 5);
  FST_LE9 = new Uint32Array((N_FST + 31) >>> 5);
  {
    const fw32 = N_FST >>> 5;
    for (let w32 = 0; w32 < fw32; w32++) {
      const b0 = w32 << 5;
      let v2a = 0; let v2b = 0;
      let b7 = 0; let b8 = 0; let b9 = 0;
      for (let k = 0; k < 16; k++) {
        const d = FST[b0 + k];
        v2a |= MOD3[d] << (k << 1);
        if (d <= 9) { b9 |= 1 << k; if (d <= 8) { b8 |= 1 << k; if (d <= 7) b7 |= 1 << k; } }
      }
      const b1 = b0 + 16;
      for (let k = 0; k < 16; k++) {
        const d = FST[b1 + k];
        v2b |= MOD3[d] << (k << 1);
        if (d <= 9) { b9 |= 1 << (k + 16); if (d <= 8) { b8 |= 1 << (k + 16); if (d <= 7) b7 |= 1 << (k + 16); } }
      }
      FST2[w32 << 1] = v2a;
      FST2[(w32 << 1) + 1] = v2b;
      FST_LE7[w32] = b7;
      FST_LE8[w32] = b8;
      FST_LE9[w32] = b9;
    }
    for (let i = fw32 << 5; i < N_FST; i++) {
      const d = FST[i];
      FST2[i >>> 4] |= MOD3[d] << ((i & 15) << 1);
      const bit = 1 << (i & 31);
      const w32 = i >>> 5;
      if (d <= 9) FST_LE9[w32] |= bit;
      if (d <= 8) FST_LE8[w32] |= bit;
      if (d <= 7) FST_LE7[w32] |= bit;
    }
  }
  for (let h = 0; h <= 12; h++) {
    const hm = h % 3;
    for (let v = 0; v < 3; v++) {
      let d = v - hm;
      if (d === 2) d = -1;
      else if (d === -2) d = 1;
      NEXT_H[(h << 2) | v] = h + d;
    }
  }
}

// ------------------------------------------------------------------- search
// Exact capped Phase-1 distance from FST_LE7/8/9 + FST2 (O(1) for d>=8, tiny descent for d<=7).
function exactRootH(fs: number, s: number, tw: number): number {
  let cFs = fs;
  let cS = s;
  let cTw = tw;
  const idx = cFs * 2187 + TWIST_CONJ[(cTw << 4) | cS];
  const bit = 1 << (idx & 31);
  const w32 = idx >>> 5;
  if (!(FST_LE9[w32] & bit)) return 10;
  if (!(FST_LE8[w32] & bit)) return 9;
  if (!(FST_LE7[w32] & bit)) return 8;
  let v = (FST2[idx >>> 4] >>> ((idx & 15) << 1)) & 3;
  let steps = 0;
  while (!(cFs === 0 && cTw === 0)) {
    const target = v === 0 ? 2 : v - 1;
    const fb = cFs * 18;
    const tb = cTw * 18;
    const ms = cS * 18;
    for (let m = 0; m < 18; m++) {
      const p = FSM[fb + MOVE_CONJ[ms + m]];
      const nfs = p >>> 4;
      const ns = SYM_MULT[((p & 15) << 4) | cS];
      const ntw = TWM[tb + m];
      const nidx = nfs * 2187 + TWIST_CONJ[(ntw << 4) | ns];
      const nv = (FST2[nidx >>> 4] >>> ((nidx & 15) << 1)) & 3;
      if (nv === target) { cFs = nfs; cS = ns; cTw = ntw; v = nv; steps++; break; }
    }
  }
  return steps;
}

const _path = new Uint8Array(32);
const _tmpEp = new Int8Array(12);
const _tmpEp2 = new Int8Array(12);
const _leafCp = new Int8Array(8);
const _leafEp = new Int8Array(12);
const rCp = Array.from({ length: 7 }, () => new Int8Array(8));
const rCo = Array.from({ length: 7 }, () => new Int8Array(8));
const rEp = Array.from({ length: 7 }, () => new Int8Array(12));
const rEo = Array.from({ length: 7 }, () => new Int8Array(12));
const rMoves = new Uint8Array(7);

const CORNER_THRESH = 7;
// Unified work-unit calibration: 1 DFS node = 6 units (~800 ns), 1 R-leaf = 1 unit (~135 ns).
// 7.5M work units ~ 1.0 second on a single core.
const DFS_UNIT = 6;

function phase2DFS(depth: number, togo: number, c: number, e: number, sp: number, last: number): boolean {
  if (togo === 0) return c === 0 && e === 0 && sp === 0;
  const next = NEXT2[last];
  const nrem = togo - 1;
  const cBase = c * 10;
  const eBase = e * 10;
  const sBase = sp * 10;
  for (let i = 0; i < next.length; i++) {
    const g = next[i];
    const nc = CPM2[cBase + g];
    const nsp = SPM2[sBase + g];
    if (CSLICE[nc * 24 + nsp] > nrem) continue;
    const ne = EPM2[eBase + g];
    if (ESLICE[ne * 24 + nsp] > nrem) continue;
    const mv = G1_MOVES[g];
    _path[depth] = mv;
    if (phase2DFS(depth + 1, nrem, nc, ne, nsp, MOVE_FACE[mv])) return true;
  }
  return false;
}

function searchFixedD1(
  cEp: Int8Array,
  fs0: number,
  s0: number,
  tw0: number,
  h0: number,
  cp0: number,
  sl0: number,
  d1: number,
  maxTotal: number,
  nodeCap: number,
): { sol: number[] | null; nodes: number } {
  if (d1 >= maxTotal) return { sol: null, nodes: 0 };
  let bestSol: number[] | null = null;
  let curMaxTotal = maxTotal;
  let nodes = 0;
  let aborted = false;

  function checkLeaf(c: number, sl: number): void {
    const sp = sl - SLICE_COMB_SOLVED * 24;
    const maxD2 = curMaxTotal - 1 - d1;
    const hc = CSLICE[c * 24 + sp];
    if (hc > maxD2) return;
    _tmpEp.set(cEp);
    for (let i = 0; i < d1; i++) {
      const me = MOV_EP[_path[i]];
      for (let j = 0; j < 12; j++) _tmpEp2[j] = _tmpEp[me[j]];
      _tmpEp.set(_tmpEp2);
    }
    const e = edgePermUDOf(_tmpEp);
    const he = ESLICE[e * 24 + sp];
    const d2min = hc > he ? hc : he;
    if (d2min > maxD2) return;
    const last = d1 === 0 ? 6 : MOVE_FACE[_path[d1 - 1]];
    for (let d2 = d2min; d1 + d2 < curMaxTotal; d2++) {
      if (phase2DFS(d1, d2, c, e, sp, last)) {
        bestSol = Array.from(_path.slice(0, d1 + d2));
        curMaxTotal = d1 + d2;
        return;
      }
    }
  }

  if (d1 === 0) {
    checkLeaf(cp0, sl0);
    return { sol: bestSol, nodes: 1 };
  }

  function dfs(
    depth: number,
    togo: number,
    fs: number,
    s: number,
    tw: number,
    h: number,
    cp: number,
    sl: number,
    last: number,
  ): void {
    nodes++;
    if (nodes > nodeCap) { aborted = true; return; }
    const next = NEXT1[last];
    const nrem = togo - 1;
    const totRem = curMaxTotal - 1 - (depth + 1);
    const checkCorner = totRem <= CORNER_THRESH;
    const fb = fs * 18;
    const tb = tw * 18;
    const ms = s * 18;
    const cpb = cp * 18;
    const slb = sl * 18;
    const hsh = h << 2;

    for (let i = 0; i < next.length; i++) {
      const m = next[i];
      if (nrem === 0 && IN_G1[m]) continue;
      const p = FSM[fb + MOVE_CONJ[ms + m]];
      const nfs = p >>> 4;
      const ns = SYM_MULT[((p & 15) << 4) | s];
      const ntw = TWM[tb + m];
      const idx = nfs * 2187 + TWIST_CONJ[(ntw << 4) | ns];
      const nh = NEXT_H[hsh | ((FST2[idx >>> 4] >>> ((idx & 15) << 1)) & 3)];
      if (nh > nrem) continue;

      const ncp = CPM18[cpb + m];
      if (checkCorner) {
        const pcp = CP_RAW_TO_SYM[ncp];
        if (CORNER_PRUN[(pcp >>> 4) * 2187 + TWIST_CONJ[(ntw << 4) | (pcp & 15)]] > totRem) continue;
      }
      const nsl = SLM18[slb + m];
      _path[depth] = m;
      if (nrem === 0) {
        checkLeaf(ncp, nsl);
        if (d1 >= curMaxTotal) return;
        continue;
      }
      dfs(depth + 1, nrem, nfs, ns, ntw, nh, ncp, nsl, MOVE_FACE[m]);
      if (aborted || d1 >= curMaxTotal) return;
    }
  }

  dfs(0, d1, fs0, s0, tw0, h0, cp0, sl0, 6);
  return { sol: bestSol, nodes };
}

type DirCube = { isInv: boolean; ax: number; cube: Cubie };

function runStage(
  dir: DirCube,
  rLen: number,
  minD1: number,
  maxD1: number,
  getBestLen: () => number,
  onFound: (sol: number[], suffix: number[], dir: DirCube) => void,
  workBudget: number,
): number {
  let work = 0;
  rCp[0].set(dir.cube.cp);
  rCo[0].set(dir.cube.co);
  rEp[0].set(dir.cube.ep);
  rEo[0].set(dir.cube.eo);
  const filterBits = maxD1 <= 7 ? FST_LE7 : maxD1 === 8 ? FST_LE8 : maxD1 === 9 ? FST_LE9 : null;

  function runSurv(ep: Int8Array, cpArr: Int8Array, fs0: number, s0: number, tw0: number, h0: number): void {
    const maxTot = getBestLen() - rLen;
    if (h0 >= maxTot) return;
    const cp0 = cornerPermOf(cpArr);
    const pcp0 = CP_RAW_TO_SYM[cp0];
    if (CORNER_PRUN[(pcp0 >>> 4) * 2187 + TWIST_CONJ[(tw0 << 4) | (pcp0 & 15)]] >= maxTot) return;
    const sl0 = sliceFullOf(ep);
    const startD1 = h0 > minD1 ? h0 : minD1;
    for (let d1 = startD1; d1 <= maxD1 && d1 < getBestLen() - rLen && work < workBudget; d1++) {
      const capNodes = (((workBudget - work) / DFS_UNIT) | 0) + 1;
      const res = searchFixedD1(ep, fs0, s0, tw0, h0, cp0, sl0, d1, getBestLen() - rLen, capNodes);
      work += res.nodes * DFS_UNIT;
      if (res.sol) {
        const suffix: number[] = [];
        for (let i = rLen - 1; i >= 0; i--) suffix.push(rMoves[i]);
        onFound(res.sol, suffix, dir);
      }
    }
  }

  function recR(depth: number, nextFace: number): void {
    if (work >= workBudget) return;
    const pCp = rCp[depth];
    const pCo = rCo[depth];
    const pEp = rEp[depth];
    const pEo = rEo[depth];
    if (depth === rLen - 1) {
      const cand = PREV_NON_G1[nextFace];
      if (minD1 >= getBestLen() - rLen) return;
      const c0 = pCp[0]; const c1 = pCp[1]; const c2 = pCp[2]; const c3 = pCp[3];
      const c4 = pCp[4]; const c5 = pCp[5]; const c6 = pCp[6];
      const o0 = pCo[0]; const o1 = pCo[1]; const o2 = pCo[2]; const o3 = pCo[3];
      const o4 = pCo[4]; const o5 = pCo[5]; const o6 = pCo[6];
      const e0 = pEp[0]; const e1 = pEp[1]; const e2 = pEp[2]; const e3 = pEp[3];
      const e4 = pEp[4]; const e5 = pEp[5]; const e6 = pEp[6]; const e7 = pEp[7];
      const e8 = pEp[8]; const e9 = pEp[9]; const e10 = pEp[10]; const e11 = pEp[11];
      const q0 = pEo[0]; const q1 = pEo[1]; const q2 = pEo[2]; const q3 = pEo[3];
      const q4 = pEo[4]; const q5 = pEo[5]; const q6 = pEo[6]; const q7 = pEo[7];
      const q8 = pEo[8]; const q9 = pEo[9]; const q10 = pEo[10];
      for (let i = 0; i < cand.length; i++) {
        work++;
        if (work >= workBudget) return;
        const m = cand[i];
        const mco = MOV_CO[m];
        const meo = MOV_EO[m];
        const msl = MOV_EP_SLICE[m];
        const tw0 =
          MOD3_6[mco[c0] + o0] + MOD3_6[mco[c1] + o1] * 3 + MOD3_6[mco[c2] + o2] * 9 +
          MOD3_6[mco[c3] + o3] * 27 + MOD3_6[mco[c4] + o4] * 81 + MOD3_6[mco[c5] + o5] * 243 +
          MOD3_6[mco[c6] + o6] * 729;
        const f0 =
          (meo[e0] ^ q0) | ((meo[e1] ^ q1) << 1) | ((meo[e2] ^ q2) << 2) | ((meo[e3] ^ q3) << 3) |
          ((meo[e4] ^ q4) << 4) | ((meo[e5] ^ q5) << 5) | ((meo[e6] ^ q6) << 6) | ((meo[e7] ^ q7) << 7) |
          ((meo[e8] ^ q8) << 8) | ((meo[e9] ^ q9) << 9) | ((meo[e10] ^ q10) << 10);
        const mask =
          msl[e0] | (msl[e1] << 1) | (msl[e2] << 2) | (msl[e3] << 3) | (msl[e4] << 4) | (msl[e5] << 5) |
          (msl[e6] << 6) | (msl[e7] << 7) | (msl[e8] << 8) | (msl[e9] << 9) | (msl[e10] << 10) | (msl[e11] << 11);
        const p0 = FS_RAW_TO_SYM[f0 * 495 + MASK_TO_INVSC[mask]];
        const fs0 = p0 >>> 4;
        const s0 = p0 & 15;
        const idx0 = fs0 * 2187 + TWIST_CONJ[(tw0 << 4) | s0];
        if (filterBits && !(filterBits[idx0 >>> 5] & (1 << (idx0 & 31)))) continue;
        const h0 = exactRootH(fs0, s0, tw0);
        if (h0 > maxD1) continue;
        const mcp = MOV_CP[m];
        const mep = MOV_EP[m];
        for (let j = 0; j < 8; j++) _leafCp[j] = mcp[pCp[j]];
        for (let j = 0; j < 12; j++) _leafEp[j] = mep[pEp[j]];
        rMoves[depth] = m;
        runSurv(_leafEp, _leafCp, fs0, s0, tw0, h0);
      }
      return;
    }
    const cand = PREV1[nextFace];
    const nCp = rCp[depth + 1];
    const nCo = rCo[depth + 1];
    const nEp = rEp[depth + 1];
    const nEo = rEo[depth + 1];
    for (let i = 0; i < cand.length; i++) {
      const m = cand[i];
      const mcp = MOV_CP[m];
      const mco = MOV_CO[m];
      const mep = MOV_EP[m];
      const meo = MOV_EO[m];
      for (let j = 0; j < 8; j++) { const c = pCp[j]; nCp[j] = mcp[c]; nCo[j] = MOD3_6[mco[c] + pCo[j]]; }
      for (let j = 0; j < 12; j++) { const e = pEp[j]; nEp[j] = mep[e]; nEo[j] = meo[e] ^ pEo[j]; }
      rMoves[depth] = m;
      recR(depth + 1, MOVE_FACE[m]);
      if (work >= workBudget) return;
    }
  }

  if (rLen === 0) {
    const r0 = flipOf(rEo[0]) * 495 + (494 - sliceCombOf(rEp[0]));
    const p0 = FS_RAW_TO_SYM[r0];
    const fs0 = p0 >>> 4;
    const s0 = p0 & 15;
    const tw0 = twistOf(rCo[0]);
    const h0 = exactRootH(fs0, s0, tw0);
    if (h0 <= maxD1) runSurv(rEp[0], rCp[0], fs0, s0, tw0, h0);
  } else {
    recR(0, 6);
  }
  return work;
}

// --------------------------------------------------- two-pass batch solver
const STAGES_S12: [number, number, number][] = [
  [0, 0, 11], [1, 0, 10], [2, 0, 9], [3, 0, 8], [4, 0, 7],
  [0, 12, 12], [1, 11, 11], [2, 10, 10], [3, 9, 9], [4, 8, 8], [5, 0, 7],
];

type Pass2Stage = { tier: number; r: number; minD1: number; maxD1: number; dirCap: number };
const PASS2_STAGES: Pass2Stage[] = [
  // Tier 0: S = 13 (r = 0..5, cheapest first)
  { tier: 0, r: 4, minD1: 9, maxD1: 9, dirCap: 2100000 },
  { tier: 0, r: 3, minD1: 10, maxD1: 10, dirCap: 2100000 },
  { tier: 0, r: 2, minD1: 11, maxD1: 11, dirCap: 2100000 },
  { tier: 0, r: 1, minD1: 12, maxD1: 12, dirCap: 2100000 },
  { tier: 0, r: 5, minD1: 8, maxD1: 8, dirCap: 2400000 },
  { tier: 0, r: 0, minD1: 13, maxD1: 13, dirCap: 2100000 },
  // Tier 1: S = 13 center windows [7..10] & [8..11] via r = 6, d1 = 0..7!
  { tier: 1, r: 6, minD1: 0, maxD1: 7, dirCap: 5500000 },
  // Tier 2: S = 14 (r = 4, 3, 2, 5, 1, 0) if work remains
  { tier: 2, r: 4, minD1: 10, maxD1: 10, dirCap: 3000000 },
  { tier: 2, r: 3, minD1: 11, maxD1: 11, dirCap: 3000000 },
  { tier: 2, r: 2, minD1: 12, maxD1: 12, dirCap: 3000000 },
  { tier: 2, r: 5, minD1: 9, maxD1: 9, dirCap: 3000000 },
  { tier: 2, r: 1, minD1: 13, maxD1: 13, dirCap: 3000000 },
  { tier: 2, r: 0, minD1: 14, maxD1: 14, dirCap: 3000000 },
];

// Total deterministic work budget per cube (Pass 1 + Pass 2 combined):
// 16,000,000 units/cube = 160M units for 10 cubes (~21s search + ~5s build = ~26-27s total,
// comfortably under 50% of the 60s wall budget with >2x safety margin).
const WORK_PER_CUBE = 16000000;
const PASS1_DIR_CAP = 1800000;

type CubeState = {
  id: string;
  orig: Cubie;
  dirs: DirCube[];
  bestSol: number[] | null;
  bestLen: number;
};

function solveAll(entries: { id: string; facelets: string }[]): Map<string, number[]> {
  const states: CubeState[] = [];
  const results = new Map<string, number[]>();

  for (const e of entries) {
    const orig = parseFacelets(e.facelets);
    if (orig === null || isSolvedCubie(orig)) {
      results.set(e.id, []);
      continue;
    }
    const invF = cubieToFacelets(invCubie(orig));
    const dirs: DirCube[] = [];
    for (const isInv of [false, true]) {
      const bf = isInv ? invF : e.facelets;
      for (let ax = 0; ax < 3; ax++) {
        const rc = parseFacelets(AXIS_ROT_FACELETS[ax](bf))!;
        dirs.push({ isInv, ax, cube: rc });
      }
    }
    states.push({ id: e.id, orig, dirs, bestSol: null, bestLen: 23 });
  }

  const makeOnFound = (st: CubeState) => (solInAxis: number[], suffix: number[], dir: DirCube): void => {
    const full = suffix.length > 0 ? solInAxis.concat(suffix) : solInAxis;
    if (full.length >= st.bestLen) return;
    let mvs = full.map((m) => AXIS_MOVE_BACK[dir.ax][m]);
    if (dir.isInv) mvs = mvs.reverse().map((m) => INV_MOVE[m]);
    if (!verifySolution(st.orig, mvs)) return;
    st.bestSol = mvs;
    st.bestLen = mvs.length;
  };

  let remWork = WORK_PER_CUBE * states.length;

  // Pass 1: Fast S <= 12 Sliding G1 Window on every cube
  for (const st of states) {
    const onFound = makeOnFound(st);
    for (const [rLen, minD1, maxD1] of STAGES_S12) {
      if (minD1 + rLen >= st.bestLen) continue;
      for (const dir of st.dirs) {
        const used = runStage(dir, rLen, minD1, maxD1, () => st.bestLen, onFound, PASS1_DIR_CAP);
        remWork -= used;
      }
    }
    // Safety fallback: if a rare cube had no <23 solution in S<=12, widen to 31 on r=0
    if (st.bestSol === null) {
      st.bestLen = 31;
      for (const dir of st.dirs) {
        if (st.bestSol !== null) break;
        const used = runStage(dir, 0, 0, 12, () => st.bestLen, onFound, 3000000);
        remWork -= used;
      }
    }
  }

  // Pass 2: Spend remaining global work budget deterministically on hardest cubes first,
  // prioritized by (effectiveTier ASC, bestLen DESC, stageIdx ASC, index ASC).
  const stageIdx = new Int32Array(states.length);
  while (remWork > 0) {
    let bestI = -1;
    let bestEffTier = 99;
    for (let i = 0; i < states.length; i++) {
      if (stageIdx[i] >= PASS2_STAGES.length) continue;
      if (states[i].bestLen <= 15) continue;
      const stg = PASS2_STAGES[stageIdx[i]];
      // Let all >=17 cubes finish Tier 0 & 1 before spending them on <=16 cubes
      const effTier = stg.tier * 2 + (states[i].bestLen <= 16 ? 1 : 0);
      if (
        bestI < 0 ||
        effTier < bestEffTier ||
        (effTier === bestEffTier && states[i].bestLen > states[bestI].bestLen) ||
        (effTier === bestEffTier && states[i].bestLen === states[bestI].bestLen && stageIdx[i] < stageIdx[bestI])
      ) {
        bestI = i;
        bestEffTier = effTier;
      }
    }
    if (bestI < 0) break;
    const st = states[bestI];
    const stg = PASS2_STAGES[stageIdx[bestI]++];
    if (stg.minD1 + stg.r >= st.bestLen) continue;
    const onFound = makeOnFound(st);
    for (const dir of st.dirs) {
      if (remWork <= 0) break;
      const cap = remWork < stg.dirCap ? remWork : stg.dirCap;
      const used = runStage(dir, stg.r, stg.minD1, stg.maxD1, () => st.bestLen, onFound, cap);
      remWork -= used;
    }
  }

  for (const st of states) results.set(st.id, st.bestSol ?? []);
  return results;
}

// ---------------------------------------------------------------------- main
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
const ids = readdirSync(IN_DIR).sort();
const entries = ids.map((id) => ({
  id,
  facelets: readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim(),
}));
const solved = solveAll(entries);
for (const id of ids) {
  const moves = solved.get(id) ?? [];
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
