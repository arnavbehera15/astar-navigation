"use strict";
const MAX_SIDE = 1600;

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, sat = 0;
  if (max !== min) {
    const d = max - min;
    sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h, s: sat, l };
}

/** Classify one cell colour → "start" | "goal" | "wall" | "open". */
function classifyCell(c) {
  const { r, g, b } = c;
  const { h, s, l } = rgbToHsl(r, g, b);
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);

  if (l < 0.32 && chroma < 70) return "wall";                 // black block
  if (l > 0.80 && chroma < 42) return "open";                 // white
  if (l > 0.70 && s < 0.18) return "open";                    // grey
  if (s > 0.22 && l > 0.12 && l < 0.94) {
    if (h >= 185 && h <= 265) return "start";                 // blue
    if (h <= 20 || h >= 335) return "goal";                   // red
  }
  if (b > r + 34 && b > g + 18 && l < 0.90) return "start";    // washed-out blue
  if (r > g + 40 && r > b + 30 && l < 0.88) return "goal";     // washed-out red
  return "open";
}

/* ---------- edge signal: how hard do colours change across the image? ---------- */

function edgeEnergy(data, W, H, box, vertical) {
  const size = vertical ? W : H;                 // index by ABSOLUTE pixel position
  const E = new Array(size).fill(0);
  const lo = vertical ? box.x : box.y;
  const hi = lo + (vertical ? box.w : box.h);
  const alongLo = vertical ? box.y : box.x;
  const alongHi = alongLo + (vertical ? box.h : box.w);

  // every row (or column) contributes, so even a tiny maze gives a clean signal
  for (let t = Math.max(1, lo + 1); t < hi; t++) {
    let sum = 0;
    for (let u = alongLo; u < alongHi; u++) {
      const ax = vertical ? t - 1 : u;
      const ay = vertical ? u : t - 1;
      const bx = vertical ? t : u;
      const by = vertical ? u : t;
      const i = (ay * W + ax) * 4, j = (by * W + bx) * 4;
      const d = Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]);
      if (d > 10) sum += d;                        // ignore gentle shading
    }
    E[t] = sum / Math.max(1, alongHi - alongLo);
  }
  return { E, lo, hi };
}

/** Peak positions of an edge signal (local maxima above the average). */
function edgePeaks(sig) {
  const { E, lo, hi } = sig;
  let mean = 0, max = 0;
  for (let t = lo; t < hi; t++) { mean += E[t]; if (E[t] > max) max = E[t]; }
  mean /= Math.max(1, hi - lo);

  const raw = [];
  for (let t = lo + 1; t < hi - 1; t++) {
    if (E[t] >= E[t - 1] && E[t] >= E[t + 1] && E[t] > mean * 1.2 && E[t] > max * 0.12) raw.push(t);
  }
  const merged = [];
  for (const t of raw) {
    if (merged.length && t - merged[merged.length - 1] <= 3) {
      merged[merged.length - 1] = Math.round((merged[merged.length - 1] + t) / 2);
    } else merged.push(t);
  }
  return { peaks: merged, mean, max };
}

/** Score every plausible cell count: does the lattice land on real edges, and
 *  does it explain all of them? The best count wins. */
function fitAxis(sig, minSpan) {
  const { E, lo, hi } = sig;
  const span = hi - lo;
  if (span < minSpan) return null;
  const { peaks, mean } = edgePeaks(sig);

  const at = t => {
    let m = 0;
    const c = Math.round(t);
    for (let d = -2; d <= 2; d++) { const q = c + d; if (q >= lo && q < hi) m = Math.max(m, E[q]); }
    return m;
  };
  const nearPeak = (t, tol) => {
    const c = Math.round(t);
    for (const p of peaks) if (Math.abs(p - c) <= tol) return true;
    return false;
  };

  // strongest strokes make good anchors for the lattice origin
  const anchors = peaks.slice().sort((a, b) => E[b] - E[a]).slice(0, 8);

  const candidates = [];
  for (let n = 2; n <= 40; n++) {
    const pitch = span / n;
    if (pitch < 5) break;
    const tol = Math.max(2, pitch * 0.14);

    const tryOrigin = origin0 => {
      const origin = Math.round(origin0);
      if (origin < lo - pitch * 0.6 || origin + n * pitch > hi + pitch * 0.6) return null;
      const edges = [];
      let onEdge = 0, strength = 0;
      for (let k = 0; k <= n; k++) {
        const e = origin + k * pitch;
        edges.push(e);
        strength += at(e);
        if (nearPeak(e, tol)) onEdge++;
      }
      const precision = onEdge / edges.length;
      const recall = peaks.length
        ? peaks.filter(p => edges.some(e => Math.abs(e - p) <= tol)).length / peaks.length
        : 0;
      const f1 = precision + recall > 0 ? 2 * precision * recall / (precision + recall) : 0;
      return { n, edges, f1, precision, recall, strength };
    };

    // normally the grid fills the detected area; if that fits poorly (a caption,
    // an off-centre crop) also try anchoring on the strongest strokes
    let pick = tryOrigin(lo);
    const alt1 = tryOrigin(hi - n * pitch);
    if (alt1 && (!pick || alt1.f1 > pick.f1)) pick = alt1;
    if (!pick || pick.f1 < 0.85) {
      for (const a2 of anchors) {
        const cand = tryOrigin(a2);
        if (cand && (!pick || cand.f1 > pick.f1)) pick = cand;
      }
    }
    if (pick) {
      pick.score = pick.f1;
      candidates.push(pick);
    }
  }

  if (!candidates.length) return null;

  // a lattice twice too fine still "hits" half the edges, so among near-ties
  // take the coarsest (smallest cell count)
  let top = 0;
  for (const c of candidates) if (c.score > top) top = c.score;
  const near = candidates.filter(c => c.score >= top - 0.03);
  near.sort((a, b) => a.n - b.n);
  return near[0];
}

/** Thin grey/black strokes that run the full width/height — real grid lines. */
function findGridLines(data, W, box, vertical) {
  const span   = vertical ? box.w : box.h;
  const across = vertical ? box.h : box.w;
  const flags  = new Array(span).fill(false);

  for (let t = 0; t < span; t++) {
    let ink = 0;
    for (let u = 0; u < across; u++) {
      const x = vertical ? box.x + t : box.x + u;
      const y = vertical ? box.y + u : box.y + t;
      const i = (y * W + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const grey = (Math.max(r, g, b) - Math.min(r, g, b)) < 70;
      if (luma < 195 && grey) ink++;                 // coloured cells never count
    }
    flags[t] = ink / across > 0.55;
  }

  const runs = [], widths = [];
  let start = -1;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] && start < 0) start = i;
    if ((!flags[i] || i === flags.length - 1) && start >= 0) {
      const end = flags[i] ? i : i - 1;
      runs.push((start + end) / 2);
      widths.push(end - start + 1);
      start = -1;
    }
  }
  if (runs.length < 4) return null;

  // strokes are thin; wide dark bands mean dark cells lining up, not line work
  widths.sort((a, b) => a - b);
  if (widths[Math.floor(widths.length / 2)] > Math.max(3, span * 0.012)) return null;

  const gaps = [];
  for (let i = 1; i < runs.length; i++) gaps.push(runs[i] - runs[i - 1]);
  const pitch = gaps.slice().sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  if (!pitch || pitch < 5) return null;

  const kept = [runs[0]];
  for (let i = 1; i < runs.length; i++) {
    const d = runs[i] - kept[kept.length - 1];
    if (Math.abs(d - pitch) <= pitch * 0.35 || Math.abs(d - 2 * pitch) <= pitch * 0.35) kept.push(runs[i]);
  }
  if (kept.length < 4) return null;

  const off = vertical ? box.x : box.y;
  return kept.map(v => v + off);
}

/** Snap a lattice onto the strokes, keeping the spacing even. */
function snapEdges(edges, sig) {
  const { E, lo, hi } = sig;
  const n = edges.length - 1;
  if (n < 2) return edges;
  const snapped = edges.map(e => {
    let bestT = e, bestV = -1;
    for (let d = -3; d <= 3; d++) {
      const t = Math.round(e) + d;
      if (t <= lo || t >= hi) continue;
      if (E[t] > bestV) { bestV = E[t]; bestT = t; }
    }
    return bestT;
  });
  const first = snapped[0], pitch = (snapped[n] - snapped[0]) / n;
  const out = [];
  for (let k = 0; k <= n; k++) out.push(first + k * pitch);
  return out;
}

/** Read a grid image. Returns { ok: true, ... } or { ok: false, error }. */
function detectGrid(img) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const W = canvas.width, H = canvas.height;
  let data;
  try { data = ctx.getImageData(0, 0, W, H).data; }
  catch (e) { return { ok: false, error: "The browser blocked reading this image. Try a PNG or JPG." }; }
  return readGrid(data, W, H);
}

/* ---------- reading cells (shared by every reader) ---------- */

/** Bilinear map from grid space (u,v ∈ [0,1]) to pixels. */
function quadSampler(quad) {
  const { TL, TR, BR, BL } = quad;
  return (u, v) => {
    const tx = TL.x + (TR.x - TL.x) * u, ty = TL.y + (TR.y - TL.y) * u;
    const bx = BL.x + (BR.x - BL.x) * u, by = BL.y + (BR.y - BL.y) * u;
    return { x: tx + (bx - tx) * v, y: ty + (by - ty) * v };
  };
}

/**
 * How much of each cell is *not* the paper it's drawn on.
 *
 * A wall, a note or a marker covers most of its cell. A pen dot, a printed
 * number, a speck of dust or a JPEG artefact covers a small part of it. The
 * cut between those two is a coverage fraction, so any small impurity is
 * ignored no matter what colour it is.
 */
function readCells(data, W, H, quad, nCols, nRows) {
  const S = 9;                                    // samples per axis, per cell
  const at = quadSampler(quad);
  const cellLum = new Float32Array(nCols * nRows);
  const cellCh = new Float32Array(nCols * nRows);
  const samples = new Array(nCols * nRows);

  const peak = (nCols * nRows);
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      const list = [];
      const lums = [];
      for (let i = 0; i < S; i++) {
        for (let j = 0; j < S; j++) {
          // the middle of the cell: never the ruling, which is not content
          const u = (c + 0.15 + 0.70 * (i + 0.5) / S) / nCols;
          const v = (r + 0.15 + 0.70 * (j + 0.5) / S) / nRows;
          const p = at(u, v);
          const x = Math.max(0, Math.min(W - 1, Math.round(p.x)));
          const y = Math.max(0, Math.min(H - 1, Math.round(p.y)));
          const k = (y * W + x) * 4;
          const R = data[k], G = data[k + 1], B = data[k + 2];
          const lum = 0.299 * R + 0.587 * G + 0.114 * B;
          lums.push(lum);
          list.push({ lum, ch: Math.max(R, G, B) - Math.min(R, G, B),
                      blue: B - Math.max(R, G), red: R - Math.max(G, B) });
        }
      }
      const mid = lums.slice().sort((a, b) => a - b)[lums.length >> 1];
      cellLum[r * nCols + c] = mid;
      let chs = 0;
      for (const s of list) chs += s.ch;
      cellCh[r * nCols + c] = chs / list.length;
      samples[r * nCols + c] = list;
    }
  }

  // The paper's brightness drifts across a camera shot (a shadow, the vignette,
  // a warm lamp). Estimate it locally from neighbouring cells, taking the middle
  // of the neighbourhood so a wall or a note does not set the reference.
  const field = new Float32Array(peak);
  const rad = nCols * nRows > 400 ? 2 : 3;
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      const win = [];
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= nRows || cc >= nCols) continue;
          win.push(cellLum[rr * nCols + cc]);
        }
      }
      win.sort((a, b) => a - b);
      field[r * nCols + c] = win[win.length >> 1] || 1;
    }
  }
  // smooth the field so a single odd cell cannot tilt it
  const smooth = new Float32Array(peak);
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      let sum = 0, n = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= nRows || cc >= nCols) continue;
          sum += field[rr * nCols + cc]; n++;
        }
      }
      smooth[r * nCols + c] = sum / n || 1;
    }
  }

  const kinds = new Array(peak).fill("open");
  const stats = new Array(peak);
  let maxBlue = 0, maxRed = 0;
  for (let i = 0; i < peak; i++) {
    const ref = Math.max(24, smooth[i]);
    let foreign = 0, blue = 0, red = 0;
    for (const s of samples[i]) {
      const rel = s.lum / ref;
      const differs = rel < 0.86 || rel > 1.20 || (s.ch > 30 && (rel < 0.97 || rel > 1.06));
      if (differs) foreign++;
      if (s.blue > 24) blue++;
      if (s.red > 24) red++;
    }
    const n = samples[i].length;
    stats[i] = { cover: foreign / n, blue: blue / n, red: red / n, ref };
    if (blue / n > 0.3) maxBlue = Math.max(maxBlue, blue / n);
    if (red / n > 0.3) maxRed = Math.max(maxRed, red / n);
  }

  // A marker is a third to all of the cell in one strong colour, and the
  // strongest such cell in the picture is the marker itself.
  const pickM = (key, maxFrac) => {
    let best = -1, bestScore = 0;
    for (let i = 0; i < peak; i++) {
      const f = stats[i][key];
      if (f < Math.max(0.33, maxFrac * 0.55)) continue;
      const score = f + stats[i].cover * 0.15;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best;
  };
  const startIdx = pickM("blue", maxBlue), goalIdx = pickM("red", maxRed);

  for (let i = 0; i < peak; i++) {
    if (i === startIdx) kinds[i] = "start";
    else if (i === goalIdx) kinds[i] = "goal";
    else if (stats[i].cover > 0.52) kinds[i] = "wall";
  }

  return { kinds, stats,
           startIdx: startIdx === goalIdx ? -1 : startIdx,
           goalIdx: startIdx === goalIdx ? -1 : goalIdx };
}

