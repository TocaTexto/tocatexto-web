/**
 * ============================================================================
 * TOCATEXTO — GERADOR LOCAL DE QR CODE SVG (web_v30_00_blindagem_seguranca)
 * ============================================================================
 * Implementação 100% local e autocontida do padrão ISO/IEC 18004 (Modo Byte,
 * correção de erro nível M, versões 1 a 20 — suporta até 666 bytes UTF-8,
 * cobrindo com folga qualquer payload BR Code PIX EMVCo).
 * Elimina completamente a dependência de serviços externos como api.qrserver.com.
 */
(function (global) {
  "use strict";

  // Tabelas GF(256) com polinômio primitivo x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const root = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const factor = buf[i];
      if (factor !== 0) {
        for (let j = 0; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], factor);
        }
      }
    }
    return buf.slice(data.length);
  }

  // Especificações ISO/IEC 18004 — Nível M (EC Level M) para versões 1..20:
  // [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCodewordsGroup1, numBlocksGroup2, dataCodewordsGroup2]
  const VERSION_SPECS_M = {
    1:  [26,   10, 1, 16, 0, 0],
    2:  [44,   16, 1, 28, 0, 0],
    3:  [70,   26, 1, 44, 0, 0],
    4:  [100,  18, 2, 32, 0, 0],
    5:  [134,  24, 2, 43, 0, 0],
    6:  [172,  16, 4, 27, 0, 0],
    7:  [196,  18, 4, 31, 0, 0],
    8:  [242,  22, 2, 38, 2, 39],
    9:  [292,  22, 3, 36, 2, 37],
    10: [346,  26, 4, 43, 1, 44],
    11: [404,  30, 1, 50, 4, 51],
    12: [466,  22, 6, 36, 2, 37],
    13: [532,  22, 8, 37, 1, 38],
    14: [581,  24, 4, 40, 5, 41],
    15: [655,  24, 5, 41, 5, 42],
    16: [733,  28, 7, 45, 3, 46],
    17: [815,  28, 10, 46, 1, 47],
    18: [901,  26, 9, 43, 4, 44],
    19: [991,  26, 3, 44, 11, 45],
    20: [1085, 26, 3, 41, 13, 42],
  };

  // Coordenadas dos padrões de alinhamento por versão
  const ALIGNMENT_PATTERNS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
    11: [6, 30, 54],
    12: [6, 32, 58],
    13: [6, 34, 62],
    14: [6, 26, 46, 66],
    15: [6, 26, 48, 70],
    16: [6, 26, 50, 74],
    17: [6, 30, 54, 78],
    18: [6, 30, 56, 82],
    19: [6, 30, 58, 86],
    20: [6, 34, 62, 90],
  };

  function utf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str);
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function chooseVersion(byteLen) {
    for (let v = 1; v <= 20; v++) {
      const spec = VERSION_SPECS_M[v];
      const totalDataBytes = spec[2] * spec[3] + spec[4] * spec[5];
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= totalDataBytes * 8) {
        return v;
      }
    }
    throw new Error("Payload excede capacidade máxima suportada pelo gerador local de QR Code.");
  }

  function encodeDataCodewords(bytes, version) {
    const spec = VERSION_SPECS_M[version];
    const totalDataBytes = spec[2] * spec[3] + spec[4] * spec[5];
    const bits = [];

    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    }

    // Modo Byte (0100)
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) {
      pushBits(bytes[i], 8);
    }

    // Terminador (até 4 bits zero)
    const maxBits = totalDataBytes * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);

    // Alinha ao byte
    while (bits.length % 8 !== 0) bits.push(0);

    // Converte para bytes e preenche com 0xEC / 0x11
    const codewords = new Uint8Array(totalDataBytes);
    let byteIdx = 0;
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords[byteIdx++] = b;
    }
    const pad = [0xec, 0x11];
    let p = 0;
    while (byteIdx < totalDataBytes) {
      codewords[byteIdx++] = pad[p & 1];
      p++;
    }
    return codewords;
  }

  function interleaveBlocks(dataCodewords, version) {
    const [, ecPerBlock, g1Count, g1Data, g2Count, g2Data] = VERSION_SPECS_M[version];
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;

    for (let i = 0; i < g1Count; i++) {
      const blk = dataCodewords.slice(offset, offset + g1Data);
      offset += g1Data;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPerBlock));
    }
    for (let i = 0; i < g2Count; i++) {
      const blk = dataCodewords.slice(offset, offset + g2Data);
      offset += g2Data;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPerBlock));
    }

    const out = [];
    const maxDataLen = Math.max(g1Data, g2Data);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < dataBlocks.length; b++) {
        if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        out.push(ecBlocks[b][i]);
      }
    }
    return new Uint8Array(out);
  }

  function createMatrix(size) {
    const m = new Array(size);
    const isFunc = new Array(size);
    for (let r = 0; r < size; r++) {
      m[r] = new Uint8Array(size);
      isFunc[r] = new Uint8Array(size);
    }
    return { m, isFunc, size };
  }

  function setFuncModule(grid, r, c, dark) {
    if (r < 0 || c < 0 || r >= grid.size || c >= grid.size) return;
    grid.m[r][c] = dark ? 1 : 0;
    grid.isFunc[r][c] = 1;
  }

  function drawFinderPattern(grid, row, col) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || c < 0 || r >= grid.size || c >= grid.size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFuncModule(grid, r, c, inOuter && (onBorder || inCore));
      }
    }
  }

  function drawAlignmentPattern(grid, cr, cc) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        setFuncModule(grid, cr + dr, cc + dc, dark);
      }
    }
  }

  function drawFunctionPatterns(grid, version) {
    const n = grid.size;
    // Timing patterns
    for (let i = 0; i < n; i++) {
      setFuncModule(grid, 6, i, i % 2 === 0);
      setFuncModule(grid, i, 6, i % 2 === 0);
    }
    // Finder patterns
    drawFinderPattern(grid, 0, 0);
    drawFinderPattern(grid, 0, n - 7);
    drawFinderPattern(grid, n - 7, 0);

    // Alignment patterns
    const pos = ALIGNMENT_PATTERNS[version] || [];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const isCorner =
          (i === 0 && j === 0) ||
          (i === 0 && j === pos.length - 1) ||
          (i === pos.length - 1 && j === 0);
        if (!isCorner) {
          drawAlignmentPattern(grid, pos[i], pos[j]);
        }
      }
    }

    // Reserve format info areas (serão preenchidos com a máscara escolhida)
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFuncModule(grid, 8, i, false);
        setFuncModule(grid, i, 8, false);
      }
    }
    for (let i = n - 8; i < n; i++) {
      setFuncModule(grid, 8, i, false);
      setFuncModule(grid, i, 8, false);
    }
    // Dark module fixo
    setFuncModule(grid, n - 8, 8, true);

    // Version info (versões >= 7)
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      }
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = ((bits >>> i) & 1) === 1;
        const a = n - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFuncModule(grid, a, b, bit);
        setFuncModule(grid, b, a, bit);
      }
    }
  }

  function drawCodewords(grid, allCodewords) {
    const n = grid.size;
    let bitIdx = 0;
    const totalBits = allCodewords.length * 8;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++) {
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? n - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!grid.isFunc[r][c]) {
            let dark = false;
            if (bitIdx < totalBits) {
              dark = ((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
            }
            grid.m[r][c] = dark ? 1 : 0;
            bitIdx++;
          }
        }
      }
    }
  }

  function maskBit(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function applyMask(grid, mask) {
    const n = grid.size;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!grid.isFunc[r][c] && maskBit(mask, r, c)) {
          grid.m[r][c] ^= 1;
        }
      }
    }
  }

  function drawFormatBits(grid, mask) {
    // EC Level M = 00
    const data = (0b00 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    const bits = ((data << 10) | rem) ^ 0x5412;
    const n = grid.size;

    for (let i = 0; i <= 5; i++) setFuncModule(grid, 8, i, ((bits >>> i) & 1) === 1);
    setFuncModule(grid, 8, 7, ((bits >>> 6) & 1) === 1);
    setFuncModule(grid, 8, 8, ((bits >>> 7) & 1) === 1);
    setFuncModule(grid, 7, 8, ((bits >>> 8) & 1) === 1);
    for (let i = 9; i < 15; i++) setFuncModule(grid, 14 - i, 8, ((bits >>> i) & 1) === 1);

    for (let i = 0; i < 8; i++) setFuncModule(grid, n - 1 - i, 8, ((bits >>> i) & 1) === 1);
    for (let i = 8; i < 15; i++) setFuncModule(grid, 8, n - 15 + i, ((bits >>> i) & 1) === 1);
    setFuncModule(grid, n - 8, 8, true);
  }

  function penaltyScore(grid) {
    const n = grid.size;
    const m = grid.m;
    let score = 0;

    // Regra 1: runs de >= 5 módulos iguais
    for (let r = 0; r < n; r++) {
      let runColor = m[r][0], runLen = 1;
      for (let c = 1; c < n; c++) {
        if (m[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = m[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (let c = 0; c < n; c++) {
      let runColor = m[0][c], runLen = 1;
      for (let r = 1; r < n; r++) {
        if (m[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = m[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }

    // Regra 2: blocos 2x2
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = m[r][c];
        if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) {
          score += 3;
        }
      }
    }

    // Regra 4: proporção de módulos escuros
    let dark = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) dark += m[r][c];
    }
    const pct = (dark * 100) / (n * n);
    const k = Math.floor(Math.abs(pct - 50) / 5);
    score += k * 10;

    return score;
  }

  function gerarMatriz(texto) {
    const bytes = utf8Bytes(String(texto || ""));
    const version = chooseVersion(bytes.length);
    const size = version * 4 + 17;
    const dataCw = encodeDataCodewords(bytes, version);
    const allCw = interleaveBlocks(dataCw, version);

    const grid = createMatrix(size);
    drawFunctionPatterns(grid, version);
    drawCodewords(grid, allCw);

    let bestMask = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(grid, mask);
      drawFormatBits(grid, mask);
      const sc = penaltyScore(grid);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = mask;
      }
      applyMask(grid, mask); // desfaz XOR
    }
    applyMask(grid, bestMask);
    drawFormatBits(grid, bestMask);

    return {
      version,
      size,
      mask: bestMask,
      modules: grid.m,
    };
  }

  function gerarSvgString(texto, opcoes) {
    const opts = opcoes || {};
    const margem = Number.isFinite(opts.margem) ? Math.max(2, opts.margem) : 4;
    const tamanho = Number.isFinite(opts.tamanho) ? Math.max(80, opts.tamanho) : 220;
    const fg = opts.corFrente || "#000000";
    const bg = opts.corFundo || "#ffffff";
    const qr = gerarMatriz(texto);
    const dim = qr.size + margem * 2;

    const paths = [];
    for (let r = 0; r < qr.size; r++) {
      const row = qr.modules[r];
      let c = 0;
      while (c < qr.size) {
        if (row[c]) {
          const start = c;
          while (c < qr.size && row[c]) c++;
          const len = c - start;
          paths.push(`M${start + margem},${r + margem}h${len}v1h-${len}z`);
        } else {
          c++;
        }
      }
    }

    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" ` +
      `width="${tamanho}" height="${tamanho}" shape-rendering="crispEdges">` +
      `<rect width="100%" height="100%" fill="${bg}"/>` +
      `<path fill="${fg}" d="${paths.join("")}"/>` +
      `</svg>`
    );
  }

  function gerarSvgDataUrl(texto, opcoes) {
    const svg = gerarSvgString(texto, opcoes);
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  const api = {
    gerarMatriz,
    gerarSvgString,
    gerarSvgDataUrl,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.TocaTextoQR = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
