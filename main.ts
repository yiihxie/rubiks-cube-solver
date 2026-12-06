// Rubik's Cube near-optimal dual-subgroup solver (G1 + T1):
//   1. Sliding G1 Window (<U,D,R2,L2,F2,B2>, 10-move subgroup, 3 axes x 2 dirs, r=0..6)
//      with 16-fold D4h symmetry-reduced exact Phase-1 FlipSliceTwist (140.9M sym states
//      packed into 2-bit mod-3 + 1-bit LE7/LE8/LE9 bitsets) and exact 8-Corner PDB (6.05M).
//   2. Sliding Thistlethwaite T1 Window (<U,D,R,L,F2,B2>, 14-move subgroup, 3 axes x 2 dirs,
//      r=0..4) with 8-fold D2h symmetry-reduced T1-exact PDBs (T1_CORNER8, T1_3SLICE_TWIST,
//      T1_SLICEFULL_TWIST, ~24 MB total), exact FLIP_F/FLIP_B terminal shortcut at togo=2,
//      3-PDB zero-replay filter, zero-string F4 rotation, and 9-PDB fwd+inv leaf pruning.
//   3. Unified deterministic global work-budget priority scheduler across G1 and T1 stages.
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
const MOD3_6 = new Uint8Array([0, 1, 2, 0, 1, 2]);
const INV_CO = new Uint8Array([0, 2, 1]);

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

// ----------------------------------------- 3-axis 120-deg & F4 90-deg rotations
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

const T1_MOVES = [0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13, 14, 16];
const NON_T1_MOVES = new Uint8Array([6, 8, 15, 17]);

function buildRotF4Fast(): {
  t1MoveMap: Uint8Array;
  cSlotInv: Uint8Array;
  cCoTable: Uint8Array;
  eSlotMap: Uint8Array;
  eSlotInv: Uint8Array;
} {
  const rotVec = (v: number[]): number[] => [v[1], -v[0], v[2]];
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
  const t1MoveMap = new Uint8Array(14);
  for (let ti = 0; ti < 14; ti++) {
    const m = T1_MOVES[ti];
    t1MoveMap[ti] = T1_MOVES.indexOf(faceMap[(m / 3) | 0] * 3 + (m % 3));
  }
  const cSlotMap = new Uint8Array(8);
  const cSlotInv = new Uint8Array(8);
  const cCoTable = new Uint8Array(8 * 8 * 3);
  const eSlotMap = new Uint8Array(12);
  const eSlotInv = new Uint8Array(12);
  for (let i = 0; i < 8; i++) {
    const a0 = perm[CORNER_FACELET[i][0]];
    for (let k = 0; k < 8; k++) if (CORNER_FACELET[k].includes(a0)) { cSlotMap[i] = k; cSlotInv[k] = i; break; }
  }
  for (let i = 0; i < 12; i++) {
    const a0 = perm[EDGE_FACELET[i][0]];
    for (let k = 0; k < 12; k++) if (EDGE_FACELET[k].includes(a0)) { eSlotMap[i] = k; eSlotInv[k] = i; break; }
  }
  const baseSolved = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
  for (let i = 0; i < 8; i++) {
    const i2 = cSlotMap[i];
    for (let p = 0; p < 8; p++) {
      for (let o = 0; o < 3; o++) {
        const arr = baseSolved.split('');
        const col = CORNER_COLOR[p];
        for (let k = 0; k < 3; k++) arr[CORNER_FACELET[i][(o + k) % 3]] = col[k];
        const rs = rotFacelets(arr.join(''));
        let ori = 0;
        while (ori < 3 && rs[CORNER_FACELET[i2][ori]] !== 'U' && rs[CORNER_FACELET[i2][ori]] !== 'D') ori++;
        cCoTable[(i2 * 8 + p) * 3 + o] = ori;
      }
    }
  }
  return { t1MoveMap, cSlotInv, cCoTable, eSlotMap, eSlotInv };
}

const F4 = buildRotF4Fast();
const F4_CSINV = F4.cSlotInv;
const F4_CCO = F4.cCoTable;
const F4_ESM = F4.eSlotMap;
const F4_ESI = F4.eSlotInv;
const T1_F4 = F4.t1MoveMap;

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: Int32Array[] = [];
const CNK8: Int32Array[] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Int32Array(5));
  CNK[n][0] = 1;
  for (let k = 1; k <= Math.min(n, 4); k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
for (let n = 0; n <= 8; n++) {
  CNK8.push(new Int32Array(5));
  CNK8[n][0] = 1;
  for (let k = 1; k <= Math.min(n, 4); k++) CNK8[n][k] = CNK8[n - 1][k - 1] + CNK8[n - 1][k];
}
const SLICE_COMB_SOLVED = 494;
const MASK_TO_INVSC = new Uint16Array(4096);
for (let mask = 0; mask < 4096; mask++) {
  let k = 0;
  let comb = 0;
  for (let i = 0; i < 12; i++) if (mask & (1 << i)) { k++; if (k <= 4) comb += CNK[i][k]; }
  if (k === 4) MASK_TO_INVSC[mask] = 494 - comb;
}
const POPCNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCNT[i] = POPCNT[i >> 1] + (i & 1);
const MASK_LT = new Uint8Array([0, 1, 3, 7, 15, 31, 63, 127]);
const IS_M_EDGE = new Uint8Array([0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0]);

function twistOf(co: Int8Array): number {
  return co[0] + co[1] * 3 + co[2] * 9 + co[3] * 27 + co[4] * 81 + co[5] * 243 + co[6] * 729;
}
function twistToCo(t: number, co: Int8Array): void {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function twistF4Of(cp: Int8Array, co: Int8Array): number {
  let tw = 0;
  let p3 = 1;
  for (let i2 = 0; i2 < 7; i2++) {
    const i = F4_CSINV[i2];
    tw += F4_CCO[(i2 * 8 + cp[i]) * 3 + co[i]] * p3;
    p3 *= 3;
  }
  return tw;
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
function threeSliceOf(ep: Int8Array): number {
  let ke = 0; let ce = 0; let km = 0; let cm = 0; let nonE = 0;
  for (let i = 0; i < 12; i++) {
    const v = ep[i];
    if (v >= 8) { ke++; ce += CNK[i][ke]; }
    else { if (IS_M_EDGE[v]) { km++; cm += CNK8[nonE][km]; } nonE++; }
  }
  return ce * 70 + cm;
}
function threeSliceToEp(code: number, ep: Int8Array): void {
  let ce = (code / 70) | 0;
  let cm = code - ce * 70;
  ep.fill(-1);
  let eVal = 11;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= ce) p++;
    ep[p] = eVal--;
    ce -= CNK[p][k];
  }
  const nonESlots: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 0) nonESlots.push(i);
  const mVals = [1, 3, 5, 7];
  const sVals = [0, 2, 4, 6];
  let mIdx = 3;
  let sIdx = 0;
  const isM = new Uint8Array(8);
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK8[p + 1][k] <= cm) p++;
    isM[p] = 1;
    cm -= CNK8[p][k];
  }
  for (let j = 0; j < 8; j++) ep[nonESlots[j]] = isM[j] ? mVals[mIdx--] : sVals[sIdx++];
}
const THREE_SLICE_SOLVED = threeSliceOf(SOLVED.ep);

