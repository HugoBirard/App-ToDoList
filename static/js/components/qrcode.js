/**
 * Générateur de QR Code SVG pur JavaScript (zéro dépendance externe).
 * Conforme ISO/IEC 18004 — Mode Byte, Correction d'erreur L (Versions 1 à 10, jusqu'à 271 octets).
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Tables Version 1..10, EC Level L: [totalDataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignPositions]
const VERSION_TABLE = [
  null,
  [19, 7, 1, 19, 0, 0, []],
  [34, 10, 1, 34, 0, 0, [6, 18]],
  [55, 15, 1, 55, 0, 0, [6, 22]],
  [80, 20, 1, 80, 0, 0, [6, 26]],
  [108, 26, 1, 108, 0, 0, [6, 30]],
  [136, 18, 2, 68, 0, 0, [6, 34]],
  [156, 20, 2, 78, 0, 0, [6, 22, 38]],
  [194, 24, 2, 97, 0, 0, [6, 24, 42]],
  [232, 30, 2, 116, 0, 0, [6, 26, 46]],
  [274, 18, 2, 68, 2, 69, [6, 28, 50]],
];

// Bits d'information de version (V7..V10) précalculés BCH(18,6)
const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

// Bits de format pour EC Level L (01) et masques 0..7 (BCH(15,5) XOR 0x5412)
const FORMAT_BITS_L = [
  0x77c4, 0x72f3, 0x7daa, 0x789d,
  0x662f, 0x6318, 0x6c41, 0x6976,
];

function chooseVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const cap = VERSION_TABLE[v][0];
    const headerBits = 4 + (v < 10 ? 8 : 16);
    const maxBytes = Math.floor((cap * 8 - headerBits) / 8);
    if (byteLen <= maxBytes) return v;
  }
  return -1;
}

function buildCodewords(bytes, version) {
  const [totalData, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = VERSION_TABLE[version];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  let padIdx = 0;
  const padBytes = [0xec, 0x11];
  while (data.length < totalData) {
    data.push(padBytes[padIdx & 1]);
    padIdx++;
  }

  // Découper en blocs + Reed-Solomon + entrelacement
  const blocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1Blocks; i++) {
    const blk = new Uint8Array(data.slice(offset, offset + g1Data));
    offset += g1Data;
    blocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }
  for (let i = 0; i < g2Blocks; i++) {
    const blk = new Uint8Array(data.slice(offset, offset + g2Data));
    offset += g2Data;
    blocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  const out = [];
  const maxDataLen = Math.max(g1Data, g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of blocks) {
      if (i < b.length) out.push(b[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const eb of ecBlocks) {
      if (i < eb.length) out.push(eb[i]);
    }
  }
  return out;
}

function buildMatrix(version, codewords) {
  const size = version * 4 + 17;
  const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      mat[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  // Finder patterns + séparateurs
  const drawFinder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = tc + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCenter) ? 1 : 0);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const alignPos = VERSION_TABLE[version][6];
  for (const ar of alignPos) {
    for (const ac of alignPos) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const val = Math.max(Math.abs(dr), Math.abs(dc)) !== 1 ? 1 : 0;
          setFunc(ar + dr, ac + dc, val);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0 ? 1 : 0);
    setFunc(i, 6, i % 2 === 0 ? 1 : 0);
  }

  // Dark module
  setFunc(size - 8, 8, 1);

  // Réserver zones Format Info
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, 0);
    setFunc(size - 1 - i, 8, 0);
  }

  // Version Info (V7+)
  if (version >= 7 && VERSION_INFO_BITS[version] !== undefined) {
    const vBits = VERSION_INFO_BITS[version];
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >> i) & 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFunc(r, c, bit);
      setFunc(c, r, bit);
    }
  }

  // Placer les bits de données (zigzag)
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (isFunc[row][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        mat[row][c] = bit;
      }
    }
    upward = !upward;
  }

  // Appliquer Masque 0 ((row + col) % 2 === 0)
  const maskIdx = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunc[r][c] && ((r + c) % 2 === 0)) {
        mat[r][c] ^= 1;
      }
    }
  }

  // Écrire les 15 bits de format (EC L + Masque 0)
  const fmt = FORMAT_BITS_L[maskIdx];
  const fBit = (i) => (fmt >> i) & 1;
  // Copie 1 (autour du finder haut-gauche)
  for (let i = 0; i <= 5; i++) mat[8][i] = fBit(14 - i);
  mat[8][7] = fBit(8);
  mat[8][8] = fBit(7);
  mat[7][8] = fBit(6);
  for (let i = 0; i <= 5; i++) mat[5 - i][8] = fBit(5 - i);
  // Copie 2 (haut-droite & bas-gauche)
  for (let i = 0; i <= 6; i++) mat[size - 1 - i][8] = fBit(14 - i);
  for (let i = 0; i <= 7; i++) mat[8][size - 8 + i] = fBit(7 - i);

  return mat;
}

/**
 * Génère un élément SVG net représentant le QR Code du texte fourni.
 */
export function renderQrCodeSvg(text, sizePx = 180) {
  if (!text) return '';
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  if (version < 0) return '';

  const codewords = buildCodewords(bytes, version);
  const mat = buildMatrix(version, codewords);
  const n = mat.length;
  const quiet = 3;
  const total = n + quiet * 2;

  let path = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c] === 1) {
        path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR Code de liaison ToDoList"><rect width="${total}" height="${total}" fill="#ffffff" rx="2"/><path d="${path}" fill="#0f172a"/></svg>`;
}
