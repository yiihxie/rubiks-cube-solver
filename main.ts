// Rubik's Cube near-optimal triple-subgroup MITM solver (G1-MITM + T1-RouteM + URF-MITM):
//   1. Sliding G1 Window (<U,D,R2,L2,F2,B2>, 10-move subgroup, 3 axes x 2 dirs, r=0..6, S<=14)
//      with 16-fold D4h symmetry-reduced exact Phase-1 FlipSliceTwist (140.9M sym states
//      packed into 2-bit mod-3 with cap sentinel v=3 + 1-bit LE7/LE8), static 5-bit
//      bidirectional Phase-1 MITM backward table B_G1(b=6) + 128 KB L2 Bloom filter with
//      direct togo=7 FST2-bypass, L1/L2 micro-pruning, and exact 8-Corner PDB + CSLICE_MIN.
//   2. Sliding Thistlethwaite T1 Window (<U,D,R,L,F2,B2>, 14-move subgroup, 3 axes x 2 dirs,
//      r=0..4) with 8-fold D2h symmetry-reduced T1-exact PDBs (T1_CORNER8, T1_3SLICE_TWIST,
//      T1_SLICEFULL_TWIST, ~24 MB total), pure-FLM Phase-1, L1-first min-distance pruning,
//      zero-cubie-replay F4-mapped IDA*, and 9-PDB fwd+inv leaf pruning.
//   3. Sliding URF Window (<U,R,F>, 9-move subgroup, 8 corners x 2 dirs, r=0..5) with
//      static 5-bit bidirectional Phase-1 MITM backward table B_URF(b=5), exact CORNER7_URF
//      and EDGE6_URF PDBs, and fast unrolled URF IDA*.
//   4. Unified deterministic global work-budget priority scheduler across G1, T1 & URF
//      including MITM-enabled G1 S=14 rescue on stubborn >=19-move cubes.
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
const NON_URF_MOVES = new Uint8Array([9, 10, 11, 12, 13, 14, 15, 16, 17]);

type UrfRot = { rotFacelets: (s: string) => string; moveBack: Uint8Array };
function buildUrfRotations8(): UrfRot[] {
  const posKey = (n: number[], p: number[]): string => `${n[0]},${n[1]},${n[2]}|${p[0]},${p[1]},${p[2]}`;
  const keyToIdx = new Map<string, number>();
  const idxInfo: [number[], number[]][] = [];
  for (let f = 0; f < 6; f++) {
    const [n, ri, dn] = FACE_BASIS[f];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const dr = r - 1; const dc = c - 1;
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
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const cross = (a: number[], b: number[]): number[] => [
    a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: number[], b: number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const seen = new Set<string>();
  const out: UrfRot[] = [];
  for (const x of dirs) {
    for (const y of dirs) {
      if (dot(x, y) !== 0) continue;
      const z = cross(x, y);
      const rx = [-x[0] - y[0] - z[0], -x[1] - y[1] - z[1], -x[2] - y[2] - z[2]];
      const key = rx.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const rotVec = (v: number[]): number[] => [
        x[0] * v[0] + y[0] * v[1] + z[0] * v[2],
        x[1] * v[0] + y[1] * v[1] + z[1] * v[2],
        x[2] * v[0] + y[2] * v[1] + z[2] * v[2],
      ];
      const faceMap = new Int8Array(6);
      const colorMap = new Array<string>(6);
      for (let f = 0; f < 6; f++) {
        const rn = rotVec(FACE_BASIS[f][0]);
        for (let f2 = 0; f2 < 6; f2++) {
          if (FACE_BASIS[f2][0][0] === rn[0] && FACE_BASIS[f2][0][1] === rn[1] && FACE_BASIS[f2][0][2] === rn[2]) {
            faceMap[f] = f2; colorMap[f] = FACES[f2]; break;
          }
        }
      }
      const perm = new Int8Array(54);
      for (let i = 0; i < 54; i++) { const [n, p] = idxInfo[i]; perm[i] = keyToIdx.get(posKey(rotVec(n), rotVec(p)))!; }
      const invPerm = new Int8Array(54);
      for (let i = 0; i < 54; i++) invPerm[perm[i]] = i;
      const rotFacelets = (s: string): string => {
        const a = new Array<string>(54);
        for (let i = 0; i < 54; i++) a[i] = colorMap[FACES.indexOf(s[invPerm[i]])];
        return a.join('');
      };
      const moveBack = new Uint8Array(18);
      for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) moveBack[faceMap[f] * 3 + p] = f * 3 + p;
      out.push({ rotFacelets, moveBack });
    }
  }
  return out;
}
const ROTS_8 = buildUrfRotations8();

function buildRotF4Fast(): {
  t1MoveMap: Uint8Array;
  move18Map: Uint8Array;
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
  const move18Map = new Uint8Array(18);
  for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) move18Map[f * 3 + p] = faceMap[f] * 3 + p;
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
  return { t1MoveMap, move18Map, cSlotInv, cCoTable, eSlotMap, eSlotInv };
}

const F4 = buildRotF4Fast();
const F4_CSINV = F4.cSlotInv;
const F4_CCO = F4.cCoTable;
const F4_ESM = F4.eSlotMap;
const F4_ESI = F4.eSlotInv;
const T1_F4 = F4.t1MoveMap;
const F4_M18 = F4.move18Map;

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const FACT7 = [1, 1, 2, 6, 24, 120, 720, 5040];
const CNK: Int32Array[] = [];
const CNK8: Int32Array[] = [];
const CNK7: Int32Array[] = [];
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
for (let n = 0; n <= 7; n++) {
  CNK7.push(new Int32Array(4));
  CNK7[n][0] = 1;
  for (let k = 1; k <= Math.min(n, 3); k++) CNK7[n][k] = CNK7[n - 1][k - 1] + CNK7[n - 1][k];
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
const POP9 = new Uint8Array(512);
for (let i = 1; i < 512; i++) POP9[i] = POP9[i >> 1] + (i & 1);
const MASK9_LT = new Uint16Array([0, 1, 3, 7, 15, 31, 63, 127, 255]);
const IS_M_EDGE = new Uint8Array([0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0]);
const IS_L_CORNER = new Uint8Array([0, 1, 1, 0, 0, 1, 1, 0]);
const C7_SLOTS = [0, 1, 2, 3, 4, 5, 7];
const C7_IDX = new Int8Array(8).fill(-1);
for (let i = 0; i < 7; i++) C7_IDX[C7_SLOTS[i]] = i;
const E9_SLOTS = [0, 1, 2, 3, 4, 5, 8, 9, 11];
const E9_IDX = new Int8Array(12).fill(-1);
for (let i = 0; i < 9; i++) E9_IDX[E9_SLOTS[i]] = i;

function u4UnordOf(cp: Int8Array): number {
  const s0 = cp[0] < 4 ? 1 : 0;
  let k = 0; let c = 0;
  for (let i = 1; i < 8; i++) if ((cp[i] < 4 ? 1 : 0) === s0) { k++; c += CNK7[i - 1][k]; }
  return c;
}
function u4UnordF4Of(cp: Int8Array): number {
  const s0 = IS_L_CORNER[cp[F4_CSINV[0]]];
  let k = 0; let c = 0;
  for (let i2 = 1; i2 < 8; i2++) if (IS_L_CORNER[cp[F4_CSINV[i2]]] === s0) { k++; c += CNK7[i2 - 1][k]; }
  return c;
}
function u4UnordToCp(code: number, cp: Int8Array): void {
  let rem = code;
  cp.fill(-1);
  cp[0] = 0;
  let u = 3;
  for (let k = 3; k >= 1; k--) {
    let p = k - 1;
    while (CNK7[p + 1][k] <= rem) p++;
    cp[p + 1] = u--;
    rem -= CNK7[p][k];
  }
  let d = 4;
  for (let i = 0; i < 8; i++) if (cp[i] < 0) cp[i] = d++;
}
function perm7Of(a: Int8Array): number {
  let p = 0;
  for (let i = 0; i < 6; i++) {
    let c = 0; const ai = a[i];
    for (let j = i + 1; j < 7; j++) if (a[j] < ai) c++;
    p += c * FACT7[6 - i];
  }
  return p;
}
function perm7To(p: number, a: Int8Array): void {
  let m = 0x7f;
  for (let i = 0; i < 7; i++) {
    const f = FACT7[6 - i];
    let d = (p / f) | 0; p -= d * f;
    for (let v = 0; v < 7; v++) if (m & (1 << v)) { if (d === 0) { a[i] = v; m ^= 1 << v; break; } d--; }
  }
}
function encE3(p0: number, o0: number, p1: number, o1: number, p2: number, o2: number): number {
  const r1 = p1 > p0 ? p1 - 1 : p1;
  const r2 = p2 - (p2 > p0 ? 1 : 0) - (p2 > p1 ? 1 : 0);
  return ((p0 * 110 + r1 * 10 + r2) << 3) | o0 | (o1 << 1) | (o2 << 2);
}
function encE6FromRegs(e0: number, e1: number, e2: number, e3: number, e4: number, e5: number): number {
  let av = 0x1ff;
  const p0 = e0 >>> 1; let code = POP9[av & MASK9_LT[p0]] * 6720; av ^= 1 << p0;
  const p1 = e1 >>> 1; code += POP9[av & MASK9_LT[p1]] * 840; av ^= 1 << p1;
  const p2 = e2 >>> 1; code += POP9[av & MASK9_LT[p2]] * 120; av ^= 1 << p2;
  const p3 = e3 >>> 1; code += POP9[av & MASK9_LT[p3]] * 20; av ^= 1 << p3;
  const p4 = e4 >>> 1; code += POP9[av & MASK9_LT[p4]] * 4; av ^= 1 << p4;
  const p5 = e5 >>> 1; code += POP9[av & MASK9_LT[p5]];
  return (code << 6) | (e0 & 1) | ((e1 & 1) << 1) | ((e2 & 1) << 2) | ((e3 & 1) << 3) | ((e4 & 1) << 4) | ((e5 & 1) << 5);
}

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
const PREV_NON_URF: Uint8Array[] = [];
const NEXT_T1: Uint8Array[] = [];
const NEXT_URF: Uint8Array[] = [];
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

  const pnu: number[] = [];
  for (let i = 0; i < NON_URF_MOVES.length; i++) {
    const m = NON_URF_MOVES[i];
    const f = MOVE_FACE[m];
    if (last !== 6 && (f === last || f === last + 3)) continue;
    pnu.push(m);
  }
  PREV_NON_URF.push(new Uint8Array(pnu));

  const nu: number[] = [];
  for (let u = 0; u < 9; u++) if (MOVE_FACE[u] !== last) nu.push(u);
  NEXT_URF.push(new Uint8Array(nu));
}

// Shared + G1 + B_G1(6) tables
let SYM_INV: Uint8Array;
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
let CP_TO_U35: Uint8Array;
let CP_TO_U35_F4: Uint8Array;
let CORNER_PRUN: Uint8Array;
let CPM2: Uint16Array;
let EPM2: Uint16Array;
let SPM2: Uint8Array;
let CSLICE: Uint8Array;
let ESLICE: Uint8Array;
let CSLICE_MIN: Uint8Array;
let TW_DIST: Uint8Array;
let FS_DIST: Uint8Array;
let FST2: Uint32Array;
let FST_LE7: Uint32Array;
let FST_LE8: Uint32Array;
const NEXT_H = new Uint8Array(64);
const BG1_BITS = 18;
const BG1_SIZE = 1 << BG1_BITS;
const BG1_MASK = BG1_SIZE - 1;
const BG1_SHIFT = 32 - BG1_BITS;
const BG1_BLOOM_MASK = (1 << 20) - 1;
let BG1_BLOOM: Uint32Array;
let BG1_KEY: Int32Array;
let BG1_OFF: Int32Array;
let BG1_LEN: Uint16Array;
let BG1_VALS: Uint32Array;
const MOV_EP_IDX = MOVES.map((mv) => {
  const a: number[] = [];
  for (let i = 0; i < 12; i++) if (mv.ep[i] !== i) a.push(i);
  return new Uint8Array(a);
});
const MOV_EP_SRC = MOVES.map((mv, mi) => Uint8Array.from(MOV_EP_IDX[mi], (i) => mv.ep[i]));