function cornerPermOf(cp: Int8Array): number {
  let av = 0xff;
  let p = POPCNT[av & MASK_LT[cp[0]]] * 5040; av ^= 1 << cp[0];
  p += POPCNT[av & MASK_LT[cp[1]]] * 720; av ^= 1 << cp[1];
  p += POPCNT[av & MASK_LT[cp[2]]] * 120; av ^= 1 << cp[2];
  p += POPCNT[av & MASK_LT[cp[3]]] * 24; av ^= 1 << cp[3];
  p += POPCNT[av & MASK_LT[cp[4]]] * 6; av ^= 1 << cp[4];
  p += POPCNT[av & MASK_LT[cp[5]]] * 2; av ^= 1 << cp[5];
  p += POPCNT[av & MASK_LT[cp[6]]];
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
  let av = 0xff;
  let p = POPCNT[av & MASK_LT[ep[0]]] * 5040; av ^= 1 << ep[0];
  p += POPCNT[av & MASK_LT[ep[1]]] * 720; av ^= 1 << ep[1];
  p += POPCNT[av & MASK_LT[ep[2]]] * 120; av ^= 1 << ep[2];
  p += POPCNT[av & MASK_LT[ep[3]]] * 24; av ^= 1 << ep[3];
  p += POPCNT[av & MASK_LT[ep[4]]] * 6; av ^= 1 << ep[4];
  p += POPCNT[av & MASK_LT[ep[5]]] * 2; av ^= 1 << ep[5];
  p += POPCNT[av & MASK_LT[ep[6]]];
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

// -------------------------------------------------- move restrictions & tables
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const IN_G1 = new Uint8Array(18);
for (const m of G1_MOVES) IN_G1[m] = 1;
const NON_G1_MOVES = new Uint8Array([3, 5, 6, 8, 12, 14, 15, 17]);
const MOVE_FACE = new Uint8Array(18);
for (let m = 0; m < 18; m++) MOVE_FACE[m] = (m / 3) | 0;

const NEXT1: Uint8Array[] = [];
const NEXT_NON_G1: Uint8Array[] = [];
const NEXT2: Uint8Array[] = [];
const PREV1: Uint8Array[] = [];
const PREV_NON_G1: Uint8Array[] = [];
const PREV_NON_T1: Uint8Array[] = [];
const NEXT_T1: Uint8Array[] = [];
for (let last = 0; last <= 6; last++) {
  const n1: number[] = [];
  const nng: number[] = [];
  for (let f = 0; f < 6; f++) {
    if (last !== 6 && (f === last || f === last - 3)) continue;
    for (let p = 0; p < 3; p++) {
      const m = f * 3 + p;
      n1.push(m);
      if (!IN_G1[m]) nng.push(m);
    }
  }
  NEXT1.push(new Uint8Array(n1));
  NEXT_NON_G1.push(new Uint8Array(nng));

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

  const pnt: number[] = [];
  for (let i = 0; i < NON_T1_MOVES.length; i++) {
    const m = NON_T1_MOVES[i];
    const f = MOVE_FACE[m];
    if (last !== 6 && (f === last || f === last + 3)) continue;
    pnt.push(m);
  }
  PREV_NON_T1.push(new Uint8Array(pnt));

  const nt1: number[] = [];
  for (let ti = 0; ti < 14; ti++) {
    const f = MOVE_FACE[T1_MOVES[ti]];
    if (last !== 6 && (f === last || f === last - 3)) continue;
    nt1.push(ti);
  }
  NEXT_T1.push(new Uint8Array(nt1));
}

// Shared + G1 tables
let SYM_MULT: Uint8Array;
let MOVE_CONJ: Uint8Array;
let TWM: Uint16Array;
let TWIST_CONJ: Uint16Array;
let FLM: Uint16Array;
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

// T1 tables (~25 MB persistent)
let S8_MULT: Uint8Array;
let S8_MCONJ: Uint8Array;
let TWM14: Uint16Array;
let TW_CONJ8: Uint16Array;
let FLIP_F = 0;
let FLIP_B = 0;
let FLIP_PRUN_NT1: Uint8Array;
let TSM18: Uint16Array;
let TS_F4: Uint16Array;
let T1_C8_R2S: Int32Array;
let T1_C8_M: Int32Array;
let T1_C8_D: Uint8Array;
let T1_3ST_R2S: Int32Array;
let T1_3ST_M: Int32Array;
let T1_3ST_D: Uint8Array;
let T1_SFT_R2S: Int32Array;
let T1_SFT_M: Int32Array;
let T1_SFT_D: Uint8Array;

function buildG1Tables(): void {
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
  FLM = new Uint16Array(2048 * 18);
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

  // FlipSliceTwist exact 0..9 (capped at 10) -> 2-bit mod-3 + 1-bit LE7/LE8/LE9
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

function buildT1Tables(): void {
  // D2h (order 8) symmetry preserving T1(FB) = <U,D,R,L,F2,B2>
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
  const S_U2 = mulCubie(S_U4, S_U4);
  const S_LR2: Cubie = {
    cp: new Int8Array([1, 0, 3, 2, 5, 4, 7, 6]),
    co: new Int8Array([3, 3, 3, 3, 3, 3, 3, 3]),
    ep: new Int8Array([2, 1, 0, 3, 6, 5, 4, 7, 9, 8, 11, 10]),
    eo: new Int8Array(12),
  };

  const SYM8: Cubie[] = [];
  let cf = SOLVED;
  for (let f2 = 0; f2 < 2; f2++) {
    let cu = cf;
    for (let u2 = 0; u2 < 2; u2++) {
      let cl = cu;
      for (let lr2 = 0; lr2 < 2; lr2++) { SYM8.push(cl); cl = mulCubie(cl, S_LR2); }
      cu = mulCubie(cu, S_U2);
    }
    cf = mulCubie(cf, S_F2);
  }
  const S8_INV = new Uint8Array(8);
  S8_MULT = new Uint8Array(64);
  S8_MCONJ = new Uint8Array(8 * 14);
  for (let i = 0; i < 8; i++) {
    const inv = invCubie(SYM8[i]);
    for (let j = 0; j < 8; j++) if (cubieEq(inv, SYM8[j])) { S8_INV[i] = j; break; }
    for (let j = 0; j < 8; j++) {
      const prod = mulCubie(SYM8[i], SYM8[j]);
      for (let t = 0; t < 8; t++) if (cubieEq(prod, SYM8[t])) { S8_MULT[i * 8 + j] = t; break; }
    }
  }
  for (let s = 0; s < 8; s++) {
    const si = SYM8[S8_INV[s]];
    for (let ti = 0; ti < 14; ti++) {
      const cj = mulCubie(mulCubie(SYM8[s], MOVES[T1_MOVES[ti]]), si);
      for (let tj = 0; tj < 14; tj++) if (cubieEq(cj, MOVES[T1_MOVES[tj]])) { S8_MCONJ[s * 14 + ti] = tj; break; }
    }
  }

  TWM14 = new Uint16Array(2187 * 14);
  TW_CONJ8 = new Uint16Array(2187 * 8);
  {
    const co = new Int8Array(8);
    const c: Cubie = { cp: SOLVED.cp, co, ep: SOLVED.ep, eo: SOLVED.eo };
    for (let t = 0; t < 2187; t++) {
      twistToCo(t, co);
      for (let ti = 0; ti < 14; ti++) TWM14[t * 14 + ti] = TWM[t * 18 + T1_MOVES[ti]];
      for (let s = 0; s < 8; s++) TW_CONJ8[t * 8 + s] = twistOf(mulCubie(mulCubie(SYM8[s], c), SYM8[S8_INV[s]]).co);
    }
  }
  const TW_MC14 = new Uint16Array(14 * 8 * 2187);
  for (let ti = 0; ti < 14; ti++) {
    for (let ds = 0; ds < 8; ds++) {
      const b = (ti * 8 + ds) * 2187;
      for (let tw = 0; tw < 2187; tw++) TW_MC14[b + tw] = TW_CONJ8[TWM14[tw * 14 + ti] * 8 + ds];
    }
  }

  // Exact flip pruning for non-T1 terminal move
  FLIP_F = FLM[6];
  FLIP_B = FLM[15];
  FLIP_PRUN_NT1 = new Uint8Array(2048).fill(255);
  {
    FLIP_PRUN_NT1[0] = 0;
    const q = new Int32Array(2048);
    let qh = 0;
    let qt = 1;
    while (qh < qt) {
      const u = q[qh++];
      const d = FLIP_PRUN_NT1[u] + 1;
      for (let m = 0; m < 18; m++) {
        const v = FLM[u * 18 + m];
        if (FLIP_PRUN_NT1[v] === 255) { FLIP_PRUN_NT1[v] = d; q[qt++] = v; }
      }
    }
    FLIP_PRUN_NT1[0] = 3; // cannot return from 0 to 0 in 1 or 2 canonical moves ending in non-T1
  }

  // ThreeSlice 18-move table + exact O(1) F4 map
  TSM18 = new Uint16Array(34650 * 18);
  TS_F4 = new Uint16Array(34650);
  {
    const ep = new Int8Array(12);
    const t12 = new Int8Array(12);
    for (let ts = 0; ts < 34650; ts++) {
      threeSliceToEp(ts, ep);
      const b = ts * 18;
      for (let m = 0; m < 18; m++) {
        const me = MOV_EP[m];
        for (let i = 0; i < 12; i++) t12[i] = ep[me[i]];
        TSM18[b + m] = threeSliceOf(t12);
      }
      for (let i2 = 0; i2 < 12; i2++) t12[i2] = F4_ESM[ep[F4_ESI[i2]]];
      TS_F4[ts] = threeSliceOf(t12);
    }
  }

  function buildT1PDB(
    nRaw: number,
    solvedRaw: number,
    toArr: (r: number, a: Int8Array) => void,
    fromArr: (a: Int8Array) => number,
    isCorner: boolean,
  ): { rawToSym: Int32Array; symMove: Int32Array; dist: Uint8Array } {
    const rawToSym = new Int32Array(nRaw).fill(-1);
    const symToRaw = new Int32Array(nRaw);
    const selfSym = new Uint8Array(nRaw);
    let nCls = 0;
    const len = isCorner ? 8 : 12;
    const arr = new Int8Array(len);
    const tmp = new Int8Array(len);
    const symArr = SYM8.map((x) => (isCorner ? x.cp : x.ep));
    const symInvArr = Array.from({ length: 8 }, (_, s) => (isCorner ? SYM8[S8_INV[s]].cp : SYM8[S8_INV[s]].ep));
    const movArr = T1_MOVES.map((m) => (isCorner ? MOV_CP[m] : MOV_EP[m]));

    const processRaw = (r: number): void => {
      if (rawToSym[r] !== -1) return;
      toArr(r, arr);
      const cls = nCls++;
      symToRaw[cls] = r;
      let sm = 0;
      for (let s = 0; s < 8; s++) {
        const ss = symArr[s];
        const si = symInvArr[s];
        for (let i = 0; i < len; i++) tmp[i] = ss[arr[si[i]]];
        const r2 = fromArr(tmp);
        if (r2 === r) sm |= 1 << s;
        if (rawToSym[r2] === -1) rawToSym[r2] = (cls << 3) | S8_INV[s];
      }
      selfSym[cls] = sm;
    };
    processRaw(solvedRaw);
    for (let r = 0; r < nRaw; r++) if (r !== solvedRaw) processRaw(r);

    const symMove = new Int32Array(nCls * 14);
    for (let cls = 0; cls < nCls; cls++) {
      toArr(symToRaw[cls], arr);
      const cb = cls * 14;
      for (let ti = 0; ti < 14; ti++) {
        const ma = movArr[ti];
        for (let i = 0; i < len; i++) tmp[i] = arr[ma[i]];
        symMove[cb + ti] = rawToSym[fromArr(tmp)];
      }
    }

    const N = nCls * 2187;
    const dist = new Uint8Array(N).fill(12);
    dist[0] = 0;
    const todo = new Int16Array(2187);
    let reached = 1;
    // Exact distances 0..11 (capped at 12; T1 never searches k >= 12)
    for (let d = 0; d <= 10 && reached < N; d++) {
      const nextD = d + 1;
      let added = 0;
      if (reached < N * 0.45) {
        for (let cls = 0; cls < nCls; cls++) {
          const rb = cls * 2187;
          let nt = 0;
          for (let tw = 0; tw < 2187; tw++) if (dist[rb + tw] === d) todo[nt++] = tw;
          if (!nt) continue;
          const mb = cls * 14;
          for (let ti = 0; ti < 14; ti++) {
            const pk = symMove[mb + ti];
            const ncls = pk >>> 3;
            const nb = ncls * 2187;
            const twOff = (ti * 8 + (pk & 7)) * 2187;
            const sm = selfSym[ncls];
            if (sm === 1) {
              for (let i = 0; i < nt; i++) {
                const idx = nb + TW_MC14[twOff + todo[i]];
                if (dist[idx] === 12) { dist[idx] = nextD; added++; }
              }
            } else {
              for (let i = 0; i < nt; i++) {
                const ntw = TW_MC14[twOff + todo[i]];
                if (dist[nb + ntw] === 12) {
                  dist[nb + ntw] = nextD;
                  added++;
                  for (let ss = 1; ss < 8; ss++) {
                    if (sm & (1 << ss)) {
                      const idx2 = nb + TW_CONJ8[ntw * 8 + ss];
                      if (dist[idx2] === 12) { dist[idx2] = nextD; added++; }
                    }
                  }
                }
              }
            }
          }
        }
      } else {
        for (let cls = 0; cls < nCls; cls++) {
          const rb = cls * 2187;
          let nt = 0;
          for (let tw = 0; tw < 2187; tw++) if (dist[rb + tw] === 12) todo[nt++] = tw;
          if (!nt) continue;
          const mb = cls * 14;
          for (let ti = 0; ti < 14 && nt > 0; ti++) {
            const pk = symMove[mb + ti];
            const nb = (pk >>> 3) * 2187;
            const twOff = (ti * 8 + (pk & 7)) * 2187;
            for (let i = 0; i < nt; i++) {
              const tw = todo[i];
              if (dist[nb + TW_MC14[twOff + tw]] === d) {
                dist[rb + tw] = nextD;
                added++;
                todo[i] = todo[--nt];
                i--;
              }
            }
          }
        }
      }
      reached += added;
      if (added === 0) break;
    }
    return { rawToSym, symMove, dist };
  }

  const pC8 = buildT1PDB(40320, 0, cornerPermToCp, cornerPermOf, true);
  T1_C8_R2S = pC8.rawToSym; T1_C8_M = pC8.symMove; T1_C8_D = pC8.dist;
  const p3ST = buildT1PDB(34650, THREE_SLICE_SOLVED, threeSliceToEp, threeSliceOf, false);
  T1_3ST_R2S = p3ST.rawToSym; T1_3ST_M = p3ST.symMove; T1_3ST_D = p3ST.dist;
  const pSFT = buildT1PDB(11880, 494 * 24, sliceFullToEp, sliceFullOf, false);
  T1_SFT_R2S = pSFT.rawToSym; T1_SFT_M = pSFT.symMove; T1_SFT_D = pSFT.dist;
}

// ----------------------------------------------------------------- G1 search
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
// Unified work-unit calibration (~7.2M work units ~ 1.0 s on a single core):
//   G1: 1 DFS node = 6 units (~800 ns), 1 R-leaf = 1 unit (~135 ns)
//   T1: 1 leaf = 3 units (~400 ns), 1 cubie replay/9-PDB = 12 units (~1.65 us), 1 t1IDA node = 8 units (~1.1 us)
const DFS_UNIT = 6;
const T1_LEAF_UNIT = 3;
const T1_REPLAY_UNIT = 12;
const T1_NODE_UNIT = 8;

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
    let aEp = _tmpEp;
    let bEp = _tmpEp2;
    aEp.set(cEp);
    for (let i = 0; i < d1; i++) {
      const me = MOV_EP[_path[i]];
      for (let j = 0; j < 12; j++) bEp[j] = aEp[me[j]];
      const t = aEp; aEp = bEp; bEp = t;
    }
    const e = edgePermUDOf(aEp);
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
    const fb = fs * 18;
    const tb = tw * 18;
    const ms = s * 18;
    const cpb = cp * 18;
    const slb = sl * 18;
    if (togo === 1) {
      // Exact terminal fast path: only non-G1 moves reaching (tw=0, fs=0) enter G1 — zero FST2 lookups!
      const nextNG = NEXT_NON_G1[last];
      for (let i = 0; i < nextNG.length; i++) {
        const m = nextNG[i];
        if (TWM[tb + m] !== 0) continue;
        if ((FSM[fb + MOVE_CONJ[ms + m]] >>> 4) !== 0) continue;
        _path[depth] = m;
        checkLeaf(CPM18[cpb + m], SLM18[slb + m]);
        if (d1 >= curMaxTotal) return;
      }
      return;
    }
    const next = NEXT1[last];
    const nrem = togo - 1;
    const totRem = curMaxTotal - 1 - (depth + 1);
    const checkCorner = totRem <= CORNER_THRESH;
    const hsh = h << 2;

    for (let i = 0; i < next.length; i++) {
      const m = next[i];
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
      dfs(depth + 1, nrem, nfs, ns, ntw, nh, ncp, nsl, MOVE_FACE[m]);
      if (aborted || d1 >= curMaxTotal) return;
    }
  }

  dfs(0, d1, fs0, s0, tw0, h0, cp0, sl0, 6);
  return { sol: bestSol, nodes };
}

