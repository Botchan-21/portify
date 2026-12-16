/**
 * portify Pure-Node Visual Sanity, Block-Grid Parity & PNG Codec (v0.5.0)
 * Zero external dependencies — uses only node:zlib.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// Precomputed CRC32 table for PNG chunk encoding
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Encode an 8-bit RGBA buffer into a valid PNG Buffer (zero dependencies).
 */
export function encodePng(w, h, rgba) {
  if (rgba.length !== w * h * 4) {
    throw new Error(`Expected RGBA length ${w * h * 4}, got ${rgba.length}`);
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // non-interlaced

  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

/**
 * Decode an 8-bit RGB or RGBA non-interlaced PNG Buffer (filters 0..4).
 */
export function decodePng(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error("not a PNG");
  }
  let off = 8;
  let w = 0;
  let h = 0;
  let ch = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const d = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      w = d.readUInt32BE(0);
      h = d.readUInt32BE(4);
      ch = { 2: 3, 6: 4 }[d[9]] || 0;
      if (d[8] !== 8 || !ch || d[12] !== 0) {
        throw new Error("only 8-bit RGB/RGBA, non-interlaced PNG supported");
      }
    } else if (type === "IDAT") {
      idat.push(d);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  if (!w || !h || !ch) throw new Error("missing IHDR");

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    if (f > 4) throw new Error(`bad PNG filter: ${f}`);
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= ch ? px[i - ch] : 0;
      const b = y ? px[i - stride] : 0;
      const c = x >= ch && y ? px[i - stride - ch] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const t = a + b - c;
        const pa = Math.abs(t - a);
        const pb = Math.abs(t - b);
        const pc = Math.abs(t - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[i] = (raw[y * (stride + 1) + 1 + x] + p) & 255;
    }
  }
  return { w, h, ch, px };
}

/**
 * Compute dominant 12-bit quantized color ratio, Shannon entropy, unique color count,
 * and average luma inside an optional crop rectangle.
 */
export function frameStats(img, crop = null, step = 2) {
  const cx = Math.max(0, Math.min(img.w - 1, crop?.x ?? 0));
  const cy = Math.max(0, Math.min(img.h - 1, crop?.y ?? 0));
  const cw = Math.max(1, Math.min(img.w - cx, crop?.w ?? img.w - cx));
  const ch = Math.max(1, Math.min(img.h - cy, crop?.h ?? img.h - cy));
  const s = Math.max(1, step);

  const hist = new Map();
  let n = 0;
  let lumaSum = 0;
  for (let y = cy; y < cy + ch; y += s) {
    for (let x = cx; x < cx + cw; x += s) {
      const i = (y * img.w + x) * img.ch;
      const r = img.px[i];
      const g = img.px[i + 1];
      const b = img.px[i + 2];
      lumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
      const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      hist.set(k, (hist.get(k) || 0) + 1);
      n++;
    }
  }
  let top = 0;
  let entropy = 0;
  for (const c of hist.values()) {
    if (c > top) top = c;
    const p = c / n;
    entropy -= p * Math.log2(p);
  }
  return {
    dominant: Number((top / (n || 1)).toFixed(4)),
    entropy: Number(entropy.toFixed(4)),
    colors: hist.size,
    mean_luma: Number((lumaSum / (n || 1)).toFixed(2)),
    samples: n,
  };
}

/**
 * Compute fraction of sampled pixels that differ between two same-size images.
 */
export function frameDiffRatio(imgA, imgB, crop = null, threshold = 8, step = 2) {
  if (imgA.w !== imgB.w || imgA.h !== imgB.h) {
    return { diff_ratio: 1, changed_samples: 1, total_samples: 1, dimension_mismatch: true };
  }
  const cx = Math.max(0, Math.min(imgA.w - 1, crop?.x ?? 0));
  const cy = Math.max(0, Math.min(imgA.h - 1, crop?.y ?? 0));
  const cw = Math.max(1, Math.min(imgA.w - cx, crop?.w ?? imgA.w - cx));
  const ch = Math.max(1, Math.min(imgA.h - cy, crop?.h ?? imgA.h - cy));
  const s = Math.max(1, step);

  let changed = 0;
  let total = 0;
  for (let y = cy; y < cy + ch; y += s) {
    for (let x = cx; x < cx + cw; x += s) {
      const iA = (y * imgA.w + x) * imgA.ch;
      const iB = (y * imgB.w + x) * imgB.ch;
      const dr = Math.abs(imgA.px[iA] - imgB.px[iB]);
      const dg = Math.abs(imgA.px[iA + 1] - imgB.px[iB + 1]);
      const db = Math.abs(imgA.px[iA + 2] - imgB.px[iB + 2]);
      if (dr + dg + db > threshold * 3) changed++;
      total++;
    }
  }
  return {
    diff_ratio: Number((changed / (total || 1)).toFixed(4)),
    changed_samples: changed,
    total_samples: total,
    dimension_mismatch: false,
  };
}