/** Turn a set of raw edge positions into the quad the cells live in. */
function latticeQuad(xE, yE) {
  const x0 = xE[0], x1 = xE[xE.length - 1];
  const y0 = yE[0], y1 = yE[yE.length - 1];
  return { TL: { x: x0, y: y0 }, TR: { x: x1, y: y0 },
           BR: { x: x1, y: y1 }, BL: { x: x0, y: y1 } };
}

/* ---------- lines that span the grid, versus marks that don't ---------- */
/**
 * Line coverage: for each x, the fraction of the band's rows that show a sharp
 * colour change there, allowing the line to be slanted. A ruling line covers
 * every row; a printed number or a pen dot covers only a few. This is what
 * separates the grid from the marks on it.
 */
function lineCoverage(data, W, H, box, vertical) {
  const size = vertical ? W : H;
  const lo = vertical ? box.x : box.y;
  const hi = lo + (vertical ? box.w : box.h);
  const alongLo = vertical ? box.y : box.x;
  const alongHi = alongLo + (vertical ? box.h : box.w);
  const along = Math.max(1, alongHi - alongLo);
  const mid = (alongLo + alongHi) / 2;

  const changeAt = (t, u) => {
    let best = 0;
    for (let d = -1; d <= 1; d++) {
      const a = vertical ? (u * W + (t + d - 1)) : ((t + d - 1) * W + u);
      const b = vertical ? (u * W + (t + d + 1)) : ((t + d + 1) * W + u);
      const i = a * 4, j = b * 4;
      const dv = Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) +
                 Math.abs(data[i + 2] - data[j + 2]);
      if (dv > best) best = dv;
    }
    return best;
  };

  // the band as a small image: rows along the line, columns across it
  const D = new Float32Array(along * (hi - lo));
  const sample = [];
  for (let t = lo + 1; t < hi - 1; t++) {
    for (let u = alongLo; u < alongHi; u++) {
      const v = changeAt(t, u);
      D[(u - alongLo) * (hi - lo) + (t - lo)] = v;
      if (((u - alongLo) % 3) === 0 && ((t - lo) % 2) === 0) sample.push(v);
    }
  }
  sample.sort((p, q) => p - q);
  const p70 = sample[Math.floor(sample.length * 0.70)] || 20;
  const thr = Math.max(12, Math.min(70, p70 * 1.15));

  const C = new Float32Array(size);
  const S = new Float32Array(size);
  const width = hi - lo;
  const skews = [-0.45, -0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3, 0.45];
  for (let t = Math.max(1, lo + 1); t < Math.min(size - 1, hi); t++) {
    let bestC = 0, bestS = 0;
    for (const sk of skews) {
      let hits = 0, sum = 0;
      for (let u = alongLo; u < alongHi; u++) {
        const shift = sk * (u - mid);
        const pos = Math.round(t + shift) - lo;
        if (pos < 1 || pos >= width - 1) continue;
        // the stroke can be a couple of pixels wide anywhere near here
        let v = 0;
        for (let d = -1; d <= 1; d++) {
          const q = pos + d;
          if (q < 0 || q >= width) continue;
          const val = D[(u - alongLo) * width + q];
          if (val > v) v = val;
        }
        if (v > thr) { hits++; sum += v; }
      }
      const c = hits / along;
      if (c > bestC) { bestC = c; bestS = sum / along; }
    }
    C[t] = bestC;
    S[t] = bestS;
  }
  return { C, S, lo, hi, along, thr, D, width };
}


/* ---------- straightening a slanted grid ---------- */
/* ---------- straighten a slanted grid ----------
   A grid drawn or photographed at an angle has slanted lines, and a slanted line
   smears its own projection. So before anything else the picture is sheared back
   upright: the shear that makes the ruling line up best is the one the grid was
   drawn with. After that every column is vertical and every row horizontal, and
   the rest of the work is straightforward.
   -------------------------------------------------------------------------- */

/** How well do lines line up when the picture is sheared by k? */
function shearScore(data, W, H, k, vertical, stride) {
  // project ink onto the sheared axis; sharp peaks mean straight upright lines
  const bins = new Int32Array(Math.ceil(W + H + 4));
  const off = H / 2;
  let total = 0;
  const st = stride || 1;
  for (let y = 0; y < H; y += st) {
    for (let x = 1; x < W - 1; x += st) {
      const i = (y * W + x) * 4;
      const j = (y * W + x + 1) * 4;
      const dv = Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) +
                 Math.abs(data[i + 2] - data[j + 2]);
      if (dv < 40) continue;
      const sx = vertical ? x + k * (y - off) : x;
      const sy = vertical ? y : y + k * (x - W / 2);
      const t = Math.round(vertical ? sx : sy) + (vertical ? H / 2 : W / 2);
      if (t < 0 || t >= bins.length) continue;
      bins[t]++;
      total++;
    }
  }
  if (!total) return 0;
  // peakiness: the share of the ink that lands in the tallest few bins
  let sum2 = 0, sum = 0, n = 0;
  for (let t = 0; t < bins.length; t++) {
    if (!bins[t]) continue;
    sum += bins[t]; sum2 += bins[t] * bins[t]; n++;
  }
  return n ? (sum2 / n) / (sum / n) : 0;
}

/** The shear the ruling suggests, per axis. */
function estimateShear(data, W, H) {
  // Narrow projection peaks can be missed by a 0.05 scan, especially when
  // cells contain digits. Scan at 0.01 first, then refine around the winner.
  let bx = 0, best = -1;
  for (let j = -50; j <= 50; j++) {
    const k = j * 0.01, score = shearScore(data, W, H, k, true, 2);
    if (score > best) { best = score; bx = k; }
  }
  const centre = bx;
  for (let j = -5; j <= 5; j++) {
    const k = centre + j * 0.002, score = shearScore(data, W, H, k, true, 2);
    if (score > best) { best = score; bx = k; }
  }
  return { kx: bx, ky: 0 };
}

/** Resample with the shear undone. Returns new pixels of the same size. */
function deskewImage(data, W, H, kx, ky) {
  if (Math.abs(kx) < 0.02 && Math.abs(ky) < 0.02) return { data, W, H, kx: 0, ky: 0 };
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // the pixel that was drawn here sits at (x + kx*(y-cy), y + ky*(x-cx))
      const sx = x + kx * (y - H / 2);
      const sy = y + ky * (sx - W / 2);
      const fx = Math.max(0, Math.min(W - 1, sx));
      const fy = Math.max(0, Math.min(H - 1, sy));
      const x0 = fx | 0, y0 = fy | 0;
      const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
      const tx = fx - x0, ty = fy - y0;
      const o = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const p00 = data[(y0 * W + x0) * 4 + c], p10 = data[(y0 * W + x1) * 4 + c];
        const p01 = data[(y1 * W + x0) * 4 + c], p11 = data[(y1 * W + x1) * 4 + c];
        out[o + c] = (p00 * (1 - tx) + p10 * tx) * (1 - ty) + (p01 * (1 - tx) + p11 * tx) * ty;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, W, H, kx, ky };
}

/* ---------- lattice fitting in bands, tolerant of odd cell shapes ---------- */
/* ---------- lattice fitting in bands, with impurity filtering ----------
   Cell boundaries are measured in several bands, so a sheared, tilted or
   photographed grid still gets the right count. A boundary only counts as a
   boundary if it runs across the whole band — a printed number or a pen dot
   does not, and is ignored.
   ---------------------------------------------------------------------- */

/** Strongest edge within reach of t. */
function edgeAt(sig, t, reach, lo, hi) {
  const c = Math.round(t);
  let m = 0;
  for (let d = -reach; d <= reach; d++) {
    const q = c + d;
    if (q < lo || q >= hi) continue;
    const v = sig.E[q] || 0;
    if (v > m) m = v;
  }
  return m;
}

/** Lines that span the band: a ruling line covers most rows, a digit does not. */
function spanningPeaks(sig, cov, lo, hi, edgePeaks) {
  const { peaks } = edgePeaks(sig);
  if (!cov) return peaks;
  const keep = [];
  for (const p of peaks) {
    let c = 0;
    for (let d = -2; d <= 2; d++) c = Math.max(c, cov.C[p + d] || 0);
    if (c >= 0.60) keep.push(p);
  }
  return keep;
}

function latticeScore(sig, n, origin, peaks, lo, hi) {
  const pitch = (hi - lo) / n;
  const tol = Math.max(2.5, pitch * 0.22);      // a stroke is 2-3 px wide
  const reach = Math.max(2, Math.round(tol));
  let on = 0, strength = 0, weakest = 1e9;
  for (let k = 0; k <= n; k++) {
    const e = origin + k * pitch;
    const v = edgeAt(sig, e, reach, lo, hi);
    strength += v;
    if (v < weakest) weakest = v;
    if (peaks.some(p => Math.abs(p - e) <= tol)) on++;
  }
  const precision = on / (n + 1);
  const recall = peaks.length
    ? peaks.filter(p => {
        for (let k = 0; k <= n; k++) if (Math.abs(p - (origin + k * pitch)) <= tol) return true;
        return false;
      }).length / peaks.length
    : 0;
  const f1 = precision + recall > 0 ? 2 * precision * recall / (precision + recall) : 0;

  // the lines of a real ruling are evenly spaced: a lattice that has to stretch
  // one gap to reach a stray stroke is not the grid
  let gapCv = 0;
  const got = [];
  for (let k = 0; k <= n; k++) {
    const want = origin + k * pitch;
    let pick = Math.round(want), val = -1;
    for (let d = -reach; d <= reach; d++) {
      const t = Math.round(want) + d;
      if (t < 1 || t >= sig.E.length - 1) continue;
      const v = Math.max(sig.E[t], Math.max(sig.E[t - 1], sig.E[t + 1]));
      if (v > val) { val = v; pick = t; }
    }
    got.push(pick);
  }
  const gaps = [];
  for (let k = 1; k < got.length; k++) gaps.push(got[k] - got[k - 1]);
  if (gaps.length > 1) {
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) * (b - mean), 0) / gaps.length);
    gapCv = mean > 0 ? sd / mean : 1;
  }
  return { n, origin, pitch, f1, precision, recall, tol, gapCv, edges: got,
           strength: strength / (n + 1), weakest };
}

function bandLattice(sig, peaks, lo, hi, maxN) {
  if (hi - lo < 16 || peaks.length < 3) return null;
  const cands = [];
  const limit = Math.min(maxN || 40, Math.floor((hi - lo) / 6));
  for (let n = 2; n <= limit; n++) {
    const pitch = (hi - lo) / n;
    let best = null;
    for (let origin = lo - pitch * 0.5; origin <= lo + pitch * 0.5; origin += Math.max(0.5, pitch / 40)) {
      const sc = latticeScore(sig, n, origin, peaks, lo, hi);
      if (!best || sc.f1 > best.f1) best = sc;
    }
    if (best && best.f1 >= 0.55) cands.push(best);
  }
  if (!cands.length) return null;
  const topF1 = Math.max(...cands.map(c => c.f1));
  const strong = Math.max(...cands.map(c => c.strength));
  let good = cands.filter(c => c.f1 >= topF1 - 0.07 && c.weakest > strong * 0.25 && c.gapCv < 0.16);
  if (!good.length) good = cands.filter(c => c.f1 >= topF1 - 0.07 && c.gapCv < 0.22);
  if (!good.length) good = cands.filter(c => c.f1 >= topF1 - 0.07);
  good.sort((a, b) => (b.n - a.n) || (b.f1 - a.f1));
  let best = good[0];
  // a boundary with no line behind it is the edge of the paper, not of a cell
  for (let guard = 0; guard < 3 && best.n > 2; guard++) {
    const pitch = best.pitch;
    const tol = Math.max(2.5, pitch * 0.22);
    const first = best.origin, last = best.origin + best.n * pitch;
    const hasFirst = peaks.some(p => Math.abs(p - first) <= tol);
    const hasLast = peaks.some(p => Math.abs(p - last) <= tol);
    if (hasFirst && hasLast) break;
    if (!hasFirst) { best = { ...best, origin: best.origin + pitch, n: best.n - 1 }; }
    else { best = { ...best, n: best.n - 1 }; }
  }
  const reach = Math.max(2, Math.round(best.tol));
  const edges = [];
  for (let k = 0; k <= best.n; k++) {
    const want = best.origin + k * best.pitch;
    let pick = Math.round(want), val = -1;
    for (let d = -reach; d <= reach; d++) {
      const t = Math.round(want) + d;
      if (t < 1 || t >= sig.E.length - 1) continue;
      const v = Math.max(sig.E[t], Math.max(sig.E[t - 1], sig.E[t + 1]));
      if (v > val) { val = v; pick = t; }
    }
    edges.push(pick);
  }
  return { n: best.n, edges, f1: best.f1, strength: best.strength };
}


/**
 * Refit one band to the agreed count, staying close to the lattice the whole
 * picture agrees on. Bands then differ only slightly (that is the drift), so
 * the warp stays smooth and no cell falls between two boundaries.
 */