type DirCube = { isInv: boolean; ax: number; cube: Cubie };

function runG1Stage(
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

// ----------------------------------------------------------------- T1 search
const _t1Path = new Uint8Array(24);
const _p1Mvs = new Uint8Array(12);
const _t1CpA = new Int8Array(8);
const _t1CpB = new Int8Array(8);
const _t1CoA = new Int8Array(8);
const _t1CoB = new Int8Array(8);
const _t1EpA = new Int8Array(12);
const _t1EpB = new Int8Array(12);
const _t1ChkCpA = new Int8Array(8);
const _t1ChkCpB = new Int8Array(8);
const _t1ChkCoA = new Int8Array(8);
const _t1ChkCoB = new Int8Array(8);
const _t1ChkEpA = new Int8Array(12);
const _t1ChkEpB = new Int8Array(12);
const _f4Ep = new Int8Array(12);
const _icp = new Int8Array(8);
const _ico = new Int8Array(8);
const _iep = new Int8Array(12);

function t1IDAFast(
  baseCp: Int8Array,
  baseCo: Int8Array,
  baseEp: Int8Array,
  d1: number,
  tw0: number,
  c0: number,
  cs0: number,
  hC: number,
  s30: number,
  s3s0: number,
  h3: number,
  se0: number,
  ses0: number,
  hSE: number,
  tsRaw: number,
  maxK: number,
  lastFace: number,
  nodeCap: number,
): { sol: number[] | null; nodes: number } {
  // 1) Replay CORNERS only via ping-pong (zero .set() inside loop!) and check T1_3ST(F4)
  let cCp = _t1CpA; let nCp = _t1CpB;
  let cCo = _t1CoA; let nCo = _t1CoB;
  cCp.set(baseCp); cCo.set(baseCo);
  for (let k = 0; k < d1; k++) {
    const mk = _p1Mvs[k];
    const mcp = MOV_CP[mk];
    const mco = MOV_CO[mk];
    for (let j = 0; j < 8; j++) { const ci = mcp[j]; nCp[j] = cCp[ci]; nCo[j] = MOD3_6[cCo[ci] + mco[j]]; }
    const tc = cCp; cCp = nCp; nCp = tc;
    const to = cCo; cCo = nCo; nCo = to;
  }
  const twf0 = twistF4Of(cCp, cCo);
  const p3f = T1_3ST_R2S[TS_F4[tsRaw]];
  const s3f0 = p3f >>> 3;
  const s3fs0 = p3f & 7;
  const h3f = T1_3ST_D[s3f0 * 2187 + TW_CONJ8[(twf0 << 3) | s3fs0]];
  if (h3f > maxK) return { sol: null, nodes: 0 };

  // 2) Replay EDGES via ping-pong and check T1_SFT(M)
  let cEp = _t1EpA; let nEp = _t1EpB;
  cEp.set(baseEp);
  for (let k = 0; k < d1; k++) {
    const mep = MOV_EP[_p1Mvs[k]];
    for (let j = 0; j < 12; j++) nEp[j] = cEp[mep[j]];
    const te = cEp; cEp = nEp; nEp = te;
  }
  for (let i2 = 0; i2 < 12; i2++) _f4Ep[i2] = F4_ESM[cEp[F4_ESI[i2]]];
  const pSM = T1_SFT_R2S[sliceFullOf(_f4Ep)];
  const sm0 = pSM >>> 3;
  const sms0 = pSM & 7;
  const hSM = T1_SFT_D[sm0 * 2187 + TW_CONJ8[(twf0 << 3) | sms0]];
  if (hSM > maxK) return { sol: null, nodes: 0 };

  let h0 = hC > h3 ? hC : h3;
  if (h3f > h0) h0 = h3f;
  if (hSE > h0) h0 = hSE;
  if (hSM > h0) h0 = hSM;

  // 3) Inverse 4-PDB filter (skip for maxK >= 11 where P(inv <= 11) > 99.9%)
  if (maxK <= 10) {
    for (let i = 0; i < 8; i++) { const c = cCp[i]; _icp[c] = i; _ico[c] = INV_CO[cCo[i]]; }
    for (let i = 0; i < 12; i++) _iep[cEp[i]] = i;
    const twi = twistOf(_ico);
    const its = threeSliceOf(_iep);
    const pi3 = T1_3ST_R2S[its];
    const hi3 = T1_3ST_D[(pi3 >>> 3) * 2187 + TW_CONJ8[(twi << 3) | (pi3 & 7)]];
    if (hi3 > maxK) return { sol: null, nodes: 0 };
    const twif = twistF4Of(_icp, _ico);
    const pi3f = T1_3ST_R2S[TS_F4[its]];
    const hi3f = T1_3ST_D[(pi3f >>> 3) * 2187 + TW_CONJ8[(twif << 3) | (pi3f & 7)]];
    if (hi3f > maxK) return { sol: null, nodes: 0 };
    const piSE = T1_SFT_R2S[sliceFullOf(_iep)];
    const hiSE = T1_SFT_D[(piSE >>> 3) * 2187 + TW_CONJ8[(twi << 3) | (piSE & 7)]];
    if (hiSE > maxK) return { sol: null, nodes: 0 };
    for (let i2 = 0; i2 < 12; i2++) _f4Ep[i2] = F4_ESM[_iep[F4_ESI[i2]]];
    const piSM = T1_SFT_R2S[sliceFullOf(_f4Ep)];
    const hiSM = T1_SFT_D[(piSM >>> 3) * 2187 + TW_CONJ8[(twif << 3) | (piSM & 7)]];
    if (hiSM > maxK) return { sol: null, nodes: 0 };
    if (hi3 > h0) h0 = hi3;
    if (hi3f > h0) h0 = hi3f;
    if (hiSE > h0) h0 = hiSE;
    if (hiSM > h0) h0 = hiSM;
  }

  const cM = T1_C8_M; const cD = T1_C8_D;
  const t3M = T1_3ST_M; const t3D = T1_3ST_D;
  const sfM = T1_SFT_M; const sfD = T1_SFT_D;
  let nodes = 0;
  let aborted = false;
  let foundLen = -1;

  function dfs(
    depth: number,
    rem: number,
    tw: number,
    twf: number,
    c: number,
    cs: number,
    s3: number,
    s3s: number,
    s3f: number,
    s3fs: number,
    se: number,
    ses: number,
    sm: number,
    sms: number,
    last: number,
  ): boolean {
    nodes++;
    if (nodes > nodeCap) { aborted = true; return false; }
    if (rem === 0) {
      let ac = _t1ChkCpA; let bc = _t1ChkCpB;
      let ao = _t1ChkCoA; let bo = _t1ChkCoB;
      let ae = _t1ChkEpA; let be = _t1ChkEpB;
      ac.set(cCp); ao.set(cCo); ae.set(cEp);
      for (let k = 0; k < depth; k++) {
        const mk = _t1Path[k];
        const mcp = MOV_CP[mk];
        const mco = MOV_CO[mk];
        const mep = MOV_EP[mk];
        for (let j = 0; j < 8; j++) { const ci = mcp[j]; bc[j] = ac[ci]; bo[j] = MOD3_6[ao[ci] + mco[j]]; }
        for (let j = 0; j < 12; j++) be[j] = ae[mep[j]];
        const tc = ac; ac = bc; bc = tc;
        const to = ao; ao = bo; bo = to;
        const te = ae; ae = be; be = te;
      }
      for (let j = 0; j < 8; j++) if (ac[j] !== j || ao[j] !== 0) return false;
      for (let j = 0; j < 12; j++) if (ae[j] !== j) return false;
      foundLen = depth;
      return true;
    }
    const next = NEXT_T1[last];
    const tb = tw * 14; const tfb = twf * 14;
    const cb = c * 14; const csb = cs * 14;
    const b3 = s3 * 14; const s3b = s3s * 14;
    const b3f = s3f * 14; const s3fb = s3fs * 14;
    const bse = se * 14; const seb = ses * 14;
    const bsm = sm * 14; const smb = sms * 14;
    if (rem === 1) {
      // Exact terminal fast path: solved state requires twist=0 and class 0 in all PDBs — zero large PDB lookups!
      for (let i = 0; i < next.length; i++) {
        const ti = next[i];
        if (TWM14[tb + ti] !== 0) continue;
        if ((cM[cb + S8_MCONJ[csb + ti]] >>> 3) !== 0) continue;
        if ((t3M[b3 + S8_MCONJ[s3b + ti]] >>> 3) !== 0) continue;
        const tif = T1_F4[ti];
        if (TWM14[tfb + tif] !== 0) continue;
        if ((t3M[b3f + S8_MCONJ[s3fb + tif]] >>> 3) !== 0) continue;
        if ((sfM[bse + S8_MCONJ[seb + ti]] >>> 3) !== 0) continue;
        if ((sfM[bsm + S8_MCONJ[smb + tif]] >>> 3) !== 0) continue;
        const mv = T1_MOVES[ti];
        _t1Path[depth] = mv;
        if (dfs(depth + 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, MOVE_FACE[mv])) return true;
        if (aborted) return false;
      }
      return false;
    }
    const nrem = rem - 1;
    for (let i = 0; i < next.length; i++) {
      const ti = next[i];
      const ntw = TWM14[tb + ti];
      const pcn = cM[cb + S8_MCONJ[csb + ti]];
      const nc = pcn >>> 3;
      const ncs = S8_MULT[((pcn & 7) << 3) | cs];
      if (cD[nc * 2187 + TW_CONJ8[(ntw << 3) | ncs]] > nrem) continue;

      const p3n = t3M[b3 + S8_MCONJ[s3b + ti]];
      const ns3 = p3n >>> 3;
      const ns3s = S8_MULT[((p3n & 7) << 3) | s3s];
      if (t3D[ns3 * 2187 + TW_CONJ8[(ntw << 3) | ns3s]] > nrem) continue;

      const tif = T1_F4[ti];
      const ntwf = TWM14[tfb + tif];
      const p3fn = t3M[b3f + S8_MCONJ[s3fb + tif]];
      const ns3f = p3fn >>> 3;
      const ns3fs = S8_MULT[((p3fn & 7) << 3) | s3fs];
      if (t3D[ns3f * 2187 + TW_CONJ8[(ntwf << 3) | ns3fs]] > nrem) continue;

      const psen = sfM[bse + S8_MCONJ[seb + ti]];
      const nse = psen >>> 3;
      const nses = S8_MULT[((psen & 7) << 3) | ses];
      if (sfD[nse * 2187 + TW_CONJ8[(ntw << 3) | nses]] > nrem) continue;

      const psmn = sfM[bsm + S8_MCONJ[smb + tif]];
      const nsm = psmn >>> 3;
      const nsms = S8_MULT[((psmn & 7) << 3) | sms];
      if (sfD[nsm * 2187 + TW_CONJ8[(ntwf << 3) | nsms]] > nrem) continue;

      const mv = T1_MOVES[ti];
      _t1Path[depth] = mv;
      if (dfs(depth + 1, nrem, ntw, ntwf, nc, ncs, ns3, ns3s, ns3f, ns3fs, nse, nses, nsm, nsms, MOVE_FACE[mv])) {
        return true;
      }
      if (aborted) return false;
    }
    return false;
  }

  for (let k = h0; k <= maxK; k++) {
    if (dfs(0, k, tw0, twf0, c0, cs0, s30, s3s0, s3f0, s3fs0, se0, ses0, sm0, sms0, lastFace)) {
      return { sol: Array.from(_t1Path.slice(0, foundLen)), nodes };
    }
    if (aborted) break;
  }
  return { sol: null, nodes };
}

function runT1Stage(
  dir: DirCube,
  rLen: number,
  d1: number,
  capK: number,
  leafNodeCap: number,
  getBestLen: () => number,
  onFound: (sol: number[], suffix: number[], dir: DirCube) => void,
  workBudget: number,
): number {
  let work = 0;
  rCp[0].set(dir.cube.cp);
  rCo[0].set(dir.cube.co);
  rEp[0].set(dir.cube.ep);
  rEo[0].set(dir.cube.eo);
  let curBaseCp = rCp[0];
  let curBaseCo = rCo[0];
  let curBaseEp = rEp[0];

  function checkT1Leaf(tw: number, cp: number, ts: number, sl: number, last: number): void {
    if (work >= workBudget) return;
    let maxK = getBestLen() - 1 - rLen - d1;
    if (maxK > capK) maxK = capK;
    if (maxK < 0) return;
    work += T1_LEAF_UNIT;
    const pC = T1_C8_R2S[cp];
    const c0 = pC >>> 3; const cs0 = pC & 7;
    const hC = T1_C8_D[c0 * 2187 + TW_CONJ8[(tw << 3) | cs0]];
    if (hC > maxK) return;
    const p3 = T1_3ST_R2S[ts];
    const s30 = p3 >>> 3; const s3s0 = p3 & 7;
    const h3 = T1_3ST_D[s30 * 2187 + TW_CONJ8[(tw << 3) | s3s0]];
    if (h3 > maxK) return;
    const pSE = T1_SFT_R2S[sl];
    const se0 = pSE >>> 3; const ses0 = pSE & 7;
    const hSE = T1_SFT_D[se0 * 2187 + TW_CONJ8[(tw << 3) | ses0]];
    if (hSE > maxK) return;

    work += T1_REPLAY_UNIT;
    if (work >= workBudget) return;
    const remNodes = (((workBudget - work) / T1_NODE_UNIT) | 0) + 1;
    const nCap = remNodes < leafNodeCap ? remNodes : leafNodeCap;
    const res = t1IDAFast(
      curBaseCp, curBaseCo, curBaseEp, d1, tw,
      c0, cs0, hC, s30, s3s0, h3, se0, ses0, hSE,
      ts, maxK, last, nCap,
    );
    work += res.nodes * T1_NODE_UNIT;
    if (res.sol) {
      const full = Array.from(_p1Mvs.slice(0, d1)).concat(res.sol);
      const suffix: number[] = [];
      for (let i = rLen - 1; i >= 0; i--) suffix.push(rMoves[i]);
      onFound(full, suffix, dir);
    }
  }

  function p1DFS(depth: number, togo: number, fl: number, tw: number, cp: number, ts: number, sl: number, last: number): void {
    if (work >= workBudget) return;
    const next = NEXT1[last];
    const fb = fl * 18;
    const tb = tw * 18;
    const cb = cp * 18;
    const tsb = ts * 18;
    const slb = sl * 18;
    if (togo === 2) {
      for (let i = 0; i < next.length; i++) {
        const m = next[i];
        const nfl = FLM[fb + m];
        if (nfl === FLIP_F) {
          const mf = MOVE_FACE[m];
          if (mf === 2 || mf === 5) continue;
          const tw1 = TWM[tb + m]; const cp1 = CPM18[cb + m]; const ts1 = TSM18[tsb + m]; const sl1 = SLM18[slb + m];
          _p1Mvs[depth] = m;
          const tb1 = tw1 * 18; const cb1 = cp1 * 18; const tsb1 = ts1 * 18; const slb1 = sl1 * 18;
          _p1Mvs[depth + 1] = 6; checkT1Leaf(TWM[tb1 + 6], CPM18[cb1 + 6], TSM18[tsb1 + 6], SLM18[slb1 + 6], 2);
          _p1Mvs[depth + 1] = 8; checkT1Leaf(TWM[tb1 + 8], CPM18[cb1 + 8], TSM18[tsb1 + 8], SLM18[slb1 + 8], 2);
          if (work >= workBudget || rLen + d1 >= getBestLen()) return;
        } else if (nfl === FLIP_B) {
          const mf = MOVE_FACE[m];
          if (mf === 5) continue;
          const tw1 = TWM[tb + m]; const cp1 = CPM18[cb + m]; const ts1 = TSM18[tsb + m]; const sl1 = SLM18[slb + m];
          _p1Mvs[depth] = m;
          const tb1 = tw1 * 18; const cb1 = cp1 * 18; const tsb1 = ts1 * 18; const slb1 = sl1 * 18;
          _p1Mvs[depth + 1] = 15; checkT1Leaf(TWM[tb1 + 15], CPM18[cb1 + 15], TSM18[tsb1 + 15], SLM18[slb1 + 15], 5);
          _p1Mvs[depth + 1] = 17; checkT1Leaf(TWM[tb1 + 17], CPM18[cb1 + 17], TSM18[tsb1 + 17], SLM18[slb1 + 17], 5);
          if (work >= workBudget || rLen + d1 >= getBestLen()) return;
        }
      }
      return;
    }
    const nrem = togo - 1;
    for (let i = 0; i < next.length; i++) {
      const m = next[i];
      const nfl = FLM[fb + m];
      if (FLIP_PRUN_NT1[nfl] > nrem) continue;
      _p1Mvs[depth] = m;
      p1DFS(depth + 1, nrem, nfl, TWM[tb + m], CPM18[cb + m], TSM18[tsb + m], SLM18[slb + m], MOVE_FACE[m]);
      if (work >= workBudget || rLen + d1 >= getBestLen()) return;
    }
  }

  function startP1(cpArr: Int8Array, coArr: Int8Array, epArr: Int8Array, eoArr: Int8Array): void {
    work++;
    if (work >= workBudget) return;
    const fl0 = flipOf(eoArr);
    if (d1 === 0) {
      if (fl0 !== 0) return;
      curBaseCp = cpArr; curBaseCo = coArr; curBaseEp = epArr;
      checkT1Leaf(twistOf(coArr), cornerPermOf(cpArr), threeSliceOf(epArr), sliceFullOf(epArr), 6);
      return;
    }
    if (d1 === 1) {
      if (fl0 !== FLIP_F && fl0 !== FLIP_B) return;
      curBaseCp = cpArr; curBaseCo = coArr; curBaseEp = epArr;
      const tw0 = twistOf(coArr); const cp0 = cornerPermOf(cpArr);
      const ts0 = threeSliceOf(epArr); const sl0 = sliceFullOf(epArr);
      const tb = tw0 * 18; const cb = cp0 * 18; const tsb = ts0 * 18; const slb = sl0 * 18;
      if (fl0 === FLIP_F) {
        _p1Mvs[0] = 6; checkT1Leaf(TWM[tb + 6], CPM18[cb + 6], TSM18[tsb + 6], SLM18[slb + 6], 2);
        _p1Mvs[0] = 8; checkT1Leaf(TWM[tb + 8], CPM18[cb + 8], TSM18[tsb + 8], SLM18[slb + 8], 2);
      } else {
        _p1Mvs[0] = 15; checkT1Leaf(TWM[tb + 15], CPM18[cb + 15], TSM18[tsb + 15], SLM18[slb + 15], 5);
        _p1Mvs[0] = 17; checkT1Leaf(TWM[tb + 17], CPM18[cb + 17], TSM18[tsb + 17], SLM18[slb + 17], 5);
      }
      return;
    }
    if (FLIP_PRUN_NT1[fl0] > d1) return;
    curBaseCp = cpArr; curBaseCo = coArr; curBaseEp = epArr;
    p1DFS(0, d1, fl0, twistOf(coArr), cornerPermOf(cpArr), threeSliceOf(epArr), sliceFullOf(epArr), 6);
  }

  function recR(depth: number, nextFace: number): void {
    if (work >= workBudget || rLen + d1 >= getBestLen()) return;
    const cand = depth === rLen - 1 ? PREV_NON_T1[nextFace] : PREV1[nextFace];
    const pCp = rCp[depth]; const pCo = rCo[depth]; const pEp = rEp[depth]; const pEo = rEo[depth];
    const nCp = rCp[depth + 1]; const nCo = rCo[depth + 1]; const nEp = rEp[depth + 1]; const nEo = rEo[depth + 1];
    for (let i = 0; i < cand.length; i++) {
      const m = cand[i];
      const mcp = MOV_CP[m]; const mco = MOV_CO[m]; const mep = MOV_EP[m]; const meo = MOV_EO[m];
      for (let j = 0; j < 8; j++) { const c = pCp[j]; nCp[j] = mcp[c]; nCo[j] = MOD3_6[mco[c] + pCo[j]]; }
      for (let j = 0; j < 12; j++) { const e = pEp[j]; nEp[j] = mep[e]; nEo[j] = meo[e] ^ pEo[j]; }
      rMoves[depth] = m;
      if (depth === rLen - 1) startP1(nCp, nCo, nEp, nEo);
      else recR(depth + 1, MOVE_FACE[m]);
      if (work >= workBudget || rLen + d1 >= getBestLen()) return;
    }
  }

  if (rLen === 0) startP1(rCp[0], rCo[0], rEp[0], rEo[0]);
  else recR(0, 6);
  return work;
}

// ------------------------------------------ unified dual-subgroup batch solver
const STAGES_G1_S12: [number, number, number][] = [
  [0, 0, 11], [1, 0, 10], [2, 0, 9], [3, 0, 8], [4, 0, 7],
  [0, 12, 12], [1, 11, 11], [2, 10, 10], [3, 9, 9], [4, 8, 8], [5, 0, 7],
];

type G1Stage = { tier: number; r: number; minD1: number; maxD1: number; dirCap: number };
type T1Stage = { tier: number; S: number; r: number; capK: number; leafCap: number; dirCap: number };

const G1_PASS2_STAGES: G1Stage[] = [
  // G1 Tier 0: S = 13 (r = 0..5, cheapest first)
  { tier: 0, r: 4, minD1: 9, maxD1: 9, dirCap: 2100000 },
  { tier: 0, r: 3, minD1: 10, maxD1: 10, dirCap: 2100000 },
  { tier: 0, r: 2, minD1: 11, maxD1: 11, dirCap: 2100000 },
  { tier: 0, r: 1, minD1: 12, maxD1: 12, dirCap: 2100000 },
  { tier: 0, r: 5, minD1: 8, maxD1: 8, dirCap: 2400000 },
  { tier: 0, r: 0, minD1: 13, maxD1: 13, dirCap: 2100000 },
  // G1 Tier 1: r = 6, d1 <= 7
  { tier: 1, r: 6, minD1: 0, maxD1: 7, dirCap: 3500000 },
  // G1 Tier 2: S = 14 if work remains
  { tier: 2, r: 4, minD1: 10, maxD1: 10, dirCap: 3000000 },
  { tier: 2, r: 3, minD1: 11, maxD1: 11, dirCap: 3000000 },
  { tier: 2, r: 2, minD1: 12, maxD1: 12, dirCap: 3000000 },
  { tier: 2, r: 5, minD1: 9, maxD1: 9, dirCap: 3000000 },
  { tier: 2, r: 1, minD1: 13, maxD1: 13, dirCap: 3000000 },
  { tier: 2, r: 0, minD1: 14, maxD1: 14, dirCap: 3000000 },
];

const T1_PASS2_STAGES: T1Stage[] = [
  // T1 Tier 0: S = 7, S = 6, S = 5 (capK = 11, highest pts/sec)
  { tier: 0, S: 7, r: 3, capK: 11, leafCap: 50000, dirCap: 6000000 },
  { tier: 0, S: 7, r: 2, capK: 11, leafCap: 50000, dirCap: 6000000 },
  { tier: 0, S: 7, r: 1, capK: 11, leafCap: 50000, dirCap: 6000000 },
  { tier: 0, S: 7, r: 0, capK: 11, leafCap: 50000, dirCap: 8000000 },
  { tier: 0, S: 6, r: 3, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 6, r: 2, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 6, r: 1, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 6, r: 0, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 5, r: 2, capK: 11, leafCap: 50000, dirCap: 3000000 },
  { tier: 0, S: 5, r: 1, capK: 11, leafCap: 50000, dirCap: 3000000 },
  { tier: 0, S: 5, r: 0, capK: 11, leafCap: 50000, dirCap: 3000000 },
  // T1 Tier 1: S = 8 (capK = 10)
  { tier: 1, S: 8, r: 4, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 3, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 2, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 1, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 0, capK: 10, leafCap: 50000, dirCap: 6000000 },
];

// Unified priority ordering across G1 & T1 by expected points per second:
//   0: G1 S=13 on >=19 cubes (drops ~50% of 19mv cubes before T1 runs!)
//   1: T1 S=7,6,5 on 17..18 cubes (0.1-1.0 s/cube, huge pts/sec!)
//   2: G1 S=13 r=4 (cheapest single G1 S=13 stage, ~0.75 s/cube) on 18mv cubes
//   3: T1 S=7 on remaining >=19 cubes (~3.5-5 s/cube, cracks G1-missed 19mv cubes!)
//   4: G1 S=13 (r=3,2,1,5,0) on remaining 18mv cubes
//   5: T1 S=8 on 17..18 cubes (0.4-1.4 s/cube)
//   6: G1 S=13 on 17mv cubes
//   7: G1 r=6 on >=17 cubes
//   8: T1 S=8 on remaining >=19 cubes
//   9: G1 S=13 & r=6 on 16mv cubes
//  10: G1 S=14 on >=17 cubes
//  11: G1 S=14 on 16mv cubes
function g1EffTier(stg: G1Stage, bestLen: number): number {
  if (bestLen <= 16) return stg.tier === 2 ? 11 : 9;
  if (stg.tier === 0) {
    if (bestLen >= 19) return 0;
    if (bestLen === 18) return stg.r === 4 ? 2 : 4;
    return 6;
  }
  if (stg.tier === 1) return 7;
  return 10;
}

function t1EffTier(stg: T1Stage, bestLen: number): number {
  if (bestLen <= 16) return 99;
  if (stg.tier === 0) return bestLen >= 19 ? 3 : 1;
  return bestLen >= 19 ? 8 : 5;
}

// Total deterministic work budget per cube (Pass 1 + Pass 2 G1+T1 combined):
// 23,500,000 units/cube = 235M units for 10 cubes (~32-34s search + ~6.6s build ~ 38-41s).
const WORK_PER_CUBE = 23500000;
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
    for (const [rLen, minD1, maxD1] of STAGES_G1_S12) {
      if (minD1 + rLen >= st.bestLen) continue;
      for (const dir of st.dirs) {
        const used = runG1Stage(dir, rLen, minD1, maxD1, () => st.bestLen, onFound, PASS1_DIR_CAP);
        remWork -= used;
      }
    }
    // Safety fallback: if a rare cube had no <23 solution in S<=12, widen to 31 on r=0
    if (st.bestSol === null) {
      st.bestLen = 31;
      for (const dir of st.dirs) {
        if (st.bestSol !== null) break;
        const used = runG1Stage(dir, 0, 0, 12, () => st.bestLen, onFound, 3000000);
        remWork -= used;
      }
    }
  }

  // Pass 2: Spend remaining global work budget deterministically across independent G1 & T1
  // stage cursors, prioritized by (effTier ASC, bestLen DESC, stageIdx ASC, index ASC).
  const g1Idx = new Int32Array(states.length);
  const t1Idx = new Int32Array(states.length);
  while (remWork > 0) {
    let bestI = -1;
    let bestKind = 0; // 0 = G1, 1 = T1
    let bestEffTier = 99;
    let bestStagePos = 0;

    for (let i = 0; i < states.length; i++) {
      const len = states[i].bestLen;
      if (len <= 15) continue;

      // Advance G1 cursor past stages that cannot beat current bestLen
      while (g1Idx[i] < G1_PASS2_STAGES.length) {
        const g = G1_PASS2_STAGES[g1Idx[i]];
        if (g.minD1 + g.r >= len) { g1Idx[i]++; continue; }
        break;
      }
      if (g1Idx[i] < G1_PASS2_STAGES.length) {
        const eff = g1EffTier(G1_PASS2_STAGES[g1Idx[i]], len);
        if (
          bestI < 0 ||
          eff < bestEffTier ||
          (eff === bestEffTier && len > states[bestI].bestLen) ||
          (eff === bestEffTier && len === states[bestI].bestLen && g1Idx[i] < bestStagePos)
        ) {
          bestI = i; bestKind = 0; bestEffTier = eff; bestStagePos = g1Idx[i];
        }
      }

      // Advance T1 cursor past stages whose maxK exceeds capK or cannot beat bestLen
      if (len >= 17) {
        while (t1Idx[i] < T1_PASS2_STAGES.length) {
          const t = T1_PASS2_STAGES[t1Idx[i]];
          if (len - 1 - t.S > t.capK || t.S >= len) { t1Idx[i]++; continue; }
          break;
        }
        if (t1Idx[i] < T1_PASS2_STAGES.length) {
          const eff = t1EffTier(T1_PASS2_STAGES[t1Idx[i]], len);
          if (
            eff < 99 && (
              bestI < 0 ||
              eff < bestEffTier ||
              (eff === bestEffTier && len > states[bestI].bestLen) ||
              (eff === bestEffTier && len === states[bestI].bestLen && t1Idx[i] < bestStagePos)
            )
          ) {
            bestI = i; bestKind = 1; bestEffTier = eff; bestStagePos = t1Idx[i];
          }
        }
      }
    }

    if (bestI < 0) break;
    const st = states[bestI];
    const onFound = makeOnFound(st);

    if (bestKind === 0) {
      const stg = G1_PASS2_STAGES[g1Idx[bestI]++];
      if (stg.minD1 + stg.r >= st.bestLen) continue;
      for (const dir of st.dirs) {
        if (remWork <= 0) break;
        const cap = remWork < stg.dirCap ? remWork : stg.dirCap;
        const used = runG1Stage(dir, stg.r, stg.minD1, stg.maxD1, () => st.bestLen, onFound, cap);
        remWork -= used;
      }
    } else {
      const stg = T1_PASS2_STAGES[t1Idx[bestI]++];
      const d1 = stg.S - stg.r;
      if (st.bestLen - 1 - stg.S > stg.capK || stg.S >= st.bestLen) continue;
      for (const dir of st.dirs) {
        if (remWork <= 0) break;
        if (stg.r === d1 && dir.isInv) continue;
        if (st.bestLen - 1 - stg.S > stg.capK || stg.S >= st.bestLen) break;
        const cap = remWork < stg.dirCap ? remWork : stg.dirCap;
        const used = runT1Stage(dir, stg.r, d1, stg.capK, stg.leafCap, () => st.bestLen, onFound, cap);
        remWork -= used;
      }
    }
  }

  for (const st of states) results.set(st.id, st.bestSol ?? []);
  return results;
}

// ---------------------------------------------------------------------- main
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildG1Tables();
buildT1Tables();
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