// T1 + J_T1 tables
let S8_MULT: Uint8Array;
let S8_MCONJ: Uint8Array;
let TWM14: Uint16Array;
let TW_CONJ8: Uint16Array;
let T1_TW_DIST: Uint8Array;
let FLIP_F = 0;
let FLIP_B = 0;
let FLIP_PRUN_NT1: Uint8Array;
let TSM18: Uint16Array;
let TS_F4: Uint16Array;
let T1_C8_R2S: Int32Array;
let T1_C8_M: Int32Array;
let T1_C8_D: Uint8Array;
let T1_C8_MIN: Uint8Array;
let T1_3ST_R2S: Int32Array;
let T1_3ST_M: Int32Array;
let T1_3ST_D: Uint8Array;
let T1_3ST_MIN: Uint8Array;
let T1_SFT_R2S: Int32Array;
let T1_SFT_M: Int32Array;
let T1_SFT_D: Uint8Array;
let T1_SFT_MIN: Uint8Array;

// URF + B_URF(5) tables
let CP_TO_C7P: Int16Array;
let C1M: Uint8Array;
let E1M: Uint8Array;
let E3M: Uint16Array;
let E3_SOLVED = 0;
let BLOCK222_PRUN: Uint8Array;
let C1_SOLVE_MOVE: Int8Array;
let C1_REQ_E3: Uint16Array;
let MOV_INV_CP6: Uint8Array;
let MOV_INV_EP6: Uint8Array;
let MOV_INV_EP7: Uint8Array;
let MOV_INV_EP10: Uint8Array;
let C7P_M: Uint16Array;
let C7O_M: Uint16Array;
let CORNER7_URF: Uint8Array;
let E9_1M: Uint8Array;
let E1_TO_E9: Uint8Array;
let EDGE6_URF: Uint8Array;
let BURF_OFF: Int32Array;
let BURF_VALS: Uint32Array;

function buildG1Tables(scratch: Uint8Array): void {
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
  SYM_INV = new Uint8Array(16);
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
  CP_TO_U35 = new Uint8Array(40320);
  CP_TO_U35_F4 = new Uint8Array(40320);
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
      CP_TO_U35[p] = u4UnordOf(cp);
      CP_TO_U35_F4[p] = u4UnordF4Of(cp);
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
    const qP2 = new Int32Array(scratch.buffer, 0, 40320 * 24);
    const bfsP2 = (moveA: Uint16Array, dist: Uint8Array): void => {
      dist[0] = 0;
      qP2[0] = 0;
      let qh = 0;
      let qt = 1;
      while (qh < qt) {
        const s = qP2[qh++];
        const d = dist[s] + 1;
        const a = (s / 24) | 0;
        const sp = s - a * 24;
        const bA = a * 10;
        const bS = sp * 10;
        for (let g = 0; g < 10; g++) {
          const ns = moveA[bA + g] * 24 + SPM2[bS + g];
          if (dist[ns] === 255) { dist[ns] = d; qP2[qt++] = ns; }
        }
      }
    };
    bfsP2(CPM2, CSLICE);
    bfsP2(EPM2, ESLICE);
    CSLICE_MIN = new Uint8Array(40320);
    for (let c = 0; c < 40320; c++) {
      const b = c * 24;
      let mn = 255;
      for (let sp = 0; sp < 24; sp++) { const v = CSLICE[b + sp]; if (v < mn) mn = v; }
      CSLICE_MIN[c] = mn;
    }
  }

  // Exact L1/L2 micro-pruning tables: TW_DIST (2 KB L1) & FS_DIST (64 KB L2)
  TW_DIST = new Uint8Array(2187).fill(255);
  {
    TW_DIST[0] = 0;
    const q = new Int16Array(2187);
    let qh = 0; let qt = 1;
    while (qh < qt) {
      const u = q[qh++]; const d = TW_DIST[u] + 1; const b = u * 18;
      for (let m = 0; m < 18; m++) { const v = TWM[b + m]; if (TW_DIST[v] === 255) { TW_DIST[v] = d; q[qt++] = v; } }
    }
  }
  FS_DIST = new Uint8Array(nFS).fill(255);
  {
    FS_DIST[0] = 0;
    const q = new Int32Array(scratch.buffer, 0, nFS);
    q[0] = 0;
    let qh = 0; let qt = 1;
    while (qh < qt) {
      const u = q[qh++]; const d = FS_DIST[u] + 1; const b = u * 18;
      for (let m = 0; m < 18; m++) { const v = FSM[b + m] >>> 4; if (FS_DIST[v] === 255) { FS_DIST[v] = d; q[qt++] = v; } }
    }
  }

  // FlipSliceTwist exact 0..9 (capped at 10) inside shared scratch -> 2-bit mod-3 + 1-bit LE7/LE8/LE9
  const N_FST = nFS * 2187;
  const FST = scratch;
  FST.fill(10, 0, N_FST);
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

  const MOD3_FST = new Uint8Array([0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 3, 3, 3]);
  FST2 = new Uint32Array((N_FST + 15) >>> 4);
  FST_LE7 = new Uint32Array((N_FST + 31) >>> 5);
  FST_LE8 = new Uint32Array((N_FST + 31) >>> 5);
  {
    const fw32 = N_FST >>> 5;
    for (let w32 = 0; w32 < fw32; w32++) {
      const b0 = w32 << 5;
      let v2a = 0; let v2b = 0;
      let b7 = 0; let b8 = 0;
      for (let k = 0; k < 16; k++) {
        const d = FST[b0 + k];
        v2a |= MOD3_FST[d] << (k << 1);
        if (d <= 8) { b8 |= 1 << k; if (d <= 7) b7 |= 1 << k; }
      }
      const b1 = b0 + 16;
      for (let k = 0; k < 16; k++) {
        const d = FST[b1 + k];
        v2b |= MOD3_FST[d] << (k << 1);
        if (d <= 8) { b8 |= 1 << (k + 16); if (d <= 7) b7 |= 1 << (k + 16); }
      }
      FST2[w32 << 1] = v2a;
      FST2[(w32 << 1) + 1] = v2b;
      FST_LE7[w32] = b7;
      FST_LE8[w32] = b8;
    }
    for (let i = fw32 << 5; i < N_FST; i++) {
      const d = FST[i];
      FST2[i >>> 4] |= MOD3_FST[d] << ((i & 15) << 1);
      const bit = 1 << (i & 31);
      const w32 = i >>> 5;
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
    NEXT_H[(h << 2) | 3] = 10;
  }

  // Build 5-bit packed static G1 Phase-1 MITM backward table B_G1(b=6) using scratch.buffer (zero extra temp RAM)
  {
    const htKey = new Int32Array(BG1_SIZE).fill(-1);
    const htHead = new Int32Array(scratch.buffer, 0, BG1_SIZE);
    htHead.fill(-1);
    const valSeq = new Uint32Array(scratch.buffer, 2 << 20, 600000);
    const valNext = new Int32Array(scratch.buffer, 5 << 20, 600000);
    let nEntries = 0;
    const qMvs = new Uint8Array(6);
    const bMvs = new Uint8Array(6);

    const addEntry = (key: number, packed: number): void => {
      let slot = (Math.imul(key, 0x9e3779b1) >>> BG1_SHIFT) & BG1_MASK;
      while (true) {
        const k = htKey[slot];
        if (k === -1) {
          htKey[slot] = key;
          const e = nEntries++;
          valSeq[e] = packed;
          valNext[e] = -1;
          htHead[slot] = e;
          return;
        }
        if (k === key) {
          let cur = htHead[slot];
          while (cur !== -1) { if (valSeq[cur] === packed) return; cur = valNext[cur]; }
          const e = nEntries++;
          valSeq[e] = packed;
          valNext[e] = htHead[slot];
          htHead[slot] = e;
          return;
        }
        slot = (slot + 1) & BG1_MASK;
      }
    };

    const dfsB = (depth: number, fs: number, s: number, tw: number, lastFace: number): void => {
      if (depth === 6) {
        const twRep = TWIST_CONJ[(tw << 4) | s];
        const sm = FS_SELF_SYM[fs];
        const mcB = s * 18;
        for (let j = 0; j < 6; j++) bMvs[j] = MOVE_CONJ[mcB + INV_MOVE[qMvs[5 - j]]];
        const p0 = (
          bMvs[0] | (bMvs[1] << 5) | (bMvs[2] << 10) |
          (bMvs[3] << 15) | (bMvs[4] << 20) | (bMvs[5] << 25)
        ) >>> 0;
        addEntry(fs * 2187 + twRep, p0);
        if (sm !== 1) {
          for (let ss = 1; ss < 16; ss++) {
            if (sm & (1 << ss)) {
              const sb = ss * 18;
              const p2 = (
                MOVE_CONJ[sb + bMvs[0]] | (MOVE_CONJ[sb + bMvs[1]] << 5) |
                (MOVE_CONJ[sb + bMvs[2]] << 10) | (MOVE_CONJ[sb + bMvs[3]] << 15) |
                (MOVE_CONJ[sb + bMvs[4]] << 20) | (MOVE_CONJ[sb + bMvs[5]] << 25)
              ) >>> 0;
              addEntry(fs * 2187 + TWIST_CONJ[(twRep << 4) | ss], p2);
            }
          }
        }
        return;
      }
      const next = NEXT1[lastFace];
      const fb = fs * 18; const tb = tw * 18; const ms = s * 18;
      for (let i = 0; i < next.length; i++) {
        const m = next[i];
        const p = FSM[fb + MOVE_CONJ[ms + m]];
        qMvs[depth] = m;
        dfsB(depth + 1, p >>> 4, SYM_MULT[((p & 15) << 4) | s], TWM[tb + m], MOVE_FACE[m]);
      }
    };
    const pInit = FSM[3];
    qMvs[0] = 3;
    dfsB(1, pInit >>> 4, pInit & 15, TWM[3], 1);

    BG1_KEY = htKey;
    BG1_BLOOM = new Uint32Array(1 << 15);
    BG1_OFF = new Int32Array(BG1_SIZE);
    BG1_LEN = new Uint16Array(BG1_SIZE);
    BG1_VALS = new Uint32Array(nEntries);
    let pos = 0;
    for (let slot = 0; slot < BG1_SIZE; slot++) {
      const k = htKey[slot];
      if (k === -1) continue;
      const bh = (Math.imul(k, 0x9e3779b1) >>> 12) & BG1_BLOOM_MASK;
      BG1_BLOOM[bh >>> 5] |= 1 << (bh & 31);
      BG1_OFF[slot] = pos;
      let cur = htHead[slot]; let cnt = 0;
      while (cur !== -1) { BG1_VALS[pos++] = valSeq[cur]; cur = valNext[cur]; cnt++; }
      BG1_LEN[slot] = cnt;
    }
  }
}