function bandLatticeNear(sig, peaks, n, refOrigin, refSpan, lo, hi) {
  if (!n || hi - lo < n * 4) return null;
  const pitch = refSpan / n;
  let best = null;
  for (let dScale = -0.10; dScale <= 0.1001; dScale += 0.02) {
    const span = refSpan * (1 + dScale);
    for (let dOff = -pitch * 0.5; dOff <= pitch * 0.5; dOff += Math.max(0.5, pitch / 50)) {
      const origin = refOrigin + dOff;
      const sc = latticeScore(sig, n, origin, peaks, lo, hi);
      // small deviations are what perspective looks like; large ones are noise
      const penalty = Math.abs(dScale) * 0.35 + Math.abs(dOff) / Math.max(1, pitch) * 0.25;
      const score = sc.f1 - penalty;
      if (!best || score > best.score) best = { ...sc, score, span, origin };
    }
  }
  if (!best) return null;
  const edges = [];
  const reach = Math.max(2, Math.round(best.tol));
  for (let k = 0; k <= n; k++) {
    const want = best.origin + k * (best.span / n);
    let pick = Math.round(want), val = -1;
    for (let d = -reach; d <= reach; d++) {
      const t = Math.round(want) + d;
      if (t < 1 || t >= sig.E.length - 1) continue;
      const v = Math.max(sig.E[t], Math.max(sig.E[t - 1], sig.E[t + 1]));
      if (v > val) { val = v; pick = t; }
    }
    edges.push(pick);
  }
  return { n, edges, f1: best.f1, strength: best.strength };
}

function fitBands(data, W, H, box, K, edgeEnergy, edgePeaks, lineCoverage) {
  const colFits = [], rowFits = [];
  for (let k = 0; k < K; k++) {
    const bh = box.h / K;
    const band = { x: box.x, y: Math.round(box.y + k * bh), w: box.w, h: Math.max(16, Math.round(bh)) };
    const sig = edgeEnergy(data, W, H, band, true);
    const cov = lineCoverage(data, W, H, band, true);
    const pk = spanningPeaks(sig, cov, band.x, band.x + band.w, edgePeaks);
    const lat = bandLattice(sig, pk, band.x, band.x + band.w, 40);
    // `at`/`span` locate the band inside the grid: a slanted side is only found
    // by knowing where along the edge each band looked
    colFits.push(lat ? { ...lat, at: band.y + band.h / 2, span: box.h } : null);
  }
  for (let k = 0; k < K; k++) {
    const bw = box.w / K;
    const band = { y: box.y, x: Math.round(box.x + k * bw), h: box.h, w: Math.max(16, Math.round(bw)) };
    const sig = edgeEnergy(data, W, H, band, false);
    const cov = lineCoverage(data, W, H, band, false);
    const pk = spanningPeaks(sig, cov, band.y, band.y + band.h, edgePeaks);
    const lat = bandLattice(sig, pk, band.y, band.y + band.h, 40);
    rowFits.push(lat ? { ...lat, at: band.x + band.w / 2, span: box.w } : null);
  }
  // A band can only ever see fewer cells than exist: part of the grid may be
  // cut off, faded or covered. So take the largest count that a good band
  // supports, not the most common one.
  const vote = fits => {
    const w = new Map();
    for (const f of fits) if (f) w.set(f.n, (w.get(f.n) || 0) + f.f1);
    let best = 0, bestN = 0;
    w.forEach((v, k) => {
      if (k > bestN || (k === bestN && v > best)) { best = v; bestN = k; }
    });
    return bestN;
  };
  const nCols = vote(colFits), nRows = vote(rowFits);

  // the lattice the whole picture agrees on: the middle of what the good
  // bands found, so one odd band cannot drag it
  const reference = (fits, n) => {
    const good = fits.filter(f => f && f.n === n);
    if (!good.length) return null;
    const origins = good.map(f => f.edges[0]).sort((a, b) => a - b);
    const spans = good.map(f => f.edges[f.edges.length - 1] - f.edges[0]).sort((a, b) => a - b);
    return { origin: origins[origins.length >> 1], span: spans[spans.length >> 1] };
  };

  // second pass: refit every band to the agreed count, near that lattice
  const refC = reference(colFits, nCols), refR = reference(rowFits, nRows);
  if (refC) {
    for (let k = 0; k < K; k++) {
      const bh = box.h / K;
      const band = { x: box.x, y: Math.round(box.y + k * bh), w: box.w, h: Math.max(16, Math.round(bh)) };
      const sig = edgeEnergy(data, W, H, band, true);
      const pk = spanningPeaks(sig, lineCoverage(data, W, H, band, true), band.x, band.x + band.w, edgePeaks);
      const lat = bandLatticeNear(sig, pk, nCols, refC.origin, refC.span, band.x, band.x + band.w);
      colFits[k] = lat ? { ...lat, at: band.y + band.h / 2 } : colFits[k];
    }
  }
  if (refR) {
    for (let k = 0; k < K; k++) {
      const bw = box.w / K;
      const band = { y: box.y, x: Math.round(box.x + k * bw), h: box.h, w: Math.max(16, Math.round(bw)) };
      const sig = edgeEnergy(data, W, H, band, false);
      const pk = spanningPeaks(sig, lineCoverage(data, W, H, band, false), band.y, band.y + band.h, edgePeaks);
      const lat = bandLatticeNear(sig, pk, nRows, refR.origin, refR.span, band.y, band.y + band.h);
      rowFits[k] = lat ? { ...lat, at: band.x + band.w / 2 } : rowFits[k];
    }
  }

  const q = fits => {
    const f = fits.filter(x => x && x.n === (fits === colFits ? nCols : nRows));
    return f.length ? f.reduce((a, b) => a + b.f1, 0) / f.length : 0;
  };
  return { nCols, nRows, colFits, rowFits, quality: Math.min(q(colFits), q(rowFits)) };
}

/** Where is grid coordinate (c, r)?  Interpolates between the band fits. */
function warpFrom(colFits, rowFits, nCols, nRows, box) {
  const cx = colFits.filter(Boolean).map(f => ({ at: f.at, a: f.edges[0], b: f.edges[f.edges.length - 1] }));
  const ry = rowFits.filter(Boolean).map(f => ({ at: f.at, a: f.edges[0], b: f.edges[f.edges.length - 1] }));
  const lerp = (arr, v, fa, fb) => {
    if (!arr.length) return { a: fa, b: fb };
    const s = arr.slice().sort((p, q) => p.at - q.at);
    if (v <= s[0].at) return s[0];
    const last = s[s.length - 1];
    if (v >= last.at) return last;
    for (let i = 1; i < s.length; i++) {
      if (v <= s[i].at) {
        const p = s[i - 1], q = s[i];
        const t = (v - p.at) / Math.max(1e-6, q.at - p.at);
        return { a: p.a + (q.a - p.a) * t, b: p.b + (q.b - p.b) * t };
      }
    }
    return last;
  };
  return function point(c, r) {
    const m = lerp(cx, r, box.x, box.x + box.w);
    const v = lerp(ry, c, box.y, box.y + box.h);
    return { x: m.a + (m.b - m.a) * (c / nCols), y: v.a + (v.b - v.a) * (r / nRows) };
  };
}

/** Pure pixel → grid analysis (no DOM), so it can be tested standalone. */
function detectGridFromPixels(data, W, H) {
  /* --- 1. what counts as page background? --- */
  let br = 0, bg = 0, bb = 0, n = 0;
  for (let x = 0; x < W; x += 2) for (const py of [0, H - 1]) {
    const i = (py * W + x) * 4; br += data[i]; bg += data[i + 1]; bb += data[i + 2]; n++;
  }
  for (let y = 0; y < H; y += 2) for (const px of [0, W - 1]) {
    const i = (y * W + px) * 4; br += data[i]; bg += data[i + 1]; bb += data[i + 2]; n++;
  }
  br /= n; bg /= n; bb /= n;

  // How noisy is the border? A clean screenshot is uniform (tolerance ~3), a
  // photo needs more room. Pale cells (e.g. 250 on a 255 page) stay CONTENT.
  let bvar = 0, bn = 0;
  for (let x = 0; x < W; x += 2) for (const py of [0, H - 1]) {
    const i = (py * W + x) * 4;
    bvar += Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb); bn++;
  }
  const noise = bn ? bvar / bn / 3 : 0;
  const tol = Math.max(3, Math.min(45, 3 + noise * 2));

  const pageLike = (br + bg + bb) / 3 > 248;
  const isBg = i => {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (Math.abs(r - br) < tol && Math.abs(g - bg) < tol && Math.abs(b - bb) < tol) return true;
    if (pageLike && Math.min(r, b) >= 253 && (Math.max(r, g, b) - Math.min(r, g, b)) < 3) return true;
    return false;
  };

  /* --- 2. reject flat images --- */
  let variance = 0, count = 0;
  for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) {
    const i = (y * W + x) * 4;
    const dr = data[i] - br, dg = data[i + 1] - bg, db = data[i + 2] - bb;
    variance += dr * dr + dg * dg + db * db; count++;
  }
  if (Math.sqrt(variance / count) < 6) {
    return { ok: false, error: "That image is a single flat colour — there's no grid to read." };
  }

  /* --- 3. box of content, then a tight box that ignores stray specks --- */
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!isBg((y * W + x) * 4)) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0 || maxX - minX < 8 || maxY - minY < 8) {
    return { ok: false, error: "The image looks blank — nothing to read." };
  }

  const rowCnt = new Array(maxY - minY + 1).fill(0);
  const colCnt = new Array(maxX - minX + 1).fill(0);
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    if (!isBg((y * W + x) * 4)) { rowCnt[y - minY]++; colCnt[x - minX]++; }
  }
  const rowMin = Math.max(2, (maxX - minX) * 0.05);
  const colMin = Math.max(2, (maxY - minY) * 0.05);
  let ix0 = maxX, iy0 = maxY, ix1 = minX, iy1 = minY;
  for (let y = 0; y < rowCnt.length; y++) if (rowCnt[y] >= rowMin) { iy0 = Math.min(iy0, y + minY); iy1 = Math.max(iy1, y + minY); }
  for (let x = 0; x < colCnt.length; x++) if (colCnt[x] >= colMin) { ix0 = Math.min(ix0, x + minX); ix1 = Math.max(ix1, x + minX); }
  if (ix1 <= ix0 || iy1 <= iy0) { ix0 = minX; iy0 = minY; ix1 = maxX; iy1 = maxY; }
  const tight = { x: ix0, y: iy0, w: ix1 - ix0 + 1, h: iy1 - iy0 + 1 };

  /* --- 4. fit a lattice to each axis, then refine the area and fit again --- */
  let box = tight;
  let fx = null, fy = null, E_COL = null, E_ROW = null;
  let bestCol = null, bestRow = null, bestBox = tight;

  for (let pass = 0; pass < 3; pass++) {
    E_COL = edgeEnergy(data, W, H, box, true);    // columns → x positions
    E_ROW = edgeEnergy(data, W, H, box, false);   // rows    → y positions
    const ax = fitAxis(E_COL, 12);
    const ay = fitAxis(E_ROW, 12);
    if (!ax || !ay) break;
    if (!fx || (ax.f1 + ay.f1) > (fx.f1 + fy.f1) + 0.01) {
      fx = ax; fy = ay;
      bestCol = E_COL; bestRow = E_ROW; bestBox = box;
    }

    // retighten the working area onto the fitted lattice plus half a cell
    const nx0 = ax.edges[0], nx1 = ax.edges[ax.edges.length - 1];
    const ny0 = ay.edges[0], ny1 = ay.edges[ay.edges.length - 1];
    const halfX = (nx1 - nx0) / ax.n / 2, halfY = (ny1 - ny0) / ay.n / 2;
    const next = {
      x: Math.max(tight.x, Math.round(nx0 - halfX)),
      y: Math.max(tight.y, Math.round(ny0 - halfY)),
    };
    next.w = Math.min(tight.x + tight.w, Math.round(nx1 + halfX)) - next.x;
    next.h = Math.min(tight.y + tight.h, Math.round(ny1 + halfY)) - next.y;
    if (next.w < 12 || next.h < 12) break;
    if (Math.abs(next.x - box.x) < 2 && Math.abs(next.y - box.y) < 2 &&
        Math.abs(next.w - box.w) < 2 && Math.abs(next.h - box.h) < 2) break;
    box = next;
  }

  if (!fx || !fy) {
    return { ok: false, error: "Couldn't find a grid in that image. Crop to just the grid and try again.",
             debug: { tight } };
  }

  E_COL = bestCol; E_ROW = bestRow; box = bestBox;
  let xE = snapEdges(fx.edges, E_COL);
  let yE = snapEdges(fy.edges, E_ROW);

  // Cells are square in practice: if the two axes disagree on the cell size,
  // rebuild the weaker axis from the stronger one's cell size and keep whichever
  // combination scores better.
  const score = (edges, sig) => {
    const n = edges.length - 1;
    const box2 = sig;
    const tol = Math.max(2, (edges[n] - edges[0]) / n * 0.14);
    const { peaks } = edgePeaks(box2);
    let on = 0;
    for (const e of edges) {
      let hit = false;
      const c = Math.round(e);
      for (let d = -2; d <= 2 && !hit; d++) {
        const q = c + d;
        if (q >= box2.lo && q < box2.hi && box2.E[q] > 0) hit = true;
      }
      if (hit) on++;
    }
    const precision = on / edges.length;
    const recall = peaks.length ? peaks.filter(p => edges.some(e => Math.abs(e - p) <= tol)).length / peaks.length : 0;
    return precision + recall > 0 ? 2 * precision * recall / (precision + recall) : 0;
  };
  const rebuild = (span, lo, cell) => {
    const n = Math.max(2, Math.min(40, Math.round(span / cell)));
    const out = [];
    for (let k = 0; k <= n; k++) out.push(lo + k * span / n);
    return out;
  };

  const cellW = (xE[xE.length - 1] - xE[0]) / fx.n;
  const cellH = (yE[yE.length - 1] - yE[0]) / fy.n;
  if (Math.abs(cellW - cellH) / Math.max(cellW, cellH) > 0.12) {
    const cell = Math.max(cellW, cellH);       // prefer the coarser fit
    const baseX = score(xE, E_COL), baseY = score(yE, E_ROW);
    if (cellW < cellH) {
      const candX = snapEdges(rebuild(box.w, box.x, cell), E_COL);
      if (score(candX, E_COL) > baseX - 0.05) xE = candX;
    } else {
      const candY = snapEdges(rebuild(box.h, box.y, cell), E_ROW);
      if (score(candY, E_ROW) > baseY - 0.05) yE = candY;
    }
  }

  // crisp line work, when present, pins the borders exactly
  const lineCols = findGridLines(data, W, tight, true);
  const lineRows = findGridLines(data, W, tight, false);
  if (lineCols && lineCols.length === xE.length) {
    const avg = lineCols.reduce((a, v, i) => a + Math.abs(v - xE[i]), 0) / lineCols.length;
    if (avg < 4) xE = lineCols;
  }
  if (lineRows && lineRows.length === yE.length) {
    const avg = lineRows.reduce((a, v, i) => a + Math.abs(v - yE[i]), 0) / lineRows.length;
    if (avg < 4) yE = lineRows;
  }

  const nCols = xE.length - 1, nRows = yE.length - 1;
  const method = "edges";
  const confidence = Math.min(fx.f1, fy.f1);

  /* --- 5. read every cell: tolerant of specks, numbers and odd cell shapes --- */
  const read = readCells(data, W, H, latticeQuad(xE, yE), nCols, nRows);
  const kinds = read.kinds;
  let startIdx = read.startIdx, goalIdx = read.goalIdx;
  const blocked = kinds.filter(k => k === "wall").length;
  const blueHits = 1, redHits = 1;
  const nColsT = nCols, nRowsT = nRows;

  /* --- 8. missing markers get a sensible default --- */
  let startGuessed = false, goalGuessed = false;
  if (startIdx < 0) {
    startGuessed = true;
    const mid = Math.floor(nRowsT / 2) * nColsT;
    startIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.indexOf("open"));
  }
  if (goalIdx < 0) {
    goalGuessed = true;
    const mid = Math.floor(nRowsT / 2) * nColsT + nColsT - 1;
    goalIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.lastIndexOf("open"));
  }
  if (startIdx === goalIdx) {
    const alt = kinds.findIndex((k, i) => k === "open" && i !== startIdx);
    if (alt >= 0) goalIdx = alt;
  }
  if (startIdx < 0) startIdx = 0;
  if (goalIdx < 0) goalIdx = kinds.length - 1;
  kinds[startIdx] = "start";
  kinds[goalIdx] = "goal";

  return { ok: true, kinds, nCols: nColsT, nRows: nRowsT, startIdx, goalIdx, blocked,
           startGuessed, goalGuessed, blueHits, redHits, confidence,
           method,
           debug: { tight, box, nCols, nRows } };
}