/**
 * Three-outcome Visual Sanity Classifier: 'pass' | 'fail' | 'review'
 * Note: 'review' is NOT treated as pass by the gate aggregator.
 * Static menus/VNs with expects_motion=false will NOT false-fail when unchanged.
 */
export function classifyFrame(stats, checkpoint = {}, motionDiff = null) {
  const domFail = checkpoint.dominant_fail_threshold ?? 0.96;
  const domReview = checkpoint.dominant_review_threshold ?? 0.88;
  const minEntropy = checkpoint.min_entropy ?? 0.35;
  const reviewEntropy = checkpoint.review_entropy ?? 1.0;
  const expectsMotion = checkpoint.expects_motion === true;

  // Hard failure: solid black, solid white, or near-monochrome broken render
  if (stats.dominant >= domFail || stats.colors <= 2 || stats.entropy < minEntropy) {
    const label = stats.mean_luma < 12 ? "solid/near-black screen" : stats.mean_luma > 243 ? "solid/near-white screen" : "monochrome/blank render";
    return {
      outcome: "fail",
      reason: `Visual sanity failed (${label}): dominant=${stats.dominant}, entropy=${stats.entropy}, colors=${stats.colors}`,
    };
  }

  // Frozen check ONLY applies when checkpoint explicitly expects motion
  if (expectsMotion && motionDiff !== null && motionDiff.diff_ratio < (checkpoint.min_motion_diff ?? 0.005)) {
    return {
      outcome: "fail",
      reason: `Frame frozen on motion-expected checkpoint '${checkpoint.id || "unnamed"}' (diff_ratio=${motionDiff.diff_ratio})`,
    };
  }

  // Ambiguous band -> human review (not pass)
  if (stats.dominant >= domReview || stats.entropy < reviewEntropy) {
    return {
      outcome: "review",
      reason: `Ambiguous frame requires human visual review: dominant=${stats.dominant}, entropy=${stats.entropy}, colors=${stats.colors}`,
    };
  }

  return {
    outcome: "pass",
    reason: `Visual sanity passed: dominant=${stats.dominant}, entropy=${stats.entropy}, colors=${stats.colors}`,
  };
}

/**
 * Compute per-block SSIM on a grid (default 16x9) so a single missing character
 * or broken UI box cannot hide inside a global average.
 * Supports optional masks: [{ x, y, w, h }] (regions ignored during comparison, e.g. clock/FPS/RNG).
 */