function buildT1Tables(scratch: Uint8Array): void {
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
  T1_TW_DIST = new Uint8Array(2187).fill(255);
  {
    T1_TW_DIST[0] = 0;
    const q = new Int16Array(2187);
    let qh = 0; let qt = 1;
    while (qh < qt) {
      const u = q[qh++]; const d = T1_TW_DIST[u] + 1; const b = u * 14;
      for (let ti = 0; ti < 14; ti++) { const v = TWM14[b + ti]; if (T1_TW_DIST[v] === 255) { T1_TW_DIST[v] = d; q[qt++] = v; } }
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
    rawMove18: Uint16Array,
  ): { rawToSym: Int32Array; symMove: Int32Array; dist: Uint8Array; minDist: Uint8Array } {
    const rawToSym = new Int32Array(nRaw).fill(-1);
    const symToRaw = new Int32Array(nRaw);
    const selfSym = new Uint8Array(nRaw);
    let nCls = 0;
    const len = isCorner ? 8 : 12;
    const arr = new Int8Array(len);
    const tmp = new Int8Array(len);
    const symArr = SYM8.map((x) => (isCorner ? x.cp : x.ep));
    const symInvArr = Array.from({ length: 8 }, (_, s) => (isCorner ? SYM8[S8_INV[s]].cp : SYM8[S8_INV[s]].ep));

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
      const rb = symToRaw[cls] * 18;
      const cb = cls * 14;
      for (let ti = 0; ti < 14; ti++) symMove[cb + ti] = rawToSym[rawMove18[rb + T1_MOVES[ti]]];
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
    const minDist = new Uint8Array(nCls);
    for (let cls = 0; cls < nCls; cls++) {
      const rb = cls * 2187;
      let mn = 255;
      for (let tw = 0; tw < 2187; tw++) { const v = dist[rb + tw]; if (v < mn) mn = v; }
      minDist[cls] = mn;
    }
    return { rawToSym, symMove, dist, minDist };
  }

  const pC8 = buildT1PDB(40320, 0, cornerPermToCp, cornerPermOf, true, CPM18);
  T1_C8_R2S = pC8.rawToSym; T1_C8_M = pC8.symMove; T1_C8_D = pC8.dist; T1_C8_MIN = pC8.minDist;
  const p3ST = buildT1PDB(34650, THREE_SLICE_SOLVED, threeSliceToEp, threeSliceOf, false, TSM18);
  T1_3ST_R2S = p3ST.rawToSym; T1_3ST_M = p3ST.symMove; T1_3ST_D = p3ST.dist; T1_3ST_MIN = p3ST.minDist;
  const pSFT = buildT1PDB(11880, 494 * 24, sliceFullToEp, sliceFullOf, false, SLM18);
  T1_SFT_R2S = pSFT.rawToSym; T1_SFT_M = pSFT.symMove; T1_SFT_D = pSFT.dist; T1_SFT_MIN = pSFT.minDist;
}

function buildURFTables(scratch: Uint8Array): void {
  CP_TO_C7P = new Int16Array(40320).fill(-1);
  {
    const cp = new Int8Array(8); const a7 = new Int8Array(7);
    for (let p = 0; p < 40320; p++) {
      cornerPermToCp(p, cp);
      if (cp[6] === 6) {
        for (let i = 0; i < 7; i++) a7[i] = C7_IDX[cp[C7_SLOTS[i]]];
        CP_TO_C7P[p] = perm7Of(a7);
      }
    }
  }
  C1M = new Uint8Array(24 * 18);
  E1M = new Uint8Array(24 * 18);
  E3M = new Uint16Array(10560 * 18);
  for (let pos = 0; pos < 8; pos++) {
    for (let ori = 0; ori < 3; ori++) {
      for (let m = 0; m < 18; m++) {
        let p2 = -1;
        for (let j = 0; j < 8; j++) if (MOV_CP[m][j] === pos) { p2 = j; break; }
        C1M[(pos * 3 + ori) * 18 + m] = p2 * 3 + ((ori + MOV_CO[m][p2]) % 3);
      }
    }
  }
  for (let pos = 0; pos < 12; pos++) {
    for (let ori = 0; ori < 2; ori++) {
      for (let m = 0; m < 18; m++) {
        let p2 = -1;
        for (let j = 0; j < 12; j++) if (MOV_EP[m][j] === pos) { p2 = j; break; }
        E1M[(pos * 2 + ori) * 18 + m] = (p2 << 1) | (ori ^ MOV_EO[m][p2]);
      }
    }
  }
  for (let p0 = 0; p0 < 12; p0++) {
    for (let p1 = 0; p1 < 12; p1++) {
      if (p1 === p0) continue;
      for (let p2 = 0; p2 < 12; p2++) {
        if (p2 === p0 || p2 === p1) continue;
        for (let o = 0; o < 8; o++) {
          const o0 = o & 1; const o1 = (o >> 1) & 1; const o2 = (o >> 2) & 1;
          const id = encE3(p0, o0, p1, o1, p2, o2);
          const b0 = (p0 * 2 + o0) * 18; const b1 = (p1 * 2 + o1) * 18; const b2 = (p2 * 2 + o2) * 18;
          for (let m = 0; m < 18; m++) {
            const n0 = E1M[b0 + m]; const n1 = E1M[b1 + m]; const n2 = E1M[b2 + m];
            E3M[id * 18 + m] = encE3(n0 >> 1, n0 & 1, n1 >> 1, n1 & 1, n2 >> 1, n2 & 1);
          }
        }
      }
    }
  }
  E3_SOLVED = encE3(6, 0, 7, 0, 10, 0);
  const b222Solved = 18 * 10560 + E3_SOLVED;
  BLOCK222_PRUN = new Uint8Array(24 * 10560).fill(255);
  C1_SOLVE_MOVE = new Int8Array(24).fill(-1);
  C1_REQ_E3 = new Uint16Array(24);
  {
    BLOCK222_PRUN[b222Solved] = 0;
    const q = new Int32Array(scratch.buffer, 0, 24 * 10560);
    let qh = 0; let qt = 1; q[0] = b222Solved;
    while (qh < qt) {
      const u = q[qh++]; const d = BLOCK222_PRUN[u] + 1;
      const c1 = (u / 10560) | 0; const e3 = u - c1 * 10560;
      const cb = c1 * 18; const eb = e3 * 18;
      for (let m = 0; m < 18; m++) {
        const v = C1M[cb + m] * 10560 + E3M[eb + m];
        if (BLOCK222_PRUN[v] === 255) { BLOCK222_PRUN[v] = d; q[qt++] = v; }
      }
    }
    for (let i = 0; i < NON_URF_MOVES.length; i++) {
      const m = NON_URF_MOVES[i]; const mi = INV_MOVE[m];
      const c1 = C1M[18 * 18 + mi];
      C1_SOLVE_MOVE[c1] = m; C1_REQ_E3[c1] = E3M[E3_SOLVED * 18 + mi];
    }
    BLOCK222_PRUN[b222Solved] = 3;
  }

  MOV_INV_CP6 = new Uint8Array(18);
  MOV_INV_EP6 = new Uint8Array(18);
  MOV_INV_EP7 = new Uint8Array(18);
  MOV_INV_EP10 = new Uint8Array(18);
  for (let m = 0; m < 18; m++) {
    const inv = MOVES[INV_MOVE[m]];
    MOV_INV_CP6[m] = inv.cp[6]; MOV_INV_EP6[m] = inv.ep[6];
    MOV_INV_EP7[m] = inv.ep[7]; MOV_INV_EP10[m] = inv.ep[10];
  }

  C7P_M = new Uint16Array(5040 * 9);
  C7O_M = new Uint16Array(729 * 9);
  CORNER7_URF = new Uint8Array(5040 * 729).fill(255);
  {
    const a = new Int8Array(7); const t = new Int8Array(7);
    for (let p = 0; p < 5040; p++) {
      perm7To(p, a);
      for (let u = 0; u < 9; u++) {
        const mc = MOV_CP[u];
        for (let i = 0; i < 7; i++) t[i] = a[C7_IDX[mc[C7_SLOTS[i]]]];
        C7P_M[p * 9 + u] = perm7Of(t);
      }
    }
    const o = new Int8Array(7);
    for (let tw = 0; tw < 729; tw++) {
      let x = tw; let s = 0;
      for (let i = 0; i < 6; i++) { o[i] = x % 3; s += o[i]; x = (x / 3) | 0; }
      o[6] = (3 - (s % 3)) % 3;
      for (let u = 0; u < 9; u++) {
        const mc = MOV_CP[u]; const mo = MOV_CO[u];
        let nt = 0; let p3 = 1;
        for (let i = 0; i < 6; i++) { const sl = C7_SLOTS[i]; nt += ((o[C7_IDX[mc[sl]]] + mo[sl]) % 3) * p3; p3 *= 3; }
        C7O_M[tw * 9 + u] = nt;
      }
    }
    CORNER7_URF[0] = 0;
    const q = new Int32Array(scratch.buffer, 0, 5040 * 729);
    let qh = 0; let qt = 1; q[0] = 0;
    while (qh < qt) {
      const s = q[qh++]; const d = CORNER7_URF[s] + 1;
      const p = (s / 729) | 0; const tw = s - p * 729;
      const pb = p * 9; const tb = tw * 9;
      for (let u = 0; u < 9; u++) {
        const ns = C7P_M[pb + u] * 729 + C7O_M[tb + u];
        if (CORNER7_URF[ns] === 255) { CORNER7_URF[ns] = d; q[qt++] = ns; }
      }
    }
  }

  E9_1M = new Uint8Array(18 * 9);
  E1_TO_E9 = new Uint8Array(24);
  for (let p = 0; p < 9; p++) {
    for (let o = 0; o < 2; o++) {
      const sl = E9_SLOTS[p];
      for (let u = 0; u < 9; u++) {
        let sl2 = -1;
        for (let j = 0; j < 9; j++) if (MOV_EP[u][E9_SLOTS[j]] === sl) { sl2 = E9_SLOTS[j]; break; }
        E9_1M[(p * 2 + o) * 9 + u] = (E9_IDX[sl2] << 1) | (o ^ MOV_EO[u][sl2]);
      }
    }
  }
  for (let i = 0; i < 9; i++) { const sl = E9_SLOTS[i]; E1_TO_E9[sl * 2] = i * 2; E1_TO_E9[sl * 2 + 1] = i * 2 + 1; }
  const E6_W = [6720, 840, 120, 20, 4, 1];
  const encE6 = (pos: Uint8Array): number => {
    let av = 0x1ff; let c = 0;
    for (let i = 0; i < 6; i++) { const v = pos[i]; c += POP9[av & MASK9_LT[v]] * E6_W[i]; av ^= 1 << v; }
    return c;
  };
  const decE6 = (code: number, pos: Uint8Array): void => {
    let av = 0x1ff;
    for (let i = 0; i < 6; i++) {
      let d = (code / E6_W[i]) | 0; code -= d * E6_W[i];
      for (let v = 0; v < 9; v++) if (av & (1 << v)) { if (d === 0) { pos[i] = v; av ^= 1 << v; break; } d--; }
    }
  };
  EDGE6_URF = new Uint8Array(60480 * 64).fill(255);
  {
    const E6_PM = new Uint16Array(60480 * 9);
    const E6_OM = new Uint8Array(60480 * 9);
    const pos = new Uint8Array(6); const npos = new Uint8Array(6);
    for (let pc = 0; pc < 60480; pc++) {
      decE6(pc, pos); const b = pc * 9;
      for (let u = 0; u < 9; u++) {
        let om = 0;
        for (let i = 0; i < 6; i++) { const r = E9_1M[(pos[i] << 1) * 9 + u]; npos[i] = r >>> 1; if (r & 1) om |= 1 << i; }
        E6_PM[b + u] = encE6(npos); E6_OM[b + u] = om;
      }
    }
    EDGE6_URF[0] = 0;
    const q = new Int32Array(scratch.buffer, 0, 60480 * 64);
    let qh = 0; let qt = 1; q[0] = 0;
    while (qh < qt) {
      const s = q[qh++]; const d = EDGE6_URF[s] + 1;
      const pc = s >>> 6; const ob = s & 63; const b = pc * 9;
      for (let u = 0; u < 9; u++) {
        const ns = (E6_PM[b + u] << 6) | (ob ^ E6_OM[b + u]);
        if (EDGE6_URF[ns] === 255) { EDGE6_URF[ns] = d; q[qt++] = ns; }
      }
    }
  }

  // 5-bit packed static URF Phase-1 MITM backward table B_URF(b=5): m0..m4 (25b) | f0 (3b) | f4 (3b)
  {
    const N = 24 * 10560;
    const cnt = new Uint16Array(scratch.buffer, 0, N);
    cnt.fill(0);
    const qMvs = new Uint8Array(5);
    const cntDfs = (d: number, c1: number, e3: number, lf: number): void => {
      if (d === 5) { cnt[c1 * 10560 + e3]++; return; }
      const next = PREV1[lf]; const cb = c1 * 18; const eb = e3 * 18;
      for (let i = 0; i < next.length; i++) { const m = next[i]; cntDfs(d + 1, C1M[cb + m], E3M[eb + m], MOVE_FACE[m]); }
    };
    for (let i = 0; i < NON_URF_MOVES.length; i++) {
      const m0 = NON_URF_MOVES[i];
      cntDfs(1, C1M[18 * 18 + m0], E3M[E3_SOLVED * 18 + m0], MOVE_FACE[m0]);
    }
    BURF_OFF = new Int32Array(N + 1);
    let tot = 0;
    for (let i = 0; i < N; i++) { BURF_OFF[i] = tot; tot += cnt[i]; }
    BURF_OFF[N] = tot;
    BURF_VALS = new Uint32Array(tot);
    const cur = new Int32Array(scratch.buffer, 1 << 20, N);
    for (let i = 0; i < N; i++) cur[i] = BURF_OFF[i];
    const fillDfs = (d: number, c1: number, e3: number, lf: number): void => {
      if (d === 5) {
        const b0 = INV_MOVE[qMvs[4]]; const b1 = INV_MOVE[qMvs[3]]; const b2 = INV_MOVE[qMvs[2]];
        const b3 = INV_MOVE[qMvs[1]]; const b4 = INV_MOVE[qMvs[0]];
        BURF_VALS[cur[c1 * 10560 + e3]++] = (
          b0 | (b1 << 5) | (b2 << 10) | (b3 << 15) | (b4 << 20) |
          (MOVE_FACE[b0] << 25) | (MOVE_FACE[b4] << 28)
        ) >>> 0;
        return;
      }
      const next = PREV1[lf]; const cb = c1 * 18; const eb = e3 * 18;
      for (let i = 0; i < next.length; i++) { const m = next[i]; qMvs[d] = m; fillDfs(d + 1, C1M[cb + m], E3M[eb + m], MOVE_FACE[m]); }
    };
    for (let i = 0; i < NON_URF_MOVES.length; i++) {
      const m0 = NON_URF_MOVES[i];
      qMvs[0] = m0;
      fillDfs(1, C1M[18 * 18 + m0], E3M[E3_SOLVED * 18 + m0], MOVE_FACE[m0]);
    }
  }
}

function buildAllTables(): void {
  const scratch = new Uint8Array(64430 * 2187);
  buildG1Tables(scratch);
  buildT1Tables(scratch);
  buildURFTables(scratch);
}

// -------------------------------------------------------- G1 MITM (b=6) search
function exactRootH(fs: number, s: number, tw: number, knownLe = 10): number {
  let cFs = fs;
  let cS = s;
  let cTw = tw;
  const idx = cFs * 2187 + TWIST_CONJ[(cTw << 4) | cS];
  let v = (FST2[idx >>> 4] >>> ((idx & 15) << 1)) & 3;
  if (v === 3) return 10;
  const bit = 1 << (idx & 31);
  const w32 = idx >>> 5;
  if (knownLe >= 9 && !(FST_LE8[w32] & bit)) return 9;
  if (knownLe >= 8 && !(FST_LE7[w32] & bit)) return 8;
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
const _leafCp = new Int8Array(8);
const _leafEp = new Int8Array(12);
const rCp = Array.from({ length: 7 }, () => new Int8Array(8));
const rCo = Array.from({ length: 7 }, () => new Int8Array(8));
const rEp = Array.from({ length: 7 }, () => new Int8Array(12));
const rEo = Array.from({ length: 7 }, () => new Int8Array(12));
const rMoves = new Uint8Array(7);

const CORNER_THRESH = 7;
// Unified work-unit calibration (~10.5M work units ~ 1.0 s on box / ~1.6 s on slow VM):
//   G1 MITM (b=6):  1 DFS node = 5, 1 MITM leaf = 2, 1 R-leaf = 1
//   T1 (Route M):   1 leaf = 3, 1 IDA entry = 12, 1 IDA node = 7
//   URF MITM (b=5): 1 DFS node = 1, 1 R-leaf = 1, 4 MITM entries = 1, 1 C7 survivor = 2, 1 IDA node = 2
const G1_NODE_UNIT = 5;
const G1_T7_NODE_UNIT = 4;
const G1_MITM_LEAF_UNIT = 2;
const G1_P2_NODE_UNIT = 2;
const T1_LEAF_UNIT = 3;
const T1_REPLAY_UNIT = 12;
const T1_NODE_UNIT = 7;
const URF_NODE_UNIT = 1;
const URF_RLEAF_UNIT = 1;
const URF_C7_UNIT = 2;
const URF_IDA_UNIT = 2;

let _p2Nodes = 0;
let _p2Cap = 0;

function phase2DFS(depth: number, togo: number, c: number, e: number, sp: number, last: number): boolean {
  if (togo === 0) return c === 0 && e === 0 && sp === 0;
  const next = NEXT2[last];
  const cBase = c * 10;
  const eBase = e * 10;
  const sBase = sp * 10;
  if (togo === 1) {
    for (let i = 0; i < next.length; i++) {
      const g = next[i];
      if (CPM2[cBase + g] !== 0) continue;
      if (SPM2[sBase + g] !== 0) continue;
      if (EPM2[eBase + g] !== 0) continue;
      _path[depth] = G1_MOVES[g];
      return true;
    }
    return false;
  }
  _p2Nodes++;
  if (_p2Nodes > _p2Cap) return false;
  const nrem = togo - 1;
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
    if (_p2Nodes > _p2Cap) return false;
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
  d1: number,
  maxTotal: number,
  workCap: number,
): { sol: number[] | null; work: number } {
  if (d1 >= maxTotal) return { sol: null, work: 0 };
  let bestSol: number[] | null = null;
  let curMaxTotal = maxTotal;
  let work = 0;
  let sl0 = -1;
  const twDist = TW_DIST;
  const fsDist = FS_DIST;
  const csliceMin = CSLICE_MIN;
  const fst2 = FST2;
  const bloom = BG1_BLOOM;
  const bg1Key = BG1_KEY;
  const useMitm = d1 >= 6;

  function checkLeaf(c: number): void {
    const maxD2 = curMaxTotal - 1 - d1;
    if (csliceMin[c] > maxD2) return;
    if (sl0 < 0) sl0 = sliceFullOf(cEp);
    let sl = sl0;
    for (let i = 0; i < d1; i++) sl = SLM18[sl * 18 + _path[i]];
    const sp = sl - SLICE_COMB_SOLVED * 24;
    const hc = CSLICE[c * 24 + sp];
    if (hc > maxD2) return;
    const aEp = _tmpEp;
    aEp.set(cEp);
    for (let i = 0; i < d1; i++) {
      const m = _path[i];
      const idx = MOV_EP_IDX[m];
      const src = MOV_EP_SRC[m];
      const v0 = aEp[src[0]];
      const v1 = aEp[src[1]];
      const v2 = aEp[src[2]];
      const v3 = aEp[src[3]];
      aEp[idx[0]] = v0;
      aEp[idx[1]] = v1;
      aEp[idx[2]] = v2;
      aEp[idx[3]] = v3;
    }
    const e = edgePermUDOf(aEp);
    const he = ESLICE[e * 24 + sp];
    const d2min = hc > he ? hc : he;
    if (d2min > maxD2) return;
    const last = d1 === 0 ? 6 : MOVE_FACE[_path[d1 - 1]];
    for (let d2 = d2min; d1 + d2 < curMaxTotal && work < workCap; d2++) {
      _p2Nodes = 0;
      _p2Cap = (((workCap - work) / G1_P2_NODE_UNIT) | 0) + 1;
      const ok = phase2DFS(d1, d2, c, e, sp, last);
      work += _p2Nodes * G1_P2_NODE_UNIT;
      if (ok) {
        bestSol = Array.from(_path.slice(0, d1 + d2));
        curMaxTotal = d1 + d2;
        return;
      }
    }
  }

  if (d1 === 0) {
    checkLeaf(cp0);
    return { sol: bestSol, work: work + G1_NODE_UNIT };
  }

  function probeSlot(depth: number, slot: number, s: number, cp: number, last: number): void {
    const off = BG1_OFF[slot];
    const end = off + BG1_LEN[slot];
    const siB = SYM_INV[s] * 18;
    let maxD2 = curMaxTotal - 1 - d1;
    for (let ei = off; ei < end; ei++) {
      const pk = BG1_VALS[ei];
      const m0 = MOVE_CONJ[siB + (pk & 31)];
      const f0 = MOVE_FACE[m0];
      if (last !== 6 && (f0 === last || f0 === last - 3)) continue;
      work += G1_MITM_LEAF_UNIT;
      if (work >= workCap) return;
      const m1 = MOVE_CONJ[siB + ((pk >>> 5) & 31)];
      const m2 = MOVE_CONJ[siB + ((pk >>> 10) & 31)];
      const m3 = MOVE_CONJ[siB + ((pk >>> 15) & 31)];
      const m4 = MOVE_CONJ[siB + ((pk >>> 20) & 31)];
      const m5 = MOVE_CONJ[siB + ((pk >>> 25) & 31)];
      let c = CPM18[cp * 18 + m0];
      c = CPM18[c * 18 + m1];
      c = CPM18[c * 18 + m2];
      c = CPM18[c * 18 + m3];
      c = CPM18[c * 18 + m4];
      c = CPM18[c * 18 + m5];
      if (csliceMin[c] > maxD2) continue;
      _path[depth] = m0; _path[depth + 1] = m1; _path[depth + 2] = m2;
      _path[depth + 3] = m3; _path[depth + 4] = m4; _path[depth + 5] = m5;
      checkLeaf(c);
      if (work >= workCap || d1 >= curMaxTotal) return;
      maxD2 = curMaxTotal - 1 - d1;
    }
  }

  function probeMITM(depth: number, fs: number, s: number, tw: number, cp: number, last: number): void {
    const key = fs * 2187 + TWIST_CONJ[(tw << 4) | s];
    const hh = Math.imul(key, 0x9e3779b1);
    const bh = (hh >>> 12) & BG1_BLOOM_MASK;
    if (!(bloom[bh >>> 5] & (1 << (bh & 31)))) return;
    let slot = (hh >>> BG1_SHIFT) & BG1_MASK;
    while (true) {
      const k = bg1Key[slot];
      if (k === -1) return;
      if (k === key) { probeSlot(depth, slot, s, cp, last); return; }
      slot = (slot + 1) & BG1_MASK;
    }
  }

  function dfs(
    depth: number,
    togo: number,
    fs: number,
    s: number,
    tw: number,
    h: number,
    cp: number,
    last: number,
  ): void {
    if (useMitm && togo === 6) {
      probeMITM(depth, fs, s, tw, cp, last);
      return;
    }
    if (useMitm && togo === 7) {
      work += G1_T7_NODE_UNIT;
      if (work >= workCap) return;
      const fb = fs * 18;
      const tb = tw * 18;
      const ms = s * 18;
      const cpb = cp * 18;
      const next = NEXT1[last];
      for (let i = 0; i < next.length; i++) {
        const m = next[i];
        const p = FSM[fb + MOVE_CONJ[ms + m]];
        const nfs = p >>> 4;
        if (fsDist[nfs] > 6) continue;
        const ns = SYM_MULT[((p & 15) << 4) | s];
        const ntw = TWM[tb + m];
        const key = nfs * 2187 + TWIST_CONJ[(ntw << 4) | ns];
        const hh = Math.imul(key, 0x9e3779b1);
        const bh = (hh >>> 12) & BG1_BLOOM_MASK;
        if (!(bloom[bh >>> 5] & (1 << (bh & 31)))) continue;
        let slot = (hh >>> BG1_SHIFT) & BG1_MASK;
        while (true) {
          const k = bg1Key[slot];
          if (k === -1) break;
          if (k === key) {
            _path[depth] = m;
            probeSlot(depth + 1, slot, ns, CPM18[cpb + m], MOVE_FACE[m]);
            if (work >= workCap || d1 >= curMaxTotal) return;
            break;
          }
          slot = (slot + 1) & BG1_MASK;
        }
      }
      return;
    }
    work += G1_NODE_UNIT;
    if (work >= workCap) return;
    const fb = fs * 18;
    const tb = tw * 18;
    const ms = s * 18;
    const cpb = cp * 18;
    if (togo === 1) {
      const nextNG = NEXT_NON_G1[last];
      for (let i = 0; i < nextNG.length; i++) {
        const m = nextNG[i];
        if (TWM[tb + m] !== 0) continue;
        if ((FSM[fb + MOVE_CONJ[ms + m]] >>> 4) !== 0) continue;
        _path[depth] = m;
        checkLeaf(CPM18[cpb + m]);
        if (d1 >= curMaxTotal) return;
      }
      return;
    }
    const next = NEXT1[last];
    const nrem = togo - 1;
    const totRem = curMaxTotal - 1 - (depth + 1);
    const checkCorner = totRem <= CORNER_THRESH;
    const hsh = h << 2;
    const mustDec = h === togo;
    const tgtMod = mustDec ? (h === 0 ? 2 : (h - 1) % 3) : -1;

    for (let i = 0; i < next.length; i++) {
      const m = next[i];
      const ntw = TWM[tb + m];
      if (nrem <= 5 && twDist[ntw] > nrem) continue;
      const p = FSM[fb + MOVE_CONJ[ms + m]];
      const nfs = p >>> 4;
      if (nrem <= 6 && fsDist[nfs] > nrem) continue;
      const ns = SYM_MULT[((p & 15) << 4) | s];
      const idx = nfs * 2187 + TWIST_CONJ[(ntw << 4) | ns];
      let nh: number;
      if (mustDec) {
        if (((fst2[idx >>> 4] >>> ((idx & 15) << 1)) & 3) !== tgtMod) continue;
        nh = nrem;
      } else {
        nh = NEXT_H[hsh | ((fst2[idx >>> 4] >>> ((idx & 15) << 1)) & 3)];
        if (nh > nrem) continue;
      }
      const ncp = CPM18[cpb + m];
      if (checkCorner) {
        const pcp = CP_RAW_TO_SYM[ncp];
        if (CORNER_PRUN[(pcp >>> 4) * 2187 + TWIST_CONJ[(ntw << 4) | (pcp & 15)]] > totRem) continue;
      }
      _path[depth] = m;
      dfs(depth + 1, nrem, nfs, ns, ntw, nh, ncp, MOVE_FACE[m]);
      if (work >= workCap || d1 >= curMaxTotal) return;
    }
  }

  dfs(0, d1, fs0, s0, tw0, h0, cp0, 6);
  return { sol: bestSol, work };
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
  const filterBits = maxD1 <= 7 ? FST_LE7 : maxD1 === 8 ? FST_LE8 : null;
  const filterLe9 = maxD1 === 9;
  const knownLe = maxD1 <= 7 ? 7 : maxD1 === 8 ? 8 : maxD1 === 9 ? 9 : 10;

  function runSurv(ep: Int8Array, cpArr: Int8Array, fs0: number, s0: number, tw0: number, h0: number): void {
    const maxTot = getBestLen() - rLen;
    if (h0 >= maxTot) return;
    const cp0 = cornerPermOf(cpArr);
    const pcp0 = CP_RAW_TO_SYM[cp0];
    if (CORNER_PRUN[(pcp0 >>> 4) * 2187 + TWIST_CONJ[(tw0 << 4) | (pcp0 & 15)]] >= maxTot) return;
    const startD1 = h0 > minD1 ? h0 : minD1;
    for (let d1 = startD1; d1 <= maxD1 && d1 < getBestLen() - rLen && work < workBudget; d1++) {
      const res = searchFixedD1(ep, fs0, s0, tw0, h0, cp0, d1, getBestLen() - rLen, workBudget - work);
      work += res.work;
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
        if (filterLe9 && (((FST2[idx0 >>> 4] >>> ((idx0 & 15) << 1)) & 3) === 3)) continue;
        const h0 = exactRootH(fs0, s0, tw0, knownLe);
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
    const h0 = exactRootH(fs0, s0, tw0, 10);
    if (h0 <= maxD1) runSurv(rEp[0], rCp[0], fs0, s0, tw0, h0);
  } else {
    recR(0, 6);
  }
  return work;
}

// ----------------------------------------------------- T1 (J_T1) + pure-FLM p1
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

function replayT1Cubies(
  baseCp: Int8Array,
  baseCo: Int8Array,
  baseEp: Int8Array,
  d1: number,
): void {
  let ac = _t1CpA; let bc = _t1CpB;
  let ao = _t1CoA; let bo = _t1CoB;
  let ae = _t1EpA; let be = _t1EpB;
  ac.set(baseCp); ao.set(baseCo); ae.set(baseEp);
  for (let k = 0; k < d1; k++) {
    const mk = _p1Mvs[k];
    const mcp = MOV_CP[mk];
    const mco = MOV_CO[mk];
    const mep = MOV_EP[mk];
    for (let j = 0; j < 8; j++) { const ci = mcp[j]; bc[j] = ac[ci]; bo[j] = MOD3_6[ao[ci] + mco[j]]; }
    for (let j = 0; j < 12; j++) be[j] = ae[mep[j]];
    const tc = ac; ac = bc; bc = tc;
    const to = ao; ao = bo; bo = to;
    const te = ae; ae = be; be = te;
  }
  if (ac !== _t1CpA) { _t1CpA.set(ac); _t1CoA.set(ao); _t1EpA.set(ae); }
}

function t1IDAFast(
  baseCp: Int8Array,
  baseCo: Int8Array,
  baseEp: Int8Array,
  baseTwf: number,
  baseSlm: number,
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
  let twf0 = baseTwf;
  for (let k = 0; k < d1; k++) twf0 = TWM[twf0 * 18 + F4_M18[_p1Mvs[k]]];
  const p3f = T1_3ST_R2S[TS_F4[tsRaw]];
  const s3f0 = p3f >>> 3;
  const s3fs0 = p3f & 7;
  const h3f = T1_3ST_D[s3f0 * 2187 + TW_CONJ8[(twf0 << 3) | s3fs0]];
  if (h3f > maxK) return { sol: null, nodes: 0 };

  let slm0 = baseSlm;
  for (let k = 0; k < d1; k++) slm0 = SLM18[slm0 * 18 + F4_M18[_p1Mvs[k]]];
  const pSM = T1_SFT_R2S[slm0];
  const sm0 = pSM >>> 3;
  const sms0 = pSM & 7;
  const hSM = T1_SFT_D[sm0 * 2187 + TW_CONJ8[(twf0 << 3) | sms0]];
  if (hSM > maxK) return { sol: null, nodes: 0 };

  let h0 = hC > h3 ? hC : h3;
  if (h3f > h0) h0 = h3f;
  if (hSE > h0) h0 = hSE;
  if (hSM > h0) h0 = hSM;

  let replayed = false;
  if (maxK <= 10) {
    replayT1Cubies(baseCp, baseCo, baseEp, d1);
    replayed = true;
    const cCp = _t1CpA; const cCo = _t1CoA; const cEp = _t1EpA;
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

  const cM = T1_C8_M; const cD = T1_C8_D; const cMin = T1_C8_MIN;
  const t3M = T1_3ST_M; const t3D = T1_3ST_D; const t3Min = T1_3ST_MIN;
  const sfM = T1_SFT_M; const sfD = T1_SFT_D; const sfMin = T1_SFT_MIN;
  const tw1D = T1_TW_DIST;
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
      if (!replayed) { replayT1Cubies(baseCp, baseCo, baseEp, d1); replayed = true; }
      let ac = _t1ChkCpA; let bc = _t1ChkCpB;
      let ao = _t1ChkCoA; let bo = _t1ChkCoB;
      let ae = _t1ChkEpA; let be = _t1ChkEpB;
      ac.set(_t1CpA); ao.set(_t1CoA); ae.set(_t1EpA);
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
    if (nrem <= 5) {
      for (let i = 0; i < next.length; i++) {
        const ti = next[i];
        const ntw = TWM14[tb + ti];
        if (tw1D[ntw] > nrem) continue;
        const tif = T1_F4[ti];
        const ntwf = TWM14[tfb + tif];
        if (tw1D[ntwf] > nrem) continue;
        const pcn = cM[cb + S8_MCONJ[csb + ti]]; const nc = pcn >>> 3;
        if (cMin[nc] > nrem) continue;
        const p3n = t3M[b3 + S8_MCONJ[s3b + ti]]; const ns3 = p3n >>> 3;
        if (t3Min[ns3] > nrem) continue;
        const p3fn = t3M[b3f + S8_MCONJ[s3fb + tif]]; const ns3f = p3fn >>> 3;
        if (t3Min[ns3f] > nrem) continue;
        const psen = sfM[bse + S8_MCONJ[seb + ti]]; const nse = psen >>> 3;
        if (sfMin[nse] > nrem) continue;
        const psmn = sfM[bsm + S8_MCONJ[smb + tif]]; const nsm = psmn >>> 3;
        if (sfMin[nsm] > nrem) continue;
        const ncs = S8_MULT[((pcn & 7) << 3) | cs];
        if (cD[nc * 2187 + TW_CONJ8[(ntw << 3) | ncs]] > nrem) continue;
        const ns3s = S8_MULT[((p3n & 7) << 3) | s3s];
        if (t3D[ns3 * 2187 + TW_CONJ8[(ntw << 3) | ns3s]] > nrem) continue;
        const ns3fs = S8_MULT[((p3fn & 7) << 3) | s3fs];
        if (t3D[ns3f * 2187 + TW_CONJ8[(ntwf << 3) | ns3fs]] > nrem) continue;
        const nses = S8_MULT[((psen & 7) << 3) | ses];
        if (sfD[nse * 2187 + TW_CONJ8[(ntw << 3) | nses]] > nrem) continue;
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
    const useL1 = nrem <= 6;
    for (let i = 0; i < next.length; i++) {
      const ti = next[i];
      const ntw = TWM14[tb + ti];
      const pcn = cM[cb + S8_MCONJ[csb + ti]]; const nc = pcn >>> 3;
      if (useL1 && cMin[nc] > nrem) continue;
      const ncs = S8_MULT[((pcn & 7) << 3) | cs];
      if (cD[nc * 2187 + TW_CONJ8[(ntw << 3) | ncs]] > nrem) continue;
      const p3n = t3M[b3 + S8_MCONJ[s3b + ti]]; const ns3 = p3n >>> 3;
      if (useL1 && t3Min[ns3] > nrem) continue;
      const ns3s = S8_MULT[((p3n & 7) << 3) | s3s];
      if (t3D[ns3 * 2187 + TW_CONJ8[(ntw << 3) | ns3s]] > nrem) continue;
      const tif = T1_F4[ti];
      const ntwf = TWM14[tfb + tif];
      const p3fn = t3M[b3f + S8_MCONJ[s3fb + tif]]; const ns3f = p3fn >>> 3;
      if (useL1 && t3Min[ns3f] > nrem) continue;
      const ns3fs = S8_MULT[((p3fn & 7) << 3) | s3fs];
      if (t3D[ns3f * 2187 + TW_CONJ8[(ntwf << 3) | ns3fs]] > nrem) continue;
      const psen = sfM[bse + S8_MCONJ[seb + ti]]; const nse = psen >>> 3;
      const nses = S8_MULT[((psen & 7) << 3) | ses];
      if (sfD[nse * 2187 + TW_CONJ8[(ntw << 3) | nses]] > nrem) continue;
      const psmn = sfM[bsm + S8_MCONJ[smb + tif]]; const nsm = psmn >>> 3;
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
  let bCp = rCp[0]; let bCo = rCo[0]; let bEp = rEp[0];
  let bTw = -1; let bCpC = -1; let bSl = -1; let bTs = -1; let bTwf = -1; let bSlm = -1;

  function checkT1Leaf(last: number): void {
    if (work >= workBudget) return;
    let maxK = getBestLen() - 1 - rLen - d1;
    if (maxK > capK) maxK = capK;
    if (maxK < 0) return;
    work += T1_LEAF_UNIT;

    if (bTw < 0) { bTw = twistOf(bCo); bCpC = cornerPermOf(bCp); }
    let tw = bTw; let cp = bCpC;
    for (let k = 0; k < d1; k++) { const mk = _p1Mvs[k]; tw = TWM[tw * 18 + mk]; cp = CPM18[cp * 18 + mk]; }
    const pC = T1_C8_R2S[cp];
    const c0 = pC >>> 3; const cs0 = pC & 7;
    const hC = T1_C8_D[c0 * 2187 + TW_CONJ8[(tw << 3) | cs0]];
    if (hC > maxK) return;

    if (bTs < 0) bTs = threeSliceOf(bEp);
    let ts = bTs;
    for (let k = 0; k < d1; k++) ts = TSM18[ts * 18 + _p1Mvs[k]];
    const p3 = T1_3ST_R2S[ts];
    const s30 = p3 >>> 3; const s3s0 = p3 & 7;
    const h3 = T1_3ST_D[s30 * 2187 + TW_CONJ8[(tw << 3) | s3s0]];
    if (h3 > maxK) return;

    if (bSl < 0) bSl = sliceFullOf(bEp);
    let sl = bSl;
    for (let k = 0; k < d1; k++) sl = SLM18[sl * 18 + _p1Mvs[k]];
    const pSE = T1_SFT_R2S[sl];
    const se0 = pSE >>> 3; const ses0 = pSE & 7;
    const hSE = T1_SFT_D[se0 * 2187 + TW_CONJ8[(tw << 3) | ses0]];
    if (hSE > maxK) return;

    work += T1_REPLAY_UNIT;
    if (work >= workBudget) return;
    if (bTwf < 0) {
      bTwf = twistF4Of(bCp, bCo);
      for (let i2 = 0; i2 < 12; i2++) _f4Ep[i2] = F4_ESM[bEp[F4_ESI[i2]]];
      bSlm = sliceFullOf(_f4Ep);
    }
    const remNodes = (((workBudget - work) / T1_NODE_UNIT) | 0) + 1;
    const nCap = remNodes < leafNodeCap ? remNodes : leafNodeCap;
    const res = t1IDAFast(
      bCp, bCo, bEp, bTwf, bSlm, d1, tw,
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

  function p1DFS(depth: number, togo: number, fl: number, last: number): void {
    if (work >= workBudget) return;
    const next = NEXT1[last];
    const fb = fl * 18;
    if (togo === 2) {
      for (let i = 0; i < next.length; i++) {
        const m = next[i];
        const nfl = FLM[fb + m];
        if (nfl === FLIP_F) {
          const mf = MOVE_FACE[m];
          if (mf === 2 || mf === 5) continue;
          _p1Mvs[depth] = m;
          _p1Mvs[depth + 1] = 6; checkT1Leaf(2);
          _p1Mvs[depth + 1] = 8; checkT1Leaf(2);
          if (work >= workBudget || rLen + d1 >= getBestLen()) return;
        } else if (nfl === FLIP_B) {
          const mf = MOVE_FACE[m];
          if (mf === 5) continue;
          _p1Mvs[depth] = m;
          _p1Mvs[depth + 1] = 15; checkT1Leaf(5);
          _p1Mvs[depth + 1] = 17; checkT1Leaf(5);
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
      p1DFS(depth + 1, nrem, nfl, MOVE_FACE[m]);
      if (work >= workBudget || rLen + d1 >= getBestLen()) return;
    }
  }

  function startP1(cpArr: Int8Array, coArr: Int8Array, epArr: Int8Array, eoArr: Int8Array): void {
    work++;
    if (work >= workBudget) return;
    const fl0 = flipOf(eoArr);
    bCp = cpArr; bCo = coArr; bEp = epArr;
    bTw = -1; bCpC = -1; bSl = -1; bTs = -1; bTwf = -1; bSlm = -1;
    if (d1 === 0) {
      if (fl0 !== 0) return;
      checkT1Leaf(6);
      return;
    }
    if (d1 === 1) {
      if (fl0 === FLIP_F) { _p1Mvs[0] = 6; checkT1Leaf(2); _p1Mvs[0] = 8; checkT1Leaf(2); }
      else if (fl0 === FLIP_B) { _p1Mvs[0] = 15; checkT1Leaf(5); _p1Mvs[0] = 17; checkT1Leaf(5); }
      return;
    }
    if (FLIP_PRUN_NT1[fl0] > d1) return;
    p1DFS(0, d1, fl0, 6);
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

// ------------------------------------------------------ URF MITM (b=5) search
type URFDirCube = { isInv: boolean; r8: number; cube: Cubie };
const _uPath = new Uint8Array(16);
const _uInvC = new Uint8Array(8);
const _uInvE = new Uint8Array(12);
const _uLCp = new Int8Array(8);
const _uLCo = new Int8Array(8);
const _uLEp = new Int8Array(12);
const _uLEo = new Int8Array(12);

function urfIDAFast(
  c0: number,
  hc0: number,
  e0: number,
  e1: number,
  e2: number,
  e3: number,
  e4: number,
  e5: number,
  e6: number,
  e7: number,
  e8: number,
  he0: number,
  maxK: number,
  lastFace: number,
  nodeCap: number,
): { sol: number[] | null; nodes: number } {
  const h0 = hc0 > he0 ? hc0 : he0;
  let nodes = 0;
  let aborted = false;
  let foundLen = -1;
  function dfs(
    depth: number,
    rem: number,
    c7: number,
    x0: number,
    x1: number,
    x2: number,
    x3: number,
    x4: number,
    x5: number,
    x6: number,
    x7: number,
    x8: number,
    last: number,
  ): boolean {
    nodes++;
    if (nodes > nodeCap) { aborted = true; return false; }
    if (rem === 0) {
      if (
        c7 === 0 && x0 === 0 && x1 === 2 && x2 === 4 && x3 === 6 && x4 === 8 &&
        x5 === 10 && x6 === 12 && x7 === 14 && x8 === 16
      ) {
        foundLen = depth;
        return true;
      }
      return false;
    }
    const next = NEXT_URF[last];
    const p7 = (c7 / 729) | 0;
    const tw7 = c7 - p7 * 729;
    const pb = p7 * 9; const tb = tw7 * 9;
    const b0 = x0 * 9; const b1 = x1 * 9; const b2 = x2 * 9;
    const b3 = x3 * 9; const b4 = x4 * 9; const b5 = x5 * 9;
    const b6 = x6 * 9; const b7 = x7 * 9; const b8 = x8 * 9;
    if (rem === 1) {
      for (let i = 0; i < next.length; i++) {
        const u = next[i];
        if (C7P_M[pb + u] !== 0 || C7O_M[tb + u] !== 0) continue;
        if (
          E9_1M[b0 + u] !== 0 || E9_1M[b1 + u] !== 2 || E9_1M[b2 + u] !== 4 ||
          E9_1M[b3 + u] !== 6 || E9_1M[b4 + u] !== 8 || E9_1M[b5 + u] !== 10 ||
          E9_1M[b6 + u] !== 12 || E9_1M[b7 + u] !== 14 || E9_1M[b8 + u] !== 16
        ) continue;
        _uPath[depth] = u;
        foundLen = depth + 1;
        return true;
      }
      return false;
    }
    const nrem = rem - 1;
    for (let i = 0; i < next.length; i++) {
      const u = next[i];
      const nc7 = C7P_M[pb + u] * 729 + C7O_M[tb + u];
      if (CORNER7_URF[nc7] > nrem) continue;
      const nx0 = E9_1M[b0 + u]; const nx1 = E9_1M[b1 + u]; const nx2 = E9_1M[b2 + u];
      const nx3 = E9_1M[b3 + u]; const nx4 = E9_1M[b4 + u]; const nx5 = E9_1M[b5 + u];
      if (EDGE6_URF[encE6FromRegs(nx0, nx1, nx2, nx3, nx4, nx5)] > nrem) continue;
      _uPath[depth] = u;
      if (
        dfs(
          depth + 1, nrem, nc7, nx0, nx1, nx2, nx3, nx4, nx5,
          E9_1M[b6 + u], E9_1M[b7 + u], E9_1M[b8 + u], MOVE_FACE[u],
        )
      ) return true;
      if (aborted) return false;
    }
    return false;
  }
  for (let k = h0; k <= maxK; k++) {
    if (dfs(0, k, c0, e0, e1, e2, e3, e4, e5, e6, e7, e8, lastFace)) {
      return { sol: Array.from(_uPath.slice(0, foundLen)), nodes };
    }
    if (aborted) break;
  }
  return { sol: null, nodes };
}

function runURFStage(
  dir: URFDirCube,
  rLen: number,
  d1: number,
  capK: number,
  leafNodeCap: number,
  getBestLen: () => number,
  onFound: (sol: number[], suffix: number[], dir: URFDirCube) => void,
  workBudget: number,
): number {
  let work = 0;
  const startBest = getBestLen();
  if (startBest - 1 - rLen - d1 > capK || rLen + d1 >= startBest) return 0;
  rCp[0].set(dir.cube.cp);
  rCo[0].set(dir.cube.co);
  rEp[0].set(dir.cube.ep);
  rEo[0].set(dir.cube.eo);
  let bE0 = 0; let bE1 = 0; let bE2 = 0; let bE3 = 0; let bE4 = 0;
  let bE5 = 0; let bE6 = 0; let bE7 = 0; let bE8 = 0;
  const useMitm = d1 >= 5;

  function checkURFC7(c7: number, hc0: number, maxK: number, last: number): void {
    work += URF_C7_UNIT;
    if (work >= workBudget) return;
    let x0 = bE0; let x1 = bE1; let x2 = bE2; let x3 = bE3; let x4 = bE4; let x5 = bE5;
    for (let k = 0; k < d1; k++) {
      const mk = _p1Mvs[k];
      x0 = E1M[x0 * 18 + mk]; x1 = E1M[x1 * 18 + mk]; x2 = E1M[x2 * 18 + mk];
      x3 = E1M[x3 * 18 + mk]; x4 = E1M[x4 * 18 + mk]; x5 = E1M[x5 * 18 + mk];
    }
    const e0 = E1_TO_E9[x0]; const e1 = E1_TO_E9[x1]; const e2 = E1_TO_E9[x2];
    const e3 = E1_TO_E9[x3]; const e4 = E1_TO_E9[x4]; const e5 = E1_TO_E9[x5];
    const he0 = EDGE6_URF[encE6FromRegs(e0, e1, e2, e3, e4, e5)];
    if (he0 > maxK) return;
    let x6 = bE6; let x7 = bE7; let x8 = bE8;
    for (let k = 0; k < d1; k++) {
      const mk = _p1Mvs[k];
      x6 = E1M[x6 * 18 + mk]; x7 = E1M[x7 * 18 + mk]; x8 = E1M[x8 * 18 + mk];
    }
    const remNodes = (((workBudget - work) / URF_IDA_UNIT) | 0) + 1;
    const nCap = remNodes < leafNodeCap ? remNodes : leafNodeCap;
    const res = urfIDAFast(
      c7, hc0, e0, e1, e2, e3, e4, e5, E1_TO_E9[x6], E1_TO_E9[x7], E1_TO_E9[x8],
      he0, maxK, last, nCap,
    );
    work += res.nodes * URF_IDA_UNIT;
    if (res.sol) {
      const full = Array.from(_p1Mvs.slice(0, d1)).concat(res.sol);
      const suffix: number[] = [];
      for (let i = rLen - 1; i >= 0; i--) suffix.push(rMoves[i]);
      onFound(full, suffix, dir);
    }
  }

  function checkURFLeaf(tw: number, cp: number, last: number): void {
    if (work >= workBudget) return;
    let maxK = getBestLen() - 1 - rLen - d1;
    if (maxK > capK) maxK = capK;
    if (maxK < 0) return;
    const c7 = CP_TO_C7P[cp] * 729 + tw;
    const hc0 = CORNER7_URF[c7];
    if (hc0 > maxK) return;
    checkURFC7(c7, hc0, maxK, last);
  }

  function p1DFS(depth: number, togo: number, c1: number, e3: number, tw: number, cp: number, last: number): void {
    if (useMitm && togo === 5) {
      const u = c1 * 10560 + e3;
      const s = BURF_OFF[u];
      const e = BURF_OFF[u + 1];
      if (s === e) return;
      work += (e - s + 3) >>> 2;
      if (work >= workBudget) return;
      let maxK = getBestLen() - 1 - rLen - d1;
      if (maxK > capK) maxK = capK;
      if (maxK < 0) return;
      for (let k = s; k < e; k++) {
        const pk = BURF_VALS[k];
        const f0 = (pk >>> 25) & 7;
        if (last !== 6 && (f0 === last || f0 === last - 3)) continue;
        const m0 = pk & 31;
        const m1 = (pk >>> 5) & 31;
        const m2 = (pk >>> 10) & 31;
        const m3 = (pk >>> 15) & 31;
        const m4 = (pk >>> 20) & 31;
        let nt = TWM[tw * 18 + m0];
        nt = TWM[nt * 18 + m1];
        nt = TWM[nt * 18 + m2];
        nt = TWM[nt * 18 + m3];
        nt = TWM[nt * 18 + m4];
        let nc = CPM18[cp * 18 + m0];
        nc = CPM18[nc * 18 + m1];
        nc = CPM18[nc * 18 + m2];
        nc = CPM18[nc * 18 + m3];
        nc = CPM18[nc * 18 + m4];
        const c7 = CP_TO_C7P[nc] * 729 + nt;
        const hc0 = CORNER7_URF[c7];
        if (hc0 > maxK) continue;
        _p1Mvs[depth] = m0; _p1Mvs[depth + 1] = m1; _p1Mvs[depth + 2] = m2;
        _p1Mvs[depth + 3] = m3; _p1Mvs[depth + 4] = m4;
        checkURFC7(c7, hc0, maxK, (pk >>> 28) & 7);
        if (work >= workBudget || getBestLen() < startBest) return;
      }
      return;
    }
    work += URF_NODE_UNIT;
    if (work >= workBudget) return;
    if (togo === 1) {
      const mLast = C1_SOLVE_MOVE[c1];
      if (mLast >= 0 && e3 === C1_REQ_E3[c1]) {
        const fL = MOVE_FACE[mLast];
        if (last === 6 || (fL !== last && fL !== last - 3)) {
          _p1Mvs[depth] = mLast;
          checkURFLeaf(TWM[tw * 18 + mLast], CPM18[cp * 18 + mLast], fL);
        }
      }
      return;
    }
    const cb = c1 * 18; const eb = e3 * 18; const tb = tw * 18; const cpb = cp * 18;
    const next = NEXT1[last];
    const nrem = togo - 1;
    const totRem = getBestLen() - 1 - rLen - (depth + 1);
    const checkCorner = totRem <= 9;
    for (let i = 0; i < next.length; i++) {
      const m = next[i];
      const nc1 = C1M[cb + m]; const ne3 = E3M[eb + m];
      if (BLOCK222_PRUN[nc1 * 10560 + ne3] > nrem) continue;
      const ntw = TWM[tb + m]; const ncp = CPM18[cpb + m];
      if (checkCorner) {
        const pcp = CP_RAW_TO_SYM[ncp];
        if (CORNER_PRUN[(pcp >>> 4) * 2187 + TWIST_CONJ[(ntw << 4) | (pcp & 15)]] > totRem) continue;
      }
      _p1Mvs[depth] = m;
      p1DFS(depth + 1, nrem, nc1, ne3, ntw, ncp, MOVE_FACE[m]);
      if (work >= workBudget || getBestLen() < startBest) return;
    }
  }

  function startP1(cpArr: Int8Array, coArr: Int8Array, epArr: Int8Array, eoArr: Int8Array, c1: number, e3: number): void {
    const tw = twistOf(coArr); const cp = cornerPermOf(cpArr);
    const totRem = getBestLen() - 1 - rLen;
    if (totRem <= 9) {
      const pcp = CP_RAW_TO_SYM[cp];
      if (CORNER_PRUN[(pcp >>> 4) * 2187 + TWIST_CONJ[(tw << 4) | (pcp & 15)]] > totRem) return;
    }
    for (let i = 0; i < 12; i++) {
      const e = epArr[i]; const v = (i << 1) | eoArr[i];
      if (e === 0) bE0 = v; else if (e === 1) bE1 = v; else if (e === 2) bE2 = v;
      else if (e === 3) bE3 = v; else if (e === 4) bE4 = v; else if (e === 5) bE5 = v;
      else if (e === 8) bE6 = v; else if (e === 9) bE7 = v; else if (e === 11) bE8 = v;
    }
    if (d1 === 0) checkURFLeaf(tw, cp, 6);
    else if (d1 === 1) {
      const mLast = C1_SOLVE_MOVE[c1];
      if (mLast >= 0 && e3 === C1_REQ_E3[c1]) {
        _p1Mvs[0] = mLast;
        checkURFLeaf(TWM[tw * 18 + mLast], CPM18[cp * 18 + mLast], MOVE_FACE[mLast]);
      }
    } else p1DFS(0, d1, c1, e3, tw, cp, 6);
  }

  function recR(depth: number, nextFace: number): void {
    if (work >= workBudget || getBestLen() < startBest) return;
    const pCp = rCp[depth]; const pCo = rCo[depth]; const pEp = rEp[depth]; const pEo = rEo[depth];
    if (depth === rLen - 1) {
      const cand = PREV_NON_URF[nextFace];
      for (let j = 0; j < 8; j++) _uInvC[pCp[j]] = j;
      for (let j = 0; j < 12; j++) _uInvE[pEp[j]] = j;
      for (let i = 0; i < cand.length; i++) {
        work += URF_RLEAF_UNIT;
        if (work >= workBudget) return;
        const m = cand[i]; const mco = MOV_CO[m]; const meo = MOV_EO[m];
        const jc6 = _uInvC[MOV_INV_CP6[m]];
        const c1 = jc6 * 3 + MOD3_6[mco[pCp[jc6]] + pCo[jc6]];
        const je6 = _uInvE[MOV_INV_EP6[m]]; const je7 = _uInvE[MOV_INV_EP7[m]]; const je10 = _uInvE[MOV_INV_EP10[m]];
        const e3 = encE3(
          je6, meo[pEp[je6]] ^ pEo[je6],
          je7, meo[pEp[je7]] ^ pEo[je7],
          je10, meo[pEp[je10]] ^ pEo[je10],
        );
        if (d1 === 0) { if (c1 !== 18 || e3 !== E3_SOLVED) continue; }
        else if (d1 === 1) { if (C1_SOLVE_MOVE[c1] < 0 || e3 !== C1_REQ_E3[c1]) continue; }
        else if (BLOCK222_PRUN[c1 * 10560 + e3] > d1) continue;
        const mcp = MOV_CP[m]; const mep = MOV_EP[m];
        for (let j = 0; j < 8; j++) { const c = pCp[j]; _uLCp[j] = mcp[c]; _uLCo[j] = MOD3_6[mco[c] + pCo[j]]; }
        for (let j = 0; j < 12; j++) { const e = pEp[j]; _uLEp[j] = mep[e]; _uLEo[j] = meo[e] ^ pEo[j]; }
        rMoves[depth] = m;
        startP1(_uLCp, _uLCo, _uLEp, _uLEo, c1, e3);
        if (work >= workBudget || getBestLen() < startBest) return;
      }
      return;
    }
    const cand = PREV1[nextFace];
    const nCp = rCp[depth + 1]; const nCo = rCo[depth + 1]; const nEp = rEp[depth + 1]; const nEo = rEo[depth + 1];
    for (let i = 0; i < cand.length; i++) {
      const m = cand[i]; const mcp = MOV_CP[m]; const mco = MOV_CO[m]; const mep = MOV_EP[m]; const meo = MOV_EO[m];
      for (let j = 0; j < 8; j++) { const c = pCp[j]; nCp[j] = mcp[c]; nCo[j] = MOD3_6[mco[c] + pCo[j]]; }
      for (let j = 0; j < 12; j++) { const e = pEp[j]; nEp[j] = mep[e]; nEo[j] = meo[e] ^ pEo[j]; }
      rMoves[depth] = m;
      recR(depth + 1, MOVE_FACE[m]);
      if (work >= workBudget || getBestLen() < startBest) return;
    }
  }

  if (rLen === 0) {
    let c1 = 0; let p0 = 0; let o0 = 0; let p1 = 0; let o1 = 0; let p2 = 0; let o2 = 0;
    for (let i = 0; i < 8; i++) if (rCp[0][i] === 6) { c1 = i * 3 + rCo[0][i]; break; }
    for (let i = 0; i < 12; i++) {
      const e = rEp[0][i];
      if (e === 6) { p0 = i; o0 = rEo[0][i]; }
      else if (e === 7) { p1 = i; o1 = rEo[0][i]; }
      else if (e === 10) { p2 = i; o2 = rEo[0][i]; }
    }
    const e3 = encE3(p0, o0, p1, o1, p2, o2);
    const ok =
      d1 === 0 ? (c1 === 18 && e3 === E3_SOLVED) :
      d1 === 1 ? (C1_SOLVE_MOVE[c1] >= 0 && e3 === C1_REQ_E3[c1]) :
      BLOCK222_PRUN[c1 * 10560 + e3] <= d1;
    if (ok) startP1(rCp[0], rCo[0], rEp[0], rEo[0], c1, e3);
  } else {
    recR(0, 6);
  }
  return work;
}

// ------------------------------- unified triple-subgroup MITM + J_T1 scheduler
const STAGES_G1_S12: [number, number, number][] = [
  [0, 0, 11], [1, 0, 10], [2, 0, 9], [3, 0, 8], [4, 0, 7],
  [0, 12, 12], [1, 11, 11], [2, 10, 10], [3, 9, 9], [4, 8, 8], [5, 0, 7],
];

type G1Stage = { tier: number; r: number; minD1: number; maxD1: number; dirCap: number };
type T1Stage = { tier: number; S: number; r: number; capK: number; leafCap: number; dirCap: number };
type URFStage = { tier: number; S: number; r: number; capK: number; leafCap: number; dirCap: number };

const G1_PASS2_STAGES: G1Stage[] = [
  // G1 Tier 0: S = 13 (r = 0..5, cheapest first)
  { tier: 0, r: 4, minD1: 9, maxD1: 9, dirCap: 1500000 },
  { tier: 0, r: 3, minD1: 10, maxD1: 10, dirCap: 1500000 },
  { tier: 0, r: 2, minD1: 11, maxD1: 11, dirCap: 1500000 },
  { tier: 0, r: 1, minD1: 12, maxD1: 12, dirCap: 1500000 },
  { tier: 0, r: 5, minD1: 8, maxD1: 8, dirCap: 1800000 },
  { tier: 0, r: 0, minD1: 13, maxD1: 13, dirCap: 1800000 },
  // G1 Tier 2: S = 14 (MITM-enabled stubborn >=19 rescue: r=4,3,2,5,1,0)
  { tier: 2, r: 4, minD1: 10, maxD1: 10, dirCap: 8000000 },
  { tier: 2, r: 3, minD1: 11, maxD1: 11, dirCap: 8000000 },
  { tier: 2, r: 2, minD1: 12, maxD1: 12, dirCap: 8000000 },
  { tier: 2, r: 5, minD1: 9, maxD1: 9, dirCap: 8000000 },
  { tier: 2, r: 1, minD1: 13, maxD1: 13, dirCap: 8000000 },
  { tier: 2, r: 0, minD1: 14, maxD1: 14, dirCap: 8000000 },
  // G1 Tier 1: r = 6, d1 <= 7
  { tier: 1, r: 6, minD1: 0, maxD1: 7, dirCap: 2500000 },
];

const T1_PASS2_STAGES: T1Stage[] = [
  // T1 Tier 0: S = 7, S = 6 (capK = 11), S = 5 (capK = 12, exact T1 PDBs <= 12)
  { tier: 0, S: 7, r: 3, capK: 11, leafCap: 50000, dirCap: 5000000 },
  { tier: 0, S: 7, r: 2, capK: 11, leafCap: 50000, dirCap: 5000000 },
  { tier: 0, S: 7, r: 1, capK: 11, leafCap: 50000, dirCap: 5000000 },
  { tier: 0, S: 7, r: 0, capK: 11, leafCap: 50000, dirCap: 6000000 },
  { tier: 0, S: 6, r: 3, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 6, r: 2, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 6, r: 1, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 6, r: 0, capK: 11, leafCap: 50000, dirCap: 4000000 },
  { tier: 0, S: 5, r: 2, capK: 12, leafCap: 50000, dirCap: 3000000 },
  { tier: 0, S: 5, r: 1, capK: 12, leafCap: 50000, dirCap: 3000000 },
  { tier: 0, S: 5, r: 0, capK: 12, leafCap: 50000, dirCap: 3000000 },
  // T1 Tier 1: S = 8 (capK = 10)
  { tier: 1, S: 8, r: 4, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 3, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 2, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 1, capK: 10, leafCap: 50000, dirCap: 4000000 },
  { tier: 1, S: 8, r: 0, capK: 10, leafCap: 50000, dirCap: 5000000 },
];

const URF_PASS2_STAGES: URFStage[] = [
  // URF Tier 0: S = 9 then S = 8 (cost-per-position order)
  { tier: 0, S: 9, r: 2, capK: 9, leafCap: 50000, dirCap: 1500000 },
  { tier: 0, S: 9, r: 1, capK: 9, leafCap: 50000, dirCap: 1500000 },
  { tier: 0, S: 9, r: 3, capK: 9, leafCap: 50000, dirCap: 1500000 },
  { tier: 0, S: 9, r: 4, capK: 9, leafCap: 50000, dirCap: 1500000 },
  { tier: 0, S: 9, r: 0, capK: 9, leafCap: 50000, dirCap: 1500000 },
  { tier: 0, S: 8, r: 2, capK: 9, leafCap: 50000, dirCap: 1000000 },
  { tier: 0, S: 8, r: 1, capK: 9, leafCap: 50000, dirCap: 1000000 },
  { tier: 0, S: 8, r: 3, capK: 9, leafCap: 50000, dirCap: 1000000 },
  { tier: 0, S: 8, r: 4, capK: 9, leafCap: 50000, dirCap: 1000000 },
  { tier: 0, S: 8, r: 0, capK: 9, leafCap: 50000, dirCap: 1000000 },
  // URF Tier 1: S = 10 (all 6 stages ordered by measured cost/covered-position: r=2,1,3,4,5,0)
  { tier: 1, S: 10, r: 2, capK: 7, leafCap: 50000, dirCap: 2000000 },
  { tier: 1, S: 10, r: 1, capK: 7, leafCap: 50000, dirCap: 2000000 },
  { tier: 1, S: 10, r: 3, capK: 7, leafCap: 50000, dirCap: 2000000 },
  { tier: 1, S: 10, r: 4, capK: 7, leafCap: 50000, dirCap: 2000000 },
  { tier: 1, S: 10, r: 5, capK: 7, leafCap: 50000, dirCap: 2000000 },
  { tier: 1, S: 10, r: 0, capK: 7, leafCap: 50000, dirCap: 2500000 },
];

// Unified priority ordering across G1-MITM, T1-RouteM, and URF-MITM by expected points/sec:
//   0: G1 S=13 (r=4,3,2,1,5,0) on >=19 (~1.3 s/cube via B_G1(6)+Bloom; cracks ~65% before URF!)
//   1: URF S=9 on remaining >=19 (~1.3 s/cube via B_URF(5))
//   2: T1 S=7 on 18 (~0.15 s/cube at k=10, highest 18->17 pts/sec)
//   3: G1 S=14 r=4 on stubborn >=19 (~2.2 s/cube via B_G1(6)+Bloom; rescues 19->17/18!)
//   4: URF S=9,8 on 18 (~0.35 s/cube via B_URF(5))
//   5: G1 S=13 r=4,3 on 18 (~0.4 s/cube via B_G1(6)+Bloom)
//   6: URF S=10 r=2 on 18 (~0.35 s/cube via B_URF(5))
//   7: G1 S=13 r=2,1,5,0 on 18 (~0.65 s/cube via B_G1(6)+Bloom)
//   8: T1 S=6,5 on 18 (~0.9 s/cube at k=11..12) + T1 S=7,6,5 on 17 (~0.25 s/cube)
//   9: URF S=9,8 on 17 (~0.3 s/cube via B_URF(5))
//  10: G1 S=14 r=3,2,5,1,0 on stubborn >=19
//  11: T1 S=7,6,5 on remaining >=19
//  12: URF S=10 r=1,3,4,5,0 on 18 (~0.4 s/stage/cube)
//  13: T1 S=8 on 18 + G1 S=13 r=4,3 on 17 + T1 S=8 on 17
//  14: G1 S=13 r=2,1,5,0 on 17 + URF S=10 on 17 + T1 S=8 on >=19 + G1 r=6 on >=17
//  15: G1 S=13 r=4,3 on 16 + G1 S=14 on 17..18
function g1EffTier(stg: G1Stage, bestLen: number): number {
  if (bestLen <= 16) return stg.tier === 0 && (stg.r === 4 || stg.r === 3) ? 15 : 99;
  if (stg.tier === 0) {
    if (bestLen >= 19) return 0;
    if (bestLen === 18) return stg.r === 4 || stg.r === 3 ? 5 : 7;
    return stg.r === 4 || stg.r === 3 ? 13 : 14;
  }
  if (stg.tier === 2) {
    if (bestLen >= 19) return stg.r === 4 ? 3 : 10;
    return 15;
  }
  return 14;
}

function t1EffTier(stg: T1Stage, bestLen: number): number {
  if (bestLen <= 16) return 99;
  if (stg.tier === 0) {
    if (bestLen >= 19) return 11;
    if (bestLen === 18) return stg.S === 7 ? 2 : 8;
    return 8;
  }
  if (bestLen >= 19) return 14;
  return 13;
}

function urfEffTier(stg: URFStage, bestLen: number): number {
  if (bestLen <= 16) return 99;
  if (stg.tier === 0) {
    if (bestLen >= 19) return 1;
    if (bestLen === 18) return 4;
    return 9;
  }
  if (bestLen === 18) return stg.r === 2 ? 6 : 12;
  if (bestLen === 17) return 14;
  return 99;
}

// Total deterministic work budget per cube (Pass 1 + Pass 2 G1-MITM + T1-RouteM + URF-MITM):
// 18,000,000 units/cube = 180M units (~0.93x v5-dual CPU time; ~36-38s on slow local VM).
const WORK_PER_CUBE = 18000000;
const PASS1_DIR_CAP = 1200000;

type CubeState = {
  id: string;
  facelets: string;
  invFacelets: string;
  orig: Cubie;
  dirs: DirCube[];
  urfDirs: URFDirCube[] | null;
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
    states.push({ id: e.id, facelets: e.facelets, invFacelets: invF, orig, dirs, urfDirs: null, bestSol: null, bestLen: 23 });
  }

  const getUrfDirs = (st: CubeState): URFDirCube[] => {
    if (st.urfDirs !== null) return st.urfDirs;
    const ud: URFDirCube[] = [];
    for (const isInv of [false, true]) {
      const bf = isInv ? st.invFacelets : st.facelets;
      for (let r8 = 0; r8 < 8; r8++) {
        ud.push({ isInv, r8, cube: parseFacelets(ROTS_8[r8].rotFacelets(bf))! });
      }
    }
    st.urfDirs = ud;
    return ud;
  };

  const makeOnFound = (st: CubeState) => (solInAxis: number[], suffix: number[], dir: DirCube): void => {
    const full = suffix.length > 0 ? solInAxis.concat(suffix) : solInAxis;
    if (full.length >= st.bestLen) return;
    let mvs = full.map((m) => AXIS_MOVE_BACK[dir.ax][m]);
    if (dir.isInv) mvs = mvs.reverse().map((m) => INV_MOVE[m]);
    if (!verifySolution(st.orig, mvs)) return;
    st.bestSol = mvs;
    st.bestLen = mvs.length;
  };

  const makeOnFoundURF = (st: CubeState) => (solInRot: number[], suffix: number[], dir: URFDirCube): void => {
    const full = suffix.length > 0 ? solInRot.concat(suffix) : solInRot;
    if (full.length >= st.bestLen) return;
    let mvs = full.map((m) => ROTS_8[dir.r8].moveBack[m]);
    if (dir.isInv) mvs = mvs.reverse().map((m) => INV_MOVE[m]);
    if (!verifySolution(st.orig, mvs)) return;
    st.bestSol = mvs;
    st.bestLen = mvs.length;
  };

  let remWork = WORK_PER_CUBE * states.length;

  // Pass 1: Fast S <= 12 Sliding G1 MITM Window on every cube
  for (const st of states) {
    const onFound = makeOnFound(st);
    for (const [rLen, minD1, maxD1] of STAGES_G1_S12) {
      if (minD1 + rLen >= st.bestLen) continue;
      for (const dir of st.dirs) {
        const used = runG1Stage(dir, rLen, minD1, maxD1, () => st.bestLen, onFound, PASS1_DIR_CAP);
        remWork -= used;
      }
    }
    if (st.bestSol === null) {
      st.bestLen = 31;
      for (const dir of st.dirs) {
        if (st.bestSol !== null) break;
        const used = runG1Stage(dir, 0, 0, 12, () => st.bestLen, onFound, 2500000);
        remWork -= used;
      }
    }
  }

  // Pass 2: Deterministic triple-subgroup scheduler across G1-MITM, T1-RouteM & URF-MITM
  const g1Done = new Int32Array(states.length);
  const t1Done = new Int32Array(states.length);
  const urfDone = new Int32Array(states.length);
  while (remWork > 0) {
    let bestI = -1;
    let bestKind = 0; // 0 = G1, 1 = T1, 2 = URF
    let bestEffTier = 99;
    let bestStagePos = 0;

    for (let i = 0; i < states.length; i++) {
      const len = states[i].bestLen;
      if (len <= 15) continue;

      const gm = g1Done[i];
      for (let j = 0; j < G1_PASS2_STAGES.length; j++) {
        if (gm & (1 << j)) continue;
        const g = G1_PASS2_STAGES[j];
        if (g.minD1 + g.r >= len) continue;
        const eff = g1EffTier(g, len);
        if (
          eff < 99 && (
            bestI < 0 ||
            eff < bestEffTier ||
            (eff === bestEffTier && len > states[bestI].bestLen) ||
            (eff === bestEffTier && len === states[bestI].bestLen && j < bestStagePos)
          )
        ) {
          bestI = i; bestKind = 0; bestEffTier = eff; bestStagePos = j;
        }
      }

      if (len >= 17) {
        const tm = t1Done[i];
        for (let j = 0; j < T1_PASS2_STAGES.length; j++) {
          if (tm & (1 << j)) continue;
          const t = T1_PASS2_STAGES[j];
          if (len - 1 - t.S > t.capK || t.S >= len) continue;
          const eff = t1EffTier(t, len);
          if (
            eff < 99 && (
              bestI < 0 ||
              eff < bestEffTier ||
              (eff === bestEffTier && len > states[bestI].bestLen) ||
              (eff === bestEffTier && len === states[bestI].bestLen && j < bestStagePos)
            )
          ) {
            bestI = i; bestKind = 1; bestEffTier = eff; bestStagePos = j;
          }
          break;
        }

        const um = urfDone[i];
        for (let j = 0; j < URF_PASS2_STAGES.length; j++) {
          if (um & (1 << j)) continue;
          const u = URF_PASS2_STAGES[j];
          if (len - 1 - u.S > u.capK || u.S >= len) continue;
          const eff = urfEffTier(u, len);
          if (
            eff < 99 && (
              bestI < 0 ||
              eff < bestEffTier ||
              (eff === bestEffTier && len > states[bestI].bestLen) ||
              (eff === bestEffTier && len === states[bestI].bestLen && j < bestStagePos)
            )
          ) {
            bestI = i; bestKind = 2; bestEffTier = eff; bestStagePos = j;
          }
          break;
        }
      }
    }

    if (bestI < 0) break;
    const st = states[bestI];

    if (bestKind === 0) {
      const onFound = makeOnFound(st);
      g1Done[bestI] |= 1 << bestStagePos;
      const stg = G1_PASS2_STAGES[bestStagePos];
      const lenBefore = st.bestLen;
      if (stg.minD1 + stg.r >= lenBefore) continue;
      for (const dir of st.dirs) {
        if (remWork <= 0) break;
        if (stg.tier === 2 && st.bestLen < lenBefore) break;
        const cap = remWork < stg.dirCap ? remWork : stg.dirCap;
        const used = runG1Stage(dir, stg.r, stg.minD1, stg.maxD1, () => st.bestLen, onFound, cap);
        remWork -= used;
      }
    } else if (bestKind === 1) {
      const onFound = makeOnFound(st);
      t1Done[bestI] |= 1 << bestStagePos;
      const stg = T1_PASS2_STAGES[bestStagePos];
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
    } else {
      const onFoundURF = makeOnFoundURF(st);
      urfDone[bestI] |= 1 << bestStagePos;
      const stg = URF_PASS2_STAGES[bestStagePos];
      const d1 = stg.S - stg.r;
      const lenBefore = st.bestLen;
      if (lenBefore - 1 - stg.S > stg.capK || stg.S >= lenBefore) continue;
      const uDirs = getUrfDirs(st);
      for (const dir of uDirs) {
        if (remWork <= 0 || st.bestLen < lenBefore) break;
        if (stg.r === d1 && dir.isInv) continue;
        const cap = remWork < stg.dirCap ? remWork : stg.dirCap;
        const used = runURFStage(dir, stg.r, d1, stg.capK, stg.leafCap, () => st.bestLen, onFoundURF, cap);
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

buildAllTables();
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