/* ============================================================
   PHOTO PATH — a picture of a sheet of paper on a table.

   Screenshots and clean exports are handled above with exact pixels. A phone
   photo needs more: the paper is rotated, the lighting is uneven, the notes
   are beige, and the tablecloth is as colourful as the markers. So:

   1. Find the sheet: the biggest bright, locally FLAT patch of the picture.
   2. Fit its four corners and rectify it into an upright image.
   3. Divide out the lighting with a coarse "paper brightness" grid.
   4. Read the ruling as sub-pixel dips, fit an evenly spaced lattice to them.
   5. Classify cells by colour, and by brightness relative to the local paper.
   ============================================================ */

function integralImage(data, W, H) {
  const n = (W + 1) * (H + 1);
  const L = new Float64Array(n), L2 = new Float64Array(n), C = new Float64Array(n);
  for (let y = 0; y < H; y++) {
    let rl = 0, rl2 = 0, rc = 0;
    const row = (y + 1) * (W + 1), prev = y * (W + 1);
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      rl += lum; rl2 += lum * lum;
      rc += Math.max(r, g, b) - Math.min(r, g, b);
      L[row + x + 1] = L[prev + x + 1] + rl;
      L2[row + x + 1] = L2[prev + x + 1] + rl2;
      C[row + x + 1] = C[prev + x + 1] + rc;
    }
  }
  return { L, L2, C };
}
function boxSum(arr, W, H, x0, y0, x1, y1) {
  const w = W + 1;
  x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0));
  x1 = Math.min(W, Math.round(x1)); y1 = Math.min(H, Math.round(y1));
  if (x1 <= x0 || y1 <= y0) return 0;
  return arr[y1 * w + x1] - arr[y0 * w + x1] - arr[y1 * w + x0] + arr[y0 * w + x0];
}

/** The sheet of paper: bright, locally flat, and the largest such patch. */

/** The sheet's four corners, from straight-line fits to its edges. */
function paperQuad(paper, W, H) {
  const { mask, x0, y0, x1, y1 } = paper;
  const fitLine = (xs, ys) => {
    const n = xs.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]; }
    const den = n * sxx - sx * sx || 1;
    const m = (n * sxy - sx * sy) / den;
    return { m, c: (sy - m * sx) / n };
  };
  const ry = [], rl = [], rr = [];
  for (let y = y0 + 8; y <= y1 - 8; y++) {
    let a = -1, b = -1;
    for (let x = x0; x <= x1; x++) if (mask[y * W + x]) { a = x; break; }
    for (let x = x1; x >= x0; x--) if (mask[y * W + x]) { b = x; break; }
    if (a < 0 || b < 0 || b - a < (x1 - x0) * 0.3) continue;
    ry.push(y); rl.push(a); rr.push(b);
  }
  const cx = [], ct = [], cb = [];
  for (let x = x0 + 8; x <= x1 - 8; x++) {
    let a = -1, b = -1;
    for (let y = y0; y <= y1; y++) if (mask[y * W + x]) { a = y; break; }
    for (let y = y1; y >= y0; y--) if (mask[y * W + x]) { b = y; break; }
    if (a < 0 || b < 0 || b - a < (y1 - y0) * 0.3) continue;
    cx.push(x); ct.push(a); cb.push(b);
  }
  if (ry.length < 10 || cx.length < 10) return null;

  const l = fitLine(ry, rl), r = fitLine(ry, rr);      // x = m*y + c
  const t = fitLine(cx, ct), b = fitLine(cx, cb);      // y = m*x + c
  const cross = (ex, ey) => {
    const x = (ex.m * ey.c + ex.c) / (1 - ex.m * ey.m);
    return { x, y: ey.m * x + ey.c };
  };
  return { TL: cross(l, t), TR: cross(r, t), BR: cross(r, b), BL: cross(l, b) };
}

/** Resample the sheet's quad into an upright picture. */
function rectifyQuad(data, W, H, quad, RW) {
  const { TL, TR, BR, BL } = quad;
  const wAvg = (Math.hypot(TR.x - TL.x, TR.y - TL.y) + Math.hypot(BR.x - BL.x, BR.y - BL.y)) / 2;
  const hAvg = (Math.hypot(BL.x - TL.x, BL.y - TL.y) + Math.hypot(BR.x - TR.x, BR.y - TR.y)) / 2;
  const RH = Math.max(8, Math.round(RW * hAvg / Math.max(1, wAvg)));
  const out = new Uint8ClampedArray(RW * RH * 4);
  for (let v = 0; v < RH; v++) {
    const fv = (v + 0.5) / RH;
    for (let u = 0; u < RW; u++) {
      const fu = (u + 0.5) / RW;
      const topX = TL.x + (TR.x - TL.x) * fu, topY = TL.y + (TR.y - TL.y) * fu;
      const botX = BL.x + (BR.x - BL.x) * fu, botY = BL.y + (BR.y - BL.y) * fu;
      const sx = topX + (botX - topX) * fv, sy = topY + (botY - topY) * fv;
      const ix = Math.max(0, Math.min(W - 1, sx | 0)), iy = Math.max(0, Math.min(H - 1, sy | 0));
      const si = (iy * W + ix) * 4, di = (v * RW + u) * 4;
      out[di] = data[si]; out[di + 1] = data[si + 1]; out[di + 2] = data[si + 2]; out[di + 3] = 255;
    }
  }
  return { data: out, W: RW, H: RH };
}

/** Coarse "how bright is the paper here" grid, so shading can be divided out. */
function paperLighting(lum, W, H, chroma) {
  const bx = 12, by = Math.max(4, Math.round(12 * H / W));
  const bw = W / bx, bh = H / by;
  const grid = new Float32Array(bx * by).fill(NaN);
  for (let j = 0; j < by; j++) {
    for (let i = 0; i < bx; i++) {
      const vals = [];
      for (let y = Math.floor(j * bh); y < Math.min(H, (j + 1) * bh); y += 2) {
        for (let x = Math.floor(i * bw); x < Math.min(W, (i + 1) * bw); x += 2) {
          const k = y * W + x;
          if (chroma[k] < 30) vals.push(lum[k]);
        }
      }
      if (vals.length < 20) continue;
      vals.sort((a, b) => a - b);
      grid[j * bx + i] = vals[Math.floor(vals.length * 0.85)];
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (let j = 0; j < by; j++) {
      for (let i = 0; i < bx; i++) {
        const k = j * bx + i;
        if (!isNaN(grid[k]) && pass > 0) continue;
        if (!isNaN(grid[k])) continue;
        let s = 0, n = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const jj = j + dj, ii = i + di;
          if (jj < 0 || ii < 0 || jj >= by || ii >= bx) continue;
          const v = grid[jj * bx + ii];
          if (!isNaN(v)) { s += v; n++; }
        }
        if (n) grid[k] = s / n;
      }
    }
  }
  const smooth = new Float32Array(bx * by);
  for (let j = 0; j < by; j++) {
    for (let i = 0; i < bx; i++) {
      let s = 0, n = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const jj = j + dj, ii = i + di;
        if (jj < 0 || ii < 0 || jj >= by || ii >= bx) continue;
        s += isNaN(grid[jj * bx + ii]) ? 0 : grid[jj * bx + ii]; n++;
      }
      smooth[j * bx + i] = s / n || 190;
    }
  }
  return (x, y) => {
    const fx = Math.min(bx - 1.001, Math.max(0, x / bw - 0.5));
    const fy = Math.min(by - 1.001, Math.max(0, y / bh - 0.5));
    const i0 = Math.floor(fx), j0 = Math.floor(fy);
    const tx = fx - i0, ty = fy - j0;
    const i1 = Math.min(bx - 1, i0 + 1), j1 = Math.min(by - 1, j0 + 1);
    const v00 = smooth[j0 * bx + i0], v10 = smooth[j0 * bx + i1];
    const v01 = smooth[j1 * bx + i0], v11 = smooth[j1 * bx + i1];
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  };
}

/** Sub-pixel strength of vertical (columns) and horizontal (rows) ruling. */
function rulingProfiles(rect) {
  const { W, H, data } = rect;
  const lum = new Float32Array(W * H), chroma = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    chroma[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  const sorted = Float32Array.from(lum).sort();
  const paper = sorted[Math.floor(sorted.length * 0.75)];

  const block = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) block[i] = (lum[i] < paper - 28 || chroma[i] > 34) ? 1 : 0;

  const colP = new Float32Array(W), rowP = new Float32Array(H);
  for (let x = 1; x < W - 1; x++) {
    let s = 0, n = 0;
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      if (block[i] || block[i - 1] || block[i + 1]) continue;
      const d = (lum[i - 1] + lum[i + 1]) / 2 - lum[i];
      if (d > 0) { s += d; n++; }
    }
    colP[x] = n ? s / n : 0;
  }
  for (let y = 1; y < H - 1; y++) {
    let s = 0, n = 0;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (block[i] || block[i - W] || block[i + W]) continue;
      const d = (lum[i - W] + lum[i + W]) / 2 - lum[i];
      if (d > 0) { s += d; n++; }
    }
    rowP[y] = n ? s / n : 0;
  }
  return { colP, rowP, paper, lum, chroma };
}