export function blockGridParity(refImg, portImg, opts = {}) {
  const cols = opts.gridCols ?? 16;
  const rows = opts.gridRows ?? 9;
  const masks = opts.masks || [];
  const minBlockSsim = opts.minBlockSsim ?? 0.75;
  const minMeanSsim = opts.minMeanSsim ?? 0.85;

  const w = Math.min(refImg.w, portImg.w);
  const h = Math.min(refImg.h, portImg.h);
  const bw = Math.max(1, Math.floor(w / cols));
  const bh = Math.max(1, Math.floor(h / rows));

  const isMasked = (x, y) =>
    masks.some((m) => x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h);

  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;

  const blocks = [];
  let worstBlock = { row: 0, col: 0, ssim: 1 };
  let sumSsim = 0;
  let counted = 0;

  // Optional diff RGBA buffer
  const diffRgba = opts.generateDiff ? Buffer.alloc(w * h * 4) : null;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * bw;
      const y0 = r * bh;
      const x1 = c === cols - 1 ? w : x0 + bw;
      const y1 = r === rows - 1 ? h : y0 + bh;

      let n = 0;
      let sumA = 0;
      let sumB = 0;
      const lumasA = [];
      const lumasB = [];

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const iA = (y * refImg.w + x) * refImg.ch;
          const iB = (y * portImg.w + x) * portImg.ch;
          const lA = 0.299 * refImg.px[iA] + 0.587 * refImg.px[iA + 1] + 0.114 * refImg.px[iA + 2];
          const lB = 0.299 * portImg.px[iB] + 0.587 * portImg.px[iB + 1] + 0.114 * portImg.px[iB + 2];

          if (diffRgba) {
            const dIdx = (y * w + x) * 4;
            const d = Math.min(255, Math.abs(lA - lB) * 2);
            diffRgba[dIdx] = d;
            diffRgba[dIdx + 1] = Math.max(0, 255 - d) >> 2;
            diffRgba[dIdx + 2] = 0;
            diffRgba[dIdx + 3] = 255;
          }

          if (isMasked(x, y)) continue;
          lumasA.push(lA);
          lumasB.push(lB);
          sumA += lA;
          sumB += lB;
          n++;
        }
      }

      if (n === 0) continue;
      const meanA = sumA / n;
      const meanB = sumB / n;
      let varA = 0;
      let varB = 0;
      let cov = 0;
      for (let i = 0; i < n; i++) {
        const dA = lumasA[i] - meanA;
        const dB = lumasB[i] - meanB;
        varA += dA * dA;
        varB += dB * dB;
        cov += dA * dB;
      }
      varA /= n;
      varB /= n;
      cov /= n;

      const ssim = ((2 * meanA * meanB + C1) * (2 * cov + C2)) / ((meanA * meanA + meanB * meanB + C1) * (varA + varB + C2));
      const ssimRounded = Number(ssim.toFixed(4));
      const blk = { row: r, col: c, ssim: ssimRounded };
      blocks.push(blk);
      sumSsim += ssimRounded;
      counted++;
      if (ssimRounded < worstBlock.ssim) worstBlock = blk;
    }
  }

  const meanSsim = Number((sumSsim / (counted || 1)).toFixed(4));
  const failedBlocks = blocks.filter((b) => b.ssim < minBlockSsim);
  const passed = meanSsim >= minMeanSsim && worstBlock.ssim >= minBlockSsim;

  return {
    passed,
    dimensions: { ref: `${refImg.w}x${refImg.h}`, port: `${portImg.w}x${portImg.h}`, compared: `${w}x${h}` },
    grid: `${cols}x${rows}`,
    mean_ssim: meanSsim,
    worst_block: worstBlock,
    failed_blocks_count: failedBlocks.length,
    thresholds: { min_mean_ssim: minMeanSsim, min_block_ssim: minBlockSsim },
    diff_png: diffRgba ? encodePng(w, h, diffRgba) : null,
  };
}

/**
 * First-Divergence Finder: compare ordered checkpoint PNGs across reference and port directories.
 * Returns the first checkpoint where block-grid parity diverges.
 */
export function findFirstDivergence(refDir, portDir, opts = {}) {
  const refFiles = fs.readdirSync(refDir).filter((f) => /\.png$/i.test(f)).sort();
  const comparisons = [];
  let firstDivergence = null;

  for (const f of refFiles) {
    const refPath = path.join(refDir, f);
    const portPath = path.join(portDir, f);
    if (!fs.existsSync(portPath)) {
      const entry = { checkpoint: f, status: "missing_in_port", mean_ssim: 0, worst_block: null };
      comparisons.push(entry);
      if (!firstDivergence) firstDivergence = entry;
      continue;
    }
    const refImg = decodePng(fs.readFileSync(refPath));
    const portImg = decodePng(fs.readFileSync(portPath));
    const res = blockGridParity(refImg, portImg, { ...opts, generateDiff: false });
    const entry = {
      checkpoint: f,
      status: res.passed ? "match" : "diverged",
      mean_ssim: res.mean_ssim,
      worst_block: res.worst_block,
      failed_blocks_count: res.failed_blocks_count,
    };
    comparisons.push(entry);
    if (!res.passed && !firstDivergence) firstDivergence = entry;
  }

  return {
    total_checkpoints: refFiles.length,
    first_divergence: firstDivergence,
    comparisons,
  };
}