/** Best evenly spaced lattice through the ruling profile. */
function fitRuling(p, span) {
  let max = 0;
  for (let i = 1; i < p.length - 1; i++) if (p[i] > max) max = p[i];
  if (max <= 0) return null;

  const raw = [];
  for (let i = 2; i < p.length - 2; i++) {
    if (p[i] >= p[i - 2] && p[i] >= p[i + 2] && p[i] > max * 0.16) raw.push(i);
  }
  const gap = Math.max(8, span / 40);
  const peaks = [];
  for (const i of raw) {
    if (peaks.length && i - peaks[peaks.length - 1] < gap) {
      if (p[i] > p[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = i;
    } else peaks.push(i);
  }
  if (peaks.length < 3) return null;

  let best = null;
  for (let count = 2; count <= 30; count++) {
    const pitch = span / count;
    if (pitch < 12) break;
    let phase = 0, strength = -1;
    for (let off = 0; off < pitch; off += 0.5) {
      let s = 0;
      for (let k = 0; k <= count; k++) {
        const t = Math.round(off + k * pitch);
        if (t >= 0 && t < p.length) s += p[t];
      }
      if (s > strength) { strength = s; phase = off; }
    }
    let hit = 0;
    for (const pk of peaks) {
      const k = Math.round((pk - phase) / pitch);
      if (Math.abs(pk - (phase + k * pitch)) <= Math.max(2, pitch * 0.1)) hit++;
    }
    const recall = hit / peaks.length;
    const score = recall * recall * (strength / count);
    if (!best || score > best.score) best = { count, pitch, phase, score, recall, strength: strength / count };
  }
  if (!best) return null;
  if (best.recall < 0.55) return null;

  const edges = [];
  for (let k = 0; k <= best.count; k++) edges.push(best.phase + k * best.pitch);
  return { ...best, edges };
}


/** Turn a general-reader result on the rectified page into a photo result. */
function photoFromWarp(straight, rect, how) {
  if (!straight || !straight.ok) return null;
  if (straight.startIdx < 0 || straight.goalIdx < 0) return null;
  // If a rectified page runs into the image edge and independent ruling did not
  // confirm it, its outer row or column may have been clipped by page detection.
  // Reject rather than silently shifting the map by a cell.
  if (!(how && how.ruled) && straight.quad &&
      Object.values(straight.quad).some(p => p.x < 1.5 || p.y < 1.5 || p.x > rect.W - 2.5 || p.y > rect.H - 2.5)) {
    return { ok: false, error: "The grid border could not be read reliably. Retake the photo with the entire grid and a margin visible." };
  }
  const blocked = straight.kinds.filter(k => k === "wall").length;
  return { ok: true, kinds: straight.kinds, nCols: straight.nCols, nRows: straight.nRows,
           startIdx: straight.startIdx, goalIdx: straight.goalIdx, blocked,
           startGuessed: straight.startGuessed, goalGuessed: straight.goalGuessed,
           // a page read carries real uncertainty: leaning on it too hard would hide
           // the "please check the map" warning when the count is only a guess
           confidence: Math.min(0.95, 0.45 + straight.quality * 0.5),
           method: "photo", cellAspect: straight.cellAspect || 1,
           ruled: !!(how && how.ruled), agree: !!(how && how.agree) };
}


/** How strongly does the ruling line up with the axes at this rotation? */
function rotationScore(data, W, H, deg) {
  const th = deg * Math.PI / 180;
  const c = Math.cos(th), sn = Math.sin(th);
  const n = Math.ceil(W + H) + 4;
  const binX = new Float32Array(n), binY = new Float32Array(n);
  const cx = W / 2, cy = H / 2;
  for (let y = 1; y < H - 1; y += 2) {
    for (let x = 1; x < W - 1; x += 2) {
      const i = (y * W + x) * 4, j = (y * W + x + 1) * 4;
      const dv = Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) +
                 Math.abs(data[i + 2] - data[j + 2]);
      if (dv < 40) continue;
      const rx = (x - cx) * c - (y - cy) * sn + cx;
      const ry = (x - cx) * sn + (y - cy) * c + cy;
      const a = Math.round(rx + (H / 2)) | 0, b = Math.round(ry + (W / 2)) | 0;
      if (a >= 0 && a < n) binX[a] += dv;
      if (b >= 0 && b < n) binY[b] += dv;
    }
  }
  const sharp = arr => {
    let s = 0, s2 = 0, k = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (v <= 0) continue;
      s += v; s2 += v * v; k++;
    }
    return k ? (s2 / k) / (s / k) : 0;
  };
  return sharp(binX) + sharp(binY);
}

/** The angle the grid is rotated by, and the picture with it taken out. */
function straighten(data, W, H) {
  let best = { deg: 0, score: rotationScore(data, W, H, 0) };
  const base = best.score;
  for (let d = -18; d <= 18; d += 2) {
    if (d === 0) continue;
    const sc = rotationScore(data, W, H, d);
    if (sc > best.score) best = { deg: d, score: sc };
  }
  for (let d = best.deg - 2; d <= best.deg + 2; d += 0.5) {
    const sc = rotationScore(data, W, H, d);
    if (sc > best.score) best = { deg: d, score: sc };
  }
  // only worth doing when the axes really are off
  if (Math.abs(best.deg) < 1.5 || best.score < base * 1.02) {
    return { data, W, H, deg: 0 };
  }
  const th = -best.deg * Math.PI / 180;
  const c = Math.cos(th), sn = Math.sin(th);
  const out = new Uint8ClampedArray(W * H * 4);
  const cx = W / 2, cy = H / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const rx = (x - cx) * c - (y - cy) * sn + cx;
      const ry = (x - cx) * sn + (y - cy) * c + cy;
      const o = (y * W + x) * 4;
      if (rx < 0 || ry < 0 || rx >= W - 1 || ry >= H - 1) { out[o + 3] = 255; continue; }
      const x0 = rx | 0, y0 = ry | 0, tx = rx - x0, ty = ry - y0;
      for (let ch = 0; ch < 3; ch++) {
        const p00 = data[(y0 * W + x0) * 4 + ch], p10 = data[(y0 * W + x0 + 1) * 4 + ch];
        const p01 = data[((y0 + 1) * W + x0) * 4 + ch], p11 = data[((y0 + 1) * W + x0 + 1) * 4 + ch];
        out[o + ch] = (p00 * (1 - tx) + p10 * tx) * (1 - ty) + (p01 * (1 - tx) + p11 * tx) * ty;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, W, H, deg: best.deg };
}

/** Read a photographed sheet. Returns the same shape as detectGridFromPixels. */
function detectSheetPhoto(data, W, H) {
  const paper = findPaper(data, W, H);
  if (!paper) return { ok: false, error: "no paper" };

  const quad = paperQuad(paper, W, H);
  if (!quad) return { ok: false, error: "no quad" };

  const longSide = Math.max(
    Math.hypot(quad.TR.x - quad.TL.x, quad.TR.y - quad.TL.y),
    Math.hypot(quad.BR.x - quad.BL.x, quad.BR.y - quad.BL.y),
    Math.hypot(quad.BL.x - quad.TL.x, quad.BL.y - quad.TL.y),
    Math.hypot(quad.BR.x - quad.TR.x, quad.BR.y - quad.TR.y)
  );
  const RW = Math.max(320, Math.min(MAX_SIDE, Math.round(longSide)));
  const rect = rectifyQuad(data, W, H, quad, RW);

  const { colP, rowP, paper: paperLum, lum, chroma } = rulingProfiles(rect);
  const light = paperLighting(lum, rect.W, rect.H, chroma);

  const fc = fitRuling(colP, rect.W);
  const fr = fitRuling(rowP, rect.H);
  if (!fc || !fr) return { ok: false, error: "no ruling" };
  if (fc.count < 2 || fr.count < 2) return { ok: false, error: "no ruling" };

  const norm = new Float32Array(rect.W * rect.H);
  for (let y = 0; y < rect.H; y++) {
    for (let x = 0; x < rect.W; x++) {
      const i = y * rect.W + x;
      norm[i] = lum[i] / Math.max(40, light(x, y));
    }
  }

  const median = arr => { const a = Array.from(arr).sort((p, q) => p - q); return a[a.length >> 1]; };
  const cells = [];
  for (let r = 0; r < fr.count; r++) {
    for (let c = 0; c < fc.count; c++) {
      const xa = fc.edges[c], xb = fc.edges[c + 1];
      const ya = fr.edges[r], yb = fr.edges[r + 1];
      const rs = [], gs = [], bs = [], nv = [];
      for (let y = Math.round(ya + (yb - ya) * 0.24); y < yb - (yb - ya) * 0.24; y += 2) {
        for (let x = Math.round(xa + (xb - xa) * 0.24); x < xb - (xb - xa) * 0.24; x += 2) {
          if (x < 0 || y < 0 || x >= rect.W || y >= rect.H) continue;
          const j = y * rect.W + x;
          rs.push(rect.data[j * 4]); gs.push(rect.data[j * 4 + 1]); bs.push(rect.data[j * 4 + 2]);
          nv.push(norm[j]);
        }
      }
      if (!rs.length) { cells.push({ kind: "open" }); continue; }
      const R = median(rs), G = median(gs), B = median(bs), NV = median(nv);
      const blueness = B - Math.max(R, G), redness = R - Math.max(G, B);
      let kind = "open";
      if (blueness > 22 && NV < 0.97) kind = "start";
      else if (redness > 22 && NV < 0.97) kind = "goal";
      else if (NV < 0.88) kind = "wall";
      cells.push({ kind, R, G, B, NV, blueness, redness });
    }
  }

  const kinds = cells.map(c => c.kind);
  const nCols = fc.count, nRows = fr.count;
  let startIdx = kinds.indexOf("start"), goalIdx = kinds.indexOf("goal");
  const blocked = kinds.filter(k => k === "wall").length;

  // the ruling has to have been found for real: paper dominated by "walls" is wrong
  if (blocked > kinds.length * 0.55) return { ok: false, error: "no ruling" };

  let startGuessed = false, goalGuessed = false;
  if (startIdx < 0) {
    startGuessed = true;
    const mid = Math.floor(nRows / 2) * nCols;
    startIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.indexOf("open"));
  }
  if (goalIdx < 0) {
    goalGuessed = true;
    const mid = Math.floor(nRows / 2) * nCols + nCols - 1;
    goalIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.lastIndexOf("open"));
  }
  if (startIdx === goalIdx) {
    const alt = kinds.findIndex((k, i) => k === "open" && i !== startIdx);
    if (alt >= 0) goalIdx = alt;
  }
  kinds[startIdx] = "start";
  kinds[goalIdx] = "goal";

  const confidence = Math.min(1, (fc.recall + fr.recall) / 2) *
                     (0.6 + 0.4 * Math.min(1, (paper.n / (W * H)) * 2.5));

  return { ok: true, kinds, nCols, nRows, startIdx, goalIdx, blocked,
           startGuessed, goalGuessed, confidence, method: "photo" };
}



/** Otsu threshold on a coarse luminance histogram. */
function otsu(vals, n) {
  const hist = new Float64Array(256);
  for (let i = 0; i < n; i++) hist[Math.min(255, Math.max(0, vals[i] | 0))]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

function findPaper(data, W, H) {
  const I = integralImage(data, W, H);
  const sub = [], step = Math.max(1, Math.floor((W * H) / 40000));
  for (let i = 0; i < W * H; i += step) {
    const j = i * 4;
    sub.push(0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]);
  }
  const thr = Math.max(100, Math.min(210, otsu(sub, sub.length)));

  const r = Math.max(5, Math.round(Math.min(W, H) * 0.012));
  const flatCap = (cap) => {
    const mask = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const x0 = x - r, y0 = y - r, x1 = x + r, y1 = y + r;
        const n = Math.max(1, (Math.min(W, x1) - Math.max(0, x0)) * (Math.min(H, y1) - Math.max(0, y0)));
        const mean = boxSum(I.L, W, H, x0, y0, x1, y1) / n;
        if (mean < thr) continue;
        const mean2 = boxSum(I.L2, W, H, x0, y0, x1, y1) / n;
        const sd = Math.sqrt(Math.max(0, mean2 - mean * mean));
        if (sd > cap) continue;
        const chroma = boxSum(I.C, W, H, x0, y0, x1, y1) / n;
        if (chroma < 70) mask[y * W + x] = 1;
      }
    }
    return mask;
  };
  const stack = new Int32Array(W * H);
  const flood = (start, mark, mask) => {
    let sp = 0; stack[sp++] = start; mark[start] = 1;
    let cnt = 0, minX = W, maxX = -1, minY = H, maxY = -1, sumL = 0;
    while (sp) {
      const q = stack[--sp]; cnt++;
      const qx = q % W, qy = (q - qx) / W;
      sumL += 0.299 * data[q * 4] + 0.587 * data[q * 4 + 1] + 0.114 * data[q * 4 + 2];
      if (qx < minX) minX = qx; if (qx > maxX) maxX = qx;
      if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
      if (qx > 0 && mask[q - 1] && !mark[q - 1]) { mark[q - 1] = 1; stack[sp++] = q - 1; }
      if (qx < W - 1 && mask[q + 1] && !mark[q + 1]) { mark[q + 1] = 1; stack[sp++] = q + 1; }
      if (qy > 0 && mask[q - W] && !mark[q - W]) { mark[q - W] = 1; stack[sp++] = q - W; }
      if (qy < H - 1 && mask[q + W] && !mark[q + W]) { mark[q + W] = 1; stack[sp++] = q + W; }
    }
    return { cnt, minX, minY, maxX, maxY, mean: sumL / cnt };
  };
  const search = (mask) => {
    const seen = new Uint8Array(W * H);
    let best = null;
    for (let p = 0; p < W * H; p++) {
      if (!mask[p] || seen[p]) continue;
      const res = flood(p, seen, mask);
      const w = res.maxX - res.minX + 1, h = res.maxY - res.minY + 1;
      if (w < W * 0.2 || h < H * 0.2) continue;
      // the sheet holds most of the brightest pixels, so it is the brightest big patch
      const score = res.cnt * res.mean;
      if (!best || score > best.score) best = { ...res, seed: p, score };
    }
    return best;
  };

  // dense ruling raises the local variance, so relax the flatness cap if needed
  for (const cap of [11, 16, 22, 30, 40]) {
    const mask = flatCap(cap);
    const best = search(mask);
    if (!best) continue;
    const mark = new Uint8Array(W * H);
    flood(best.seed, mark, mask);
    return { mask: mark, x0: best.minX, y0: best.minY, x1: best.maxX, y1: best.maxY, thr, cap };
  }
  return null;
}


function fitRuling(p, span) {
  let max = 0;
  for (let i = 1; i < p.length - 1; i++) if (p[i] > max) max = p[i];
  if (max <= 0) return null;

  const mergeGap = Math.max(5, span / 90);
  const peaks = [], weights = [];
  for (let i = 2; i < p.length - 2; i++) {
    if (!(p[i] >= p[i - 2] && p[i] >= p[i + 2] && p[i] > max * 0.14)) continue;
    const last = peaks.length - 1;
    if (last >= 0 && i - peaks[last] < mergeGap) {
      if (p[i] > p[peaks[last]]) peaks[last] = i;
      weights[last] = Math.max(weights[last], p[i]);
    } else { peaks.push(i); weights.push(p[i]); }
  }
  if (peaks.length < 3) return null;

  const total = weights.reduce((a, b) => a + b, 0);
  const minPitch = 12, maxPitch = span / 1.6;
  const cands = [];

  for (let q = minPitch; q <= maxPitch; q += 0.5) {
    const tol = Math.max(1.5, q * 0.08);
    const nb = Math.ceil(q + 2 * tol) + 2;
    const hist = new Float32Array(nb);
    for (let k = 0; k < peaks.length; k++) {
      const r = peaks[k] % q;
      const a = Math.floor(r - tol), b = Math.ceil(r + tol);
      for (let t = a; t <= b; t++) {
        hist[((t % nb) + nb) % nb] += weights[k] * Math.max(0, 1 - Math.abs(t - r) / tol);
      }
    }
    let phase = 0, top = -1;
    for (let t = 0; t < nb; t++) if (hist[t] > top) { top = hist[t]; phase = t; }

    let explained = 0;
    for (let k = 0; k < peaks.length; k++) {
      const d = Math.abs(((peaks[k] - phase) % q + q) % q);
      if (Math.min(d, q - d) <= tol) explained += weights[k];
    }
    const recall = explained / total;

    // every candidate line should land on a real line, not empty paper
    let onLine = 0, lines = 0, tap = 0;
    for (let x = phase; x < span; x += q) {
      const t = Math.round(x);
      if (t < 0 || t >= p.length) continue;
      lines++; tap += p[t];
      if (p[t] > max * 0.18) onLine++;
    }
    if (lines < 3) continue;
    const precision = onLine / lines;
    if (recall < 0.55 || precision < 0.7) continue;
    cands.push({ pitch: q, phase, recall, precision, tap: tap / lines,
                 score: recall * recall * precision * (tap / lines) });
  }
  if (!cands.length) return null;

  const topScore = Math.max(...cands.map(c => c.score));
  const good = cands.filter(c => c.score >= topScore * 0.55);
  // a finer lattice that explains every line is the real cell size
  good.sort((a, b) => (a.pitch - b.pitch) || (b.score - a.score));
  const best = good[0];

  let q = best.pitch, phase = best.phase;
  for (let pass = 0; pass < 2; pass++) {
    let bp = phase, bv = -1;
    for (let off = -1.5; off <= 1.5; off += 0.1) {
      let s = 0;
      for (let x = phase + off; x < span; x += q) { const t = Math.round(x); if (t >= 0 && t < p.length) s += p[t]; }
      if (s > bv) { bv = s; bp = phase + off; }
    }
    phase = bp;
    let bq = q, bs = -1;
    for (let d = -1; d <= 1; d += 0.05) {
      const qq = q + d;
      if (qq < minPitch) continue;
      let s = 0;
      for (let x = phase; x < span; x += qq) { const t = Math.round(x); if (t >= 0 && t < p.length) s += p[t]; }
      if (s > bs) { bs = s; bq = qq; }
    }
    q = bq;
  }
  while (phase >= q) phase -= q;
  while (phase < -0.001) phase += q;

  const edges = [];
  for (let x = phase - q; x >= -q * 0.45; x -= q) edges.unshift(x);
  for (let x = phase; x <= span + q * 0.45; x += q) edges.push(x);
  if (edges.length < 4) return null;
  return { count: edges.length - 1, pitch: q, phase: edges[0], edges,
           recall: best.recall, precision: best.precision, score: best.score };
}


function sheetCells(rect, fc, fr, light) {
  const W = rect.W, H = rect.H;
  const w2 = W >> 1, h2 = H >> 1;
  const lum = new Float32Array(w2 * h2), ch = new Float32Array(w2 * h2);
  const mask = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const j = ((y * 2) * W + x * 2) * 4;
      const r = rect.data[j], g = rect.data[j + 1], b = rect.data[j + 2];
      const i = y * w2 + x;
      lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      ch[i] = Math.max(r, g, b) - Math.min(r, g, b);
      const rel = lum[i] / Math.max(40, light(x * 2, y * 2));
      mask[i] = (rel < 0.90 || ch[i] > 36) ? 1 : 0;
    }
  }
  const cellW = fc.pitch / 2, cellH = fr.pitch / 2;
  const cellArea = cellW * cellH;
  const minArea = Math.max(40, cellArea * 0.18);
  const seen = new Uint8Array(w2 * h2);
  const blobs = [];
  for (let p0 = 0; p0 < w2 * h2; p0++) {
    if (!mask[p0] || seen[p0]) continue;
    const st = [p0]; seen[p0] = 1;
    let n = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
    while (st.length) {
      const p = st.pop(); n++;
      const x = p % w2, y = (p - x) / w2;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; st.push(p - 1); }
      if (x < w2 - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; st.push(p + 1); }
      if (y > 0 && mask[p - w2] && !seen[p - w2]) { seen[p - w2] = 1; st.push(p - w2); }
      if (y < h2 - 1 && mask[p + w2] && !seen[p + w2]) { seen[p + w2] = 1; st.push(p + w2); }
    }
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    if (n < minArea) continue;
    if (bw < cellW * 0.4 || bh < cellH * 0.4) continue;   // a line, not a note
    if (Math.max(bw, bh) > Math.max(fc.pitch, fr.pitch) * 2.6 * 0.5 * 2) continue;
    blobs.push({ n, minX, minY, maxX, maxY, seed: p0 });
  }

  const kinds = new Array(fc.count * fr.count).fill("open");
  const colours = new Array(fc.count * fr.count).fill(null);
  const score = new Float32Array(fc.count * fr.count);

  for (const bl of blobs) {
    const x0 = bl.minX * 2, x1 = (bl.maxX + 1) * 2, y0 = bl.minY * 2, y1 = (bl.maxY + 1) * 2;
    const cells = [];
    for (let r = 0; r < fr.count; r++) {
      const cy = fr.edges[r] + fr.pitch / 2;
      if (cy < y0 || cy > y1) continue;
      for (let c = 0; c < fc.count; c++) {
        const cx = fc.edges[c] + fc.pitch / 2;
        if (cx < x0 || cx > x1) continue;
        cells.push(r * fc.count + c);
      }
    }
    if (!cells.length) continue;
    // colour of the blob's core: the middle third of its box
    const rs = [], gs = [], bs = [], rel = [];
    const mx = (x1 - x0) * 0.28, my = (y1 - y0) * 0.28;
    for (let y = Math.round(y0 + my); y < y1 - my; y += 3) {
      for (let x = Math.round(x0 + mx); x < x1 - mx; x += 3) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const j = (y * W + x) * 4;
        rs.push(rect.data[j]); gs.push(rect.data[j + 1]); bs.push(rect.data[j + 2]);
        rel.push((0.299 * rect.data[j] + 0.587 * rect.data[j + 1] + 0.114 * rect.data[j + 2]) / Math.max(40, light(x, y)));
      }
    }
    if (!rs.length) continue;
    const med = a => { const s = Array.from(a).sort((p, q) => p - q); return s[s.length >> 1]; };
    const R = med(rs), G = med(gs), B = med(bs), REL = med(rel);
    const blueness = B - Math.max(R, G), redness = R - Math.max(G, B);
    let kind = "wall";
    if (blueness > 22 && REL < 0.97) kind = "start";
    else if (redness > 22 && REL < 0.97) kind = "goal";
    const per = bl.n / cells.length;
    for (const idx of cells) {
      const sc = Math.min(per, cellArea * 2);
      if (sc > score[idx] + 1e-6) {
        score[idx] = sc; kinds[idx] = kind; colours[idx] = { R, G, B, blueness, redness, rel: REL };
      }
    }
  }
  return { kinds, colours, blobs: blobs.length };
}

function fitRuling(p, span) {
  let max = 0;
  for (let i = 1; i < p.length - 1; i++) if (p[i] > max) max = p[i];
  if (max <= 0) return null;

  // candidate ruling positions: local maxima, merged when they are not a cell apart
  const mergeGap = Math.max(5, span / 90);
  const peaks = [], weights = [];
  for (let i = 2; i < p.length - 2; i++) {
    if (!(p[i] >= p[i - 2] && p[i] >= p[i + 2] && p[i] > max * 0.14)) continue;
    const last = peaks.length - 1;
    if (last >= 0 && i - peaks[last] < mergeGap) {
      if (p[i] > p[peaks[last]]) peaks[last] = i;
      weights[last] = Math.max(weights[last], p[i]);
    } else { peaks.push(i); weights.push(p[i]); }
  }
  if (peaks.length < 3) return null;
  const total = weights.reduce((a, b) => a + b, 0);

  const evaluate = (q, phase) => {
    const tol = Math.max(1.6, q * 0.07);
    let matched = 0;
    const used = new Uint8Array(peaks.length);
    for (let k = 0; k < peaks.length; k++) {
      const d = Math.abs(((peaks[k] - phase) % q + q) % q);
      if (Math.min(d, q - d) <= tol) { matched += weights[k]; used[k] = 1; }
    }
    let lines = 0, onLine = 0, sumAt = 0;
    for (let x = phase - q; x < span + q; x += q) {
      const t = Math.round(x);
      if (t < 1 || t >= p.length - 1) continue;
      lines++;
      const v = Math.max(p[t], Math.max(p[t - 1], p[t + 1]));
      sumAt += v;
      if (v > max * 0.16) onLine++;
    }
    if (lines < 4) return null;
    return { q, phase, tol, recall: matched / total, precision: onLine / lines, mean: sumAt / lines };
  };

  const seenKey = new Set();
  const cands = [];
  const push = (q, phase) => {
    const key = Math.round(q * 2) + ':' + Math.round(((phase % q) + q) % q * 2);
    if (seenKey.has(key)) return;
    seenKey.add(key);
    const e = evaluate(q, phase);
    if (!e) return;
    if (e.recall < 0.62 || e.precision < 0.62) return;
    e.score = e.recall * e.recall * e.precision * e.mean;
    cands.push(e);
  };

  const minPitch = 12, maxPitch = span / 1.6;
  for (let i = 0; i < peaks.length; i++) {
    for (let j = i + 1; j < peaks.length; j++) {
      const d = peaks[j] - peaks[i];
      for (let k = 1; k <= 4; k++) {
        const q = d / k;
        if (q < minPitch) break;
        if (q > maxPitch) continue;
        const tol = Math.max(1.6, q * 0.07);
        for (let off = -tol; off <= tol + 1e-9; off += Math.max(0.5, tol / 4)) {
          push(q, peaks[i] + off);
        }
      }
    }
  }
  if (!cands.length) return null;

  const top = Math.max(...cands.map(c => c.score));
  const good = cands.filter(c => c.score >= top * 0.9);
  good.sort((a, b) => (a.q - b.q) || (b.score - a.score));
  const best = good[0];

  let q = best.q, phase = best.phase;
  for (let pass = 0; pass < 3; pass++) {
    let bp = phase, bv = -1;
    for (let off = -2; off <= 2; off += 0.1) {
      let s = 0;
      for (let x = phase + off; x < span + q; x += q) {
        const t = Math.round(x);
        if (t >= 1 && t < p.length - 1) s += Math.max(p[t], Math.max(p[t - 1], p[t + 1]));
      }
      if (s > bv) { bv = s; bp = phase + off; }
    }
    phase = bp;
    let bq = q, bs = -1;
    for (let d = -1.2; d <= 1.2; d += 0.05) {
      const qq = q + d;
      if (qq < minPitch) continue;
      let s = 0;
      for (let x = phase; x < span + qq; x += qq) {
        const t = Math.round(x);
        if (t >= 1 && t < p.length - 1) s += Math.max(p[t], Math.max(p[t - 1], p[t + 1]));
      }
      if (s > bs) { bs = s; bq = qq; }
    }
    q = bq;
  }
  phase = ((phase % q) + q) % q;

  const edges = [];
  for (let x = phase - q; x >= -q * 0.45; x -= q) edges.unshift(x);
  for (let x = phase; x <= span + q * 0.45; x += q) edges.push(x);
  if (edges.length < 4) return null;
  return { count: edges.length - 1, pitch: q, phase: edges[0], edges,
           recall: best.recall, precision: best.precision, score: best.score };
}

function sheetCells(rect, fc, fr, light) {
  const W = rect.W, H = rect.H;
  const w2 = W >> 1, h2 = H >> 1;
  const lum = new Float32Array(w2 * h2), ch = new Float32Array(w2 * h2);
  const mask = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const j = ((y * 2) * W + x * 2) * 4;
      const r = rect.data[j], g = rect.data[j + 1], b = rect.data[j + 2];
      const i = y * w2 + x;
      lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      ch[i] = Math.max(r, g, b) - Math.min(r, g, b);
      const rel = lum[i] / Math.max(40, light(x * 2, y * 2));
      mask[i] = (rel < 0.90 || ch[i] > 36) ? 1 : 0;
    }
  }
  // the ruling itself is darker than the paper, and it runs from note to note:
  // cut it out so each note stays a blob of its own
  const cutX = Math.max(1, Math.round(Math.max(1.5, fc.pitch * 0.07) / 2));
  const cutY = Math.max(1, Math.round(Math.max(1.5, fr.pitch * 0.07) / 2));
  for (const e of fc.edges) {
    const c = Math.round(e / 2);
    for (let x = c - cutX; x <= c + cutX; x++) {
      if (x < 0 || x >= w2) continue;
      for (let y = 0; y < h2; y++) mask[y * w2 + x] = 0;
    }
  }
  for (const e of fr.edges) {
    const c = Math.round(e / 2);
    for (let y = c - cutY; y <= c + cutY; y++) {
      if (y < 0 || y >= h2) continue;
      for (let x = 0; x < w2; x++) mask[y * w2 + x] = 0;
    }
  }

  const cellW = fc.pitch / 2, cellH = fr.pitch / 2;
  const cellArea = cellW * cellH;
  const minArea = Math.max(40, cellArea * 0.18);
  const seen = new Uint8Array(w2 * h2);
  const blobs = [];
  for (let p0 = 0; p0 < w2 * h2; p0++) {
    if (!mask[p0] || seen[p0]) continue;
    const st = [p0]; seen[p0] = 1;
    let n = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
    while (st.length) {
      const p = st.pop(); n++;
      const x = p % w2, y = (p - x) / w2;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; st.push(p - 1); }
      if (x < w2 - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; st.push(p + 1); }
      if (y > 0 && mask[p - w2] && !seen[p - w2]) { seen[p - w2] = 1; st.push(p - w2); }
      if (y < h2 - 1 && mask[p + w2] && !seen[p + w2]) { seen[p + w2] = 1; st.push(p + w2); }
    }
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    if (n < minArea) continue;
    if (bw < cellW * 0.5 || bh < cellH * 0.5) continue;         // a line, not a note
    if (bw > cellW * 2.7 || bh > cellH * 2.7) continue;          // a shadow, not a note
    if (minX < 2 || minY < 2 || maxX > w2 - 3 || maxY > h2 - 3) continue;
    blobs.push({ n, minX, minY, maxX, maxY, seed: p0 });
  }

  const kinds = new Array(fc.count * fr.count).fill("open");
  const colours = new Array(fc.count * fr.count).fill(null);
  const score = new Float32Array(fc.count * fr.count);

  for (const bl of blobs) {
    const x0 = bl.minX * 2, x1 = (bl.maxX + 1) * 2, y0 = bl.minY * 2, y1 = (bl.maxY + 1) * 2;
    const cells = [];
    for (let r = 0; r < fr.count; r++) {
      const cy = fr.edges[r] + fr.pitch / 2;
      if (cy < y0 || cy > y1) continue;
      for (let c = 0; c < fc.count; c++) {
        const cx = fc.edges[c] + fc.pitch / 2;
        if (cx < x0 || cx > x1) continue;
        cells.push(r * fc.count + c);
      }
    }
    if (!cells.length) continue;
    // colour of the blob's core: the middle third of its box
    const rs = [], gs = [], bs = [], rel = [];
    const mx = (x1 - x0) * 0.28, my = (y1 - y0) * 0.28;
    for (let y = Math.round(y0 + my); y < y1 - my; y += 3) {
      for (let x = Math.round(x0 + mx); x < x1 - mx; x += 3) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const j = (y * W + x) * 4;
        rs.push(rect.data[j]); gs.push(rect.data[j + 1]); bs.push(rect.data[j + 2]);
        rel.push((0.299 * rect.data[j] + 0.587 * rect.data[j + 1] + 0.114 * rect.data[j + 2]) / Math.max(40, light(x, y)));
      }
    }
    if (!rs.length) continue;
    const med = a => { const s = Array.from(a).sort((p, q) => p - q); return s[s.length >> 1]; };
    const R = med(rs), G = med(gs), B = med(bs), REL = med(rel);
    const blueness = B - Math.max(R, G), redness = R - Math.max(G, B);
    let kind = "wall";
    if (blueness > 22 && REL < 0.97) kind = "start";
    else if (redness > 22 && REL < 0.97) kind = "goal";
    const per = bl.n / cells.length;
    for (const idx of cells) {
      const sc = Math.min(per, cellArea * 2);
      if (sc > score[idx] + 1e-6) {
        score[idx] = sc; kinds[idx] = kind; colours[idx] = { R, G, B, blueness, redness, rel: REL };
      }
    }
  }
  return { kinds, colours, blobs: blobs.length };
}

/** Read a photographed sheet. Returns the same shape as detectGridFromPixels. */
function detectSheetPhoto(data, W, H) {
  const paper = findPaper(data, W, H);
  if (!paper) return { ok: false, error: "Couldn't find a sheet of paper in that photo." };

  const quad = paperQuad(paper, W, H);
  if (!quad) return { ok: false, error: "Couldn't find the sheet's corners." };

  const longSide = Math.round(Math.max(
    Math.hypot(quad.TR.x - quad.TL.x, quad.TR.y - quad.TL.y),
    Math.hypot(quad.BR.x - quad.BL.x, quad.BR.y - quad.BL.y)));
  const RW = Math.min(MAX_SIDE, Math.max(400, longSide));
  const rect = rectifyQuad(data, W, H, quad, RW);

  const prof = rulingProfiles(rect);
  const light = paperLighting(prof.lum, rect.W, rect.H, prof.chroma);
  // the rectified page is a clean, upright picture now: let the general reader
  // have a go at it first
  const straight = tryReader(() => detectWarped(rect.data, rect.W, rect.H,
                                                { x: 0, y: 0, w: rect.W, h: rect.H }));

  const fc = fitRuling(prof.colP, rect.W);
  const fr = fitRuling(prof.rowP, rect.H);

  // When the page's ruling is readable it settles the cell count: that is the
  // most reliable evidence on a photographed sheet. Otherwise the general
  // reader decides, and if that is not sure either, this was not a grid.
  const rulingOk = fc && fr && fc.recall >= 0.68 && fr.recall >= 0.68;
  if (!rulingOk) {
    if (straight && straight.ok && straight.quality >= 0.45) {
      const res = photoFromWarp(straight, rect, null);
      if (res) return res;
    }
    return { ok: false, error: "That page doesn't have a grid on it." };
  }
  // the ruling's count wins; the general reader classifies when it agrees
  if (straight && straight.ok && straight.nCols === fc.count && straight.nRows === fr.count) {
    const res = photoFromWarp(straight, rect, { ruled: true, agree: true });
    if (res) return res;
  }

  // the blob map, mapped onto the ruling the page actually has
  const { kinds, blobs } = sheetCells(rect, fc, fr, light);

  const nCols = fc.count, nRows = fr.count;
  if (nCols < 3 || nRows < 3) return { ok: false, error: "Couldn't find enough grid lines." };

  // a real sheet is ruled with roughly square cells, and the lattice has to sit
  // on lines that are actually there: otherwise the fit latched onto noise
  const stretch = fr.pitch / fc.pitch;
  if (stretch < 0.45 || stretch > 2.2) return { ok: false, error: "Couldn't read the grid's spacing." };
  if (fc.recall < 0.72 || fr.recall < 0.72) return { ok: false, error: "The grid lines are too faint to read." };

  let startIdx = kinds.indexOf("start"), goalIdx = kinds.indexOf("goal");
  const blocked = kinds.filter(k => k === "wall").length;
  if (blocked > kinds.length * 0.6) return { ok: false, error: "That doesn't look like a grid." };

  let startGuessed = false, goalGuessed = false;
  if (startIdx < 0) {
    startGuessed = true;
    const mid = Math.floor(nRows / 2) * nCols;
    startIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.indexOf("open"));
  }
  if (goalIdx < 0) {
    goalGuessed = true;
    const mid = (nRows - 1) * nCols + nCols - 1;
    goalIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.lastIndexOf("open"));
  }
  if (startIdx === goalIdx) {
    const alt = kinds.findIndex((k, i) => k === "open" && i !== startIdx);
    if (alt >= 0) goalIdx = alt;
  }
  kinds[startIdx] = "start";
  kinds[goalIdx] = "goal";

  const confidence = Math.min(1, (fc.recall + fr.recall) / 2) *
                     (blobs >= 2 ? 0.92 : 0.8) * 0.95;
  return { ok: true, kinds, nCols, nRows, startIdx, goalIdx, blocked,
           startGuessed, goalGuessed, confidence, method: "photo", blobs,
           ruled: true, agree: false, cellAspect: fr.pitch / fc.pitch };
}


/**
 * General reader: works out the content box, fits the ruling in bands, reads
 * the cells through that warp. This is the one that copes with numbers, dots,
 * rectangles, parallelograms and camera tilts.
 */

function detectWarped(data, W, H, givenBox) {
  // A grid drawn or photographed at an angle has slanted lines, and a slanted
  // line smears its own projection. Shear the picture back upright first; then
  // every column is vertical and every row horizontal.
  const plain = detectWarpedStraight(data, W, H, givenBox);
  if (plain && plain.ok && plain.quality >= 0.9) return plain;

  // a grid photographed at an angle is rotated as well as sheared
  const turned = straighten(data, W, H);
  if (turned.deg !== 0) {
    const up = detectWarpedStraight(turned.data, W, H, givenBox);
    if (up && up.ok && (!plain || !plain.ok || up.quality > plain.quality + 0.02)) return up;
  }

  // only straighten when the ruling really is slanted, and only keep the
  // straightened version when it reads better
  const lean = estimateShear(data, W, H);
  if (Math.abs(lean.kx) > 0.10) {
    const straight = deskewImage(data, W, H, -lean.kx, 0);
    const skewed = detectWarpedStraight(straight.data, W, H, givenBox);
    if (skewed && skewed.ok && (!plain || !plain.ok || skewed.quality > plain.quality + 0.02)) {
      // The result's corners must be checked in the original photograph, not
      // the deskewed canvas: a border lost outside the photo cannot be inferred.
      if (skewed.quad) {
        const originalQuad = {};
        for (const [name, p] of Object.entries(skewed.quad)) {
          originalQuad[name] = {x: p.x - lean.kx * (p.y - H / 2), y: p.y};
        }
        skewed.quad = originalQuad;
      }
      return skewed;
    }
  }
  return plain;
}

function detectWarpedStraight(data, W, H, givenBox) {
  /* --- content box: the grid, ignoring the margin around it --- */
  let box = givenBox;
  if (!box) {
  let br = 0, bg = 0, bb = 0, n = 0;
  for (let x = 0; x < W; x += 2) for (const py of [0, H - 1]) {
    const i = (py * W + x) * 4; br += data[i]; bg += data[i + 1]; bb += data[i + 2]; n++;
  }
  for (let y = 0; y < H; y += 2) for (const px of [0, W - 1]) {
    const i = (y * W + px) * 4; br += data[i]; bg += data[i + 1]; bb += data[i + 2]; n++;
  }
  br /= n; bg /= n; bb /= n;
  let tol = 0;
  for (let x = 0; x < W; x += 3) for (const py of [0, H - 1]) {
    const i = (py * W + x) * 4;
    tol += Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb);
  }
  tol = Math.max(10, Math.min(38, tol / (2 * Math.ceil(W / 3)) / 3 * 2.5 + 10));

  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (Math.abs(data[i] - br) < tol && Math.abs(data[i + 1] - bg) < tol &&
          Math.abs(data[i + 2] - bb) < tol) continue;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0 || maxX - minX < 24 || maxY - minY < 24) {
    return { ok: false, error: "The image looks blank — nothing to read." };
  }
  box = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  /* --- fit the ruling, then read the cells through that warp --- */
  const K = 6;
  const fit = fitBands(data, W, H, box, K, edgeEnergy, edgePeaks, lineCoverage);

  if (!fit.nCols || !fit.nRows) {
    return { ok: false, error: "Couldn't find a grid in that image. Crop to just the grid and try again." };
  }
  // The outermost bands give the grid's four corners: the top band measured the
  // columns across the top edge, the bottom band across the bottom edge, and the
  // side bands the rows on each side. A straight-line warp through those four
  // corners is stable, and perspective inside is mild.
  const cb = fit.colFits.filter(Boolean), rb = fit.rowFits.filter(Boolean);
  if (!cb.length || !rb.length) {
    return { ok: false, error: "Couldn't find a grid in that image. Crop to just the grid and try again." };
  }

  /* --- where the four sides of the grid run ---
     Each side is a straight line. Perpendicular bands only see it where they
     cross it, and a slanted side wanders between bands, which is how a band fit
     ends up one cell short. So the sides are found as lines through the stops
     the bands agree on: horizontal sides from the column bands' outer stops,
     vertical sides from the row bands'. That also keeps a sheared grid square
     with itself. */
  const q = [0.03, 0.27, 0.5, 0.73, 0.97];
  const stopsAt = (edges, v) => {
    if (!edges) return null;
    const t = v * (edges.length - 1);
    const i = Math.max(0, Math.min(edges.length - 2, Math.floor(t)));
    const f = t - i;
    return edges[i] * (1 - f) + edges[i + 1] * f;
  };
  const lineThrough = (xs, ys) => {
    let mx = 0, my = 0;
    for (let i = 0; i < xs.length; i++) { mx += xs[i]; my += ys[i]; }
    mx /= xs.length; my /= ys.length;
    let num = 0, den = 0;
    for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) * (xs[i] - mx); }
    const m = Math.abs(den) < 1e-6 ? 0 : num / den;
    return { m, b: my - m * mx };
  };
  // A column band crosses the grid from left to right, so its first edge lies on
  // the left side and its last on the right; a row band gives the top and bottom.
  const topPts = [], botPts = [], leftPts = [], rightPts = [];
  cb.forEach((f, k) => {
    if (!f || !f.edges) return;
    const at = f.at !== undefined ? f.at : (k + 0.5) * box.h / K;
    leftPts.push([f.edges[0], at]);
    rightPts.push([f.edges[f.n], at]);
  });
  rb.forEach((f, k) => {
    if (!f || !f.edges) return;
    const at = f.at !== undefined ? f.at : (k + 0.5) * box.w / K;
    topPts.push([at, f.edges[0]]);
    botPts.push([at, f.edges[f.n]]);
  });
  if (topPts.length < 2 || botPts.length < 2 || leftPts.length < 2 || rightPts.length < 2) {
    return { ok: false, error: "Couldn't find enough grid lines." };
  }
  // y as a straight line in x for the horizontal sides, x as a straight line in y
  // for the vertical ones
  const hor = pts => lineThrough(pts.map(p => p[0]), pts.map(p => p[1]));
  const ver = pts => lineThrough(pts.map(p => p[1]), pts.map(p => p[0]));
  let ht = hor(topPts), hb = hor(botPts), vl = ver(leftPts), vr = ver(rightPts);

  /* The band stops only say roughly where each side runs, and a side that is
     slightly slanted wanders out from under its own bands. So each side is then
     traced along its whole length: at every step the darkest pixel within a few
     of the predicted line wins, and a line is fitted through those hits. The
     outer border is the darkest line in the picture, so this locks onto it even
     when it is slanted. */
  const lumAt = (x, y) => {
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= W || yi >= H) return 255;
    const i = (yi * W + xi) * 4;
    return (data[i] + data[i + 1] + data[i + 2]) / 3;
  };
  const median = arr => {
    if (!arr.length) return 0;
    const a2 = arr.slice().sort((x, y) => x - y);
    return a2[a2.length >> 1];
  };
  const fitLine = pts => {
    // least squares with the worst few points dropped, twice
    let keep = pts.slice();
    let line = lineThrough(keep.map(p => p[0]), keep.map(p => p[1]));
    for (let pass = 0; pass < 2 && keep.length > 5; pass++) {
      const res = keep.map(p => Math.abs(p[0] * line.m + line.b - p[1]));
      const lim = Math.max(1.5, median(res) * 2.5);
      const next = keep.filter((p, i) => res[i] <= lim);
      if (next.length < 5) break;
      keep = next;
      line = lineThrough(keep.map(p => p[0]), keep.map(p => p[1]));
    }
    return line;
  };
  const traceSide = (line, vertical, span, origin) => {
    const win = Math.max(4, Math.min(span * 0.05, 14));
    const hits = [];
    for (let k = 1; k <= 40; k++) {
      const t = origin + (k / 41) * span;
      const c = line.m * t + line.b;
      let bestT = c, bestV = 1e9;
      for (let d = -win; d <= win; d++) {
        // average a short run so a single speck of dirt cannot claim the line
        let v = 0;
        for (let e = -1; e <= 1; e++) v += vertical ? lumAt(c + d, t + e * 2) : lumAt(t + e * 2, c + d);
        // Stay close to the band-estimated border: a filled black cell is
        // darker than a ruling but is not itself a grid boundary.
        v += Math.abs(d) * 45;
        if (v < bestV) { bestV = v; bestT = c + d; }
      }
      hits.push([t, bestT]);
    }
    return fitLine(hits);
  };
  {
    const wz = box.h, hz = box.w;
    for (let pass = 0; pass < 2; pass++) {
      vl = traceSide(vl, true, wz, box.y);
      vr = traceSide(vr, true, wz, box.y);
      ht = traceSide(ht, false, hz, box.x);
      hb = traceSide(hb, false, hz, box.x);
    }
  }
  const cross = (hLine, vLine) => {
    // y = hLine.m x + hLine.b  and  x = vLine.m y + vLine.b
    const den = 1 - hLine.m * vLine.m;
    if (Math.abs(den) < 1e-6) return null;
    const y = (hLine.m * vLine.b + hLine.b) / den;
    return { x: vLine.m * y + vLine.b, y };
  };
  const TL = cross(ht, vl), TR = cross(ht, vr), BR = cross(hb, vr), BL = cross(hb, vl);
  if (!TL || !TR || !BR || !BL) {
    return { ok: false, error: "Couldn't find a grid in that image. Crop to just the grid and try again." };
  }
  let nC = fit.nCols, nR = fit.nRows;
  let quad = { TL, TR, BR, BL };
  // A photographed page edge can masquerade as a final divider. Detect the
  // distinctive case where the top band's last interval is far narrower than
  // the regular ruling while the bottom band finishes at a regular interval.
  // Follow the actual outer ruling in each band, not the nearby paper edge.
  const topBand = cb.slice().sort((a,b) => a.at-b.at)[0];
  const bottomBand = cb.slice().sort((a,b) => a.at-b.at).at(-1);
  const midGap = edges => {
    const gaps=[]; for(let i=1;i<edges.length;i++) gaps.push(edges[i]-edges[i-1]);
    gaps.sort((a,b)=>a-b); return gaps[gaps.length >> 1];
  };
  if (!givenBox && nC >= 4 && topBand && bottomBand &&
      topBand.n === nC && bottomBand.n === nC && bottomBand.at - topBand.at > H * 0.35) {
    const te=topBand.edges, be=bottomBand.edges, tg=midGap(te), bg=midGap(be);
    const topLast=te[nC]-te[nC-1], bottomLast=be[nC]-be[nC-1];
    const topBody=te[nC-1]-te[0], bottomBody=be[nC]-be[0];
    if (tg > 6 && bg > 6 && topLast > 3 && topLast < tg * 0.72 &&
        bottomLast > bg * 0.75 && bottomLast < bg * 1.25 &&
        Math.abs(topBody / (nC-1) - tg) < tg * 0.18 &&
        Math.abs(bottomBody / (nC-1) - bg) < bg * 0.18) {
      const xAt = (x0,x1,y) => x0 + (x1-x0) * (y-topBand.at) / (bottomBand.at-topBand.at);
      quad = {
        TL:{x:xAt(te[0],be[0],TL.y),y:TL.y},
        TR:{x:xAt(te[nC-1],be[nC],TR.y),y:TR.y},
        BR:{x:xAt(te[nC-1],be[nC],BR.y),y:BR.y},
        BL:{x:xAt(te[0],be[0],BL.y),y:BL.y}
      };
      nC--;
    }
  }
  if (typeof window === "undefined" && typeof globalThis.__DEBUG_QUAD === "function") {
    globalThis.__DEBUG_QUAD(data, W, H, box, fit, quad);
  }
  const sample = quadSampler(quad);
  const point = (c, r) => sample(c / nC, r / nR);

  const read = readCellsWarp(data, W, H, point, nC, nR);
  const kinds = read.kinds;
  let startIdx = read.startIdx, goalIdx = read.goalIdx;

  // cells outside the picture carry no information — drop them to open road,
  // and if a whole row/column is outside, the fit was too wide
  const blocked = kinds.filter(k => k === "wall").length;

  let startGuessed = false, goalGuessed = false;
  if (startIdx < 0) {
    startGuessed = true;
    const mid = Math.floor(nR / 2) * nC;
    startIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.indexOf("open"));
  }
  if (goalIdx < 0) {
    goalGuessed = true;
    const mid = (nR - 1) * nC + nC - 1;
    goalIdx = kinds[mid] === "open" ? mid : Math.max(0, kinds.lastIndexOf("open"));
  }
  if (startIdx === goalIdx && kinds.length > 1) {
    const alt = kinds.findIndex((k, i) => k === "open" && i !== startIdx);
    if (alt >= 0) goalIdx = alt;
  }
  kinds[startIdx] = "start";
  kinds[goalIdx] = "goal";

  return { ok: true, kinds, nCols: nC, nRows: nR, startIdx, goalIdx,
           blocked, startGuessed, goalGuessed,
           confidence: Math.min(1, 0.55 + fit.quality * 0.45),
           method: "warp", quality: fit.quality, quad };
}

/**
 * Read cells through an arbitrary point function. Same impurity rules as
 * everywhere else: something has to cover most of a cell to count.
 */
function readCellsWarp(data, W, H, point, nCols, nRows) {
  const S = 9;
  const total = nCols * nRows;
  const cellLum = new Float32Array(total);
  const samples = new Array(total);
  const inside = new Uint8Array(total);
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      const list = [], lums = [];
      let inCount = 0;
      for (let i = 0; i < S; i++) {
        for (let j = 0; j < S; j++) {
          const fu = c + 0.15 + 0.70 * (i + 0.5) / S;
          const fv = r + 0.15 + 0.70 * (j + 0.5) / S;
          const p = point(fu, fv);
          if (p.x < 0 || p.y < 0 || p.x >= W || p.y >= H) continue;
          const k = ((p.y | 0) * W + (p.x | 0)) * 4;
          const R = data[k], G = data[k + 1], B = data[k + 2];
          const lum = 0.299 * R + 0.587 * G + 0.114 * B;
          lums.push(lum);
          list.push({ lum, ch: Math.max(R, G, B) - Math.min(R, G, B),
                      blue: B - Math.max(R, G), red: R - Math.max(G, B) });
          inCount++;
        }
      }
      inside[r * nCols + c] = inCount > S * S * 0.5 ? 1 : 0;
      if (!list.length) { samples[r * nCols + c] = []; continue; }
      cellLum[r * nCols + c] = lums.slice().sort((a, b) => a - b)[lums.length >> 1];
      samples[r * nCols + c] = list;
    }
  }

  // paper brightness, estimated locally and smoothed
  const field = new Float32Array(total);
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      const win = [];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= nRows || cc >= nCols) continue;
          if (!inside[rr * nCols + cc]) continue;
          win.push(cellLum[rr * nCols + cc]);
        }
      }
      win.sort((a, b) => a - b);
      field[r * nCols + c] = win.length ? win[win.length >> 1] : 200;
    }
  }
  const smooth = new Float32Array(total);
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      let sum = 0, cnt = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= nRows || cc >= nCols) continue;
          sum += field[rr * nCols + cc]; cnt++;
        }
      }
      smooth[r * nCols + c] = sum / cnt || 200;
    }
  }

  // A dense group of blocked cells near an edge can make its local median
  // look like the background, causing white cells to be labelled as blocks.
  // Use the global median only to prevent a local estimate collapsing too low.
  const observed = Array.from(cellLum).filter((v, i) => inside[i] && v > 0).sort((a, b) => a - b);
  const globalBackground = observed.length ? observed[observed.length >> 1] : 200;
  const kinds = new Array(total).fill("open");
  const stats = new Array(total);
  let maxBlue = 0, maxRed = 0;
  for (let i = 0; i < total; i++) {
    const list = samples[i];
    if (!list.length) { stats[i] = { cover: 0, blue: 0, red: 0 }; continue; }
    const ref = Math.max(24, smooth[i], globalBackground * 0.85);
    let foreign = 0, blue = 0, red = 0;
    for (const s of list) {
      const rel = s.lum / ref;
      // a mark only counts if it covers the cell: small dots, digits and
      // flecks are impurities, not content
      if (rel < 0.86 || rel > 1.22 || (s.ch > 30 && (rel < 0.97 || rel > 1.06))) foreign++;
      if (s.blue > 24) blue++;
      if (s.red > 24) red++;
    }
    const nS = list.length;
    stats[i] = { cover: foreign / nS, blue: blue / nS, red: red / nS };
    if (blue / nS > 0.3) maxBlue = Math.max(maxBlue, blue / nS);
    if (red / nS > 0.3) maxRed = Math.max(maxRed, red / nS);
  }
  const pickM = (key, maxFrac) => {
    let best = -1, bestScore = 0;
    for (let i = 0; i < total; i++) {
      const f = stats[i][key];
      if (f < Math.max(0.33, maxFrac * 0.55)) continue;
      const score = f + stats[i].cover * 0.15;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best;
  };
  const sIdx = pickM("blue", maxBlue), gIdx = pickM("red", maxRed);
  for (let i = 0; i < total; i++) {
    if (i === sIdx) kinds[i] = "start";
    else if (i === gIdx) kinds[i] = "goal";
    else if (stats[i].cover > 0.45) kinds[i] = "wall";
  }
  return { kinds, stats, startIdx: sIdx === gIdx ? -1 : sIdx, goalIdx: sIdx === gIdx ? -1 : gIdx };
}

/** Try both readers and keep the more confident answer. */
function readGrid(data, W, H) {
  const photo = tryReader(() => detectSheetPhoto(data, W, H));
  let warp = tryReader(() => detectWarped(data, W, H));
  const shot = tryReader(() => detectGridFromPixels(data, W, H));
  // A cropped grid cannot be reconstructed reliably: in particular a slanted
  // border may leave the image while the inferred lattice still looks regular.
  if (warp && warp.ok && warp.quad && Object.values(warp.quad).some(p =>
      p.x < -1 || p.y < -1 || p.x > W || p.y > H)) {
    warp = { ok: false, error: "Part of the grid may be outside the image. Retake or crop it with every border and a margin visible." };
  }

  // rectangular cells are fine; a long thin strip is not a map
  const cellShape = r => {
    if (!r || !r.ok) return false;
    const a = r.cellAspect || 1;
    return a > 0.42 && a < 2.4;
  };
  const sure = r => r.quality !== undefined ? r.quality : (r.confidence || 0);

  // The readers are good at different pictures, so they are tried in that order.
  // A photographed page is only taken when its ruling was readable or the general
  // reader agrees with it: a faint page invites a wrong cell count.
  // A page read is worth taking when the ruling settled the count, when the
  // general reader agreed with it, or when that reader was clearly sure of the
  // straightened page.
  const trusted = !!photo && photo.ok &&
                  (photo.ruled || photo.agree || (photo.confidence || 0) >= 0.72);
  if (warp && warp.ok && warp.quality !== undefined && warp.quality >= 0.9) return warp;
  if (trusted && cellShape(photo)) return photo;

  // a clean screenshot: the axis-aligned reader is exact on those
  const plausible = r => r && r.ok && r.cellAspect > 0.6 && r.cellAspect < 1.75 &&
                          (r.confidence || 0) >= 0.85;
  if (plausible(shot)) return shot;
  if (photo && photo.ok && (photo.confidence || 0) >= 0.85 && cellShape(photo)) return photo;
  if (warp && warp.ok && (warp.quality || 0) >= 0.75 && cellShape(warp)) return warp;

  // Nothing has been read with any conviction. Say so rather than hand back a
  // made-up map: a wrong grid is worse than no grid.
  if (warp && warp.ok && (warp.quality || 0) >= 0.55 && cellShape(warp)) return warp;
  if (photo && photo.ok && (photo.confidence || 0) >= 0.8 && cellShape(photo)) return photo;
  if (shot && shot.ok && (shot.confidence || 0) >= 0.9 && cellShape(shot)) return shot;

  const errors = [warp && warp.error && warp.error.startsWith("Part of the grid") ? warp : null, photo, warp, shot].filter(r => r && r.error).map(r => r.error);
  return { ok: false, error: errors.length ? errors[0] : "Couldn't read that image." };
}

function tryReader(fn) {
  try { return fn(); } catch (e) { return null; }
}
/** Handle a picked file: decode → detect → apply. */

module.exports = { readGrid, detectWarped, readCellsWarp, quadSampler };
