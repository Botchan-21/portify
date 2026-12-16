/**
 * portify Pure-Node PNG Codec, Visual Sanity Classifier & Aspect-Normalized Block-Grid Parity (v1.0.0)
 * Zero external dependencies — uses only node:zlib.
 *
 * v1.0.0 upgrades:
 * - Full non-interlaced PNG support: Grayscale (0), RGB (2), Indexed PLTE/tRNS (3), Grayscale+Alpha (4), RGBA (6)
 *   across bit depths 1, 2, 4, 8, and 16, with strict chunk & inflate bounds validation.
 * - Eliminates cross-resolution top-left crop bug: enforces aspect-ratio parity (with explicit crop or
 *   `autoCropBars` letterbox/pillarbox stripping) and area-averaged resampling before 16x9 block-grid SSIM.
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

function readSubByteSample(rowBuf, bitIndex, bitDepth) {
  const byteIdx = (bitIndex * bitDepth) >> 3;
  const shift = 8 - bitDepth - ((bitIndex * bitDepth) & 7);
  const mask = (1 << bitDepth) - 1;
  return (rowBuf[byteIdx] >> shift) & mask;
}

/**
 * Decode non-interlaced PNG Buffer across all standard color types (0, 2, 3, 4, 6) and bit depths (1, 2, 4, 8, 16)
 * into a normalized 8-bit RGBA image `{ w, h, ch: 4, px }`.
 */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error("not a valid PNG signature");
  }

  let off = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  let plte = null;
  let trns = null;
  const idat = [];
  let sawIend = false;

  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    if (off + 12 + len > buf.length) {
      throw new Error("truncated PNG chunk");
    }
    const type = buf.toString("ascii", off + 4, off + 8);
    const d = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      if (len < 13) throw new Error("corrupt IHDR length");
      w = d.readUInt32BE(0);
      h = d.readUInt32BE(4);
      bitDepth = d[8];
      colorType = d[9];
      interlace = d[12];
      if (interlace !== 0) {
        throw new Error("Adam7 interlaced PNG not supported; export non-interlaced screenshots");
      }
    } else if (type === "PLTE") {
      plte = d;
    } else if (type === "tRNS") {
      trns = d;
    } else if (type === "IDAT") {
      idat.push(d);
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
    off += 12 + len;
  }

  if (!w || !h || !sawIend || idat.length === 0) {
    throw new Error("incomplete PNG (missing IHDR, IDAT, or IEND)");
  }

  const samplesPerPixel = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!samplesPerPixel) throw new Error(`unsupported PNG colorType: ${colorType}`);
  const validDepths = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  }[colorType];
  if (!validDepths.includes(bitDepth)) {
    throw new Error(`invalid PNG bitDepth ${bitDepth} for colorType ${colorType}`);
  }
  if (colorType === 3 && (!plte || plte.length < 3)) {
    throw new Error("indexed PNG (colorType 3) missing PLTE palette chunk");
  }

  const bitsPerPixel = samplesPerPixel * bitDepth;
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const rowBytes = Math.ceil((w * bitsPerPixel) / 8);
  const expectedRawLen = h * (rowBytes + 1);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < expectedRawLen) {
    throw new Error(`truncated PNG IDAT decompressed stream (${raw.length} < ${expectedRawLen})`);
  }

  const unfiltered = Buffer.alloc(rowBytes * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (rowBytes + 1)];
    if (f > 4) throw new Error(`bad PNG filter: ${f}`);
    const srcBase = y * (rowBytes + 1) + 1;
    const dstBase = y * rowBytes;
    const prevBase = (y - 1) * rowBytes;

    for (let x = 0; x < rowBytes; x++) {
      const a = x >= bpp ? unfiltered[dstBase + x - bpp] : 0;
      const b = y > 0 ? unfiltered[prevBase + x] : 0;
      const c = x >= bpp && y > 0 ? unfiltered[prevBase + x - bpp] : 0;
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
      unfiltered[dstBase + x] = (raw[srcBase + x] + p) & 255;
    }
  }

  // Normalize all color types & bit depths to 8-bit RGBA (ch = 4)
  const px = Buffer.alloc(w * h * 4);
  const maxSample = bitDepth < 8 ? (1 << bitDepth) - 1 : 255;

  for (let y = 0; y < h; y++) {
    const row = unfiltered.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0; x < w; x++) {
      const outIdx = (y * w + x) * 4;
      if (colorType === 6) {
        if (bitDepth === 8) {
          const s = x * 4;
          px[outIdx] = row[s];
          px[outIdx + 1] = row[s + 1];
          px[outIdx + 2] = row[s + 2];
          px[outIdx + 3] = row[s + 3];
        } else {
          // 16-bit RGBA -> MSB 8-bit
          const s = x * 8;
          px[outIdx] = row[s];
          px[outIdx + 1] = row[s + 2];
          px[outIdx + 2] = row[s + 4];
          px[outIdx + 3] = row[s + 6];
        }
      } else if (colorType === 2) {
        if (bitDepth === 8) {
          const s = x * 3;
          px[outIdx] = row[s];
          px[outIdx + 1] = row[s + 1];
          px[outIdx + 2] = row[s + 2];
          px[outIdx + 3] = 255;
        } else {
          const s = x * 6;
          px[outIdx] = row[s];
          px[outIdx + 1] = row[s + 2];
          px[outIdx + 2] = row[s + 4];
          px[outIdx + 3] = 255;
        }
      } else if (colorType === 3) {
        const palIdx = bitDepth === 8 ? row[x] : readSubByteSample(row, x, bitDepth);
        const pOff = palIdx * 3;
        px[outIdx] = pOff < plte.length ? plte[pOff] : 0;
        px[outIdx + 1] = pOff + 1 < plte.length ? plte[pOff + 1] : 0;
        px[outIdx + 2] = pOff + 2 < plte.length ? plte[pOff + 2] : 0;
        px[outIdx + 3] = trns && palIdx < trns.length ? trns[palIdx] : 255;
      } else if (colorType === 0) {
        let gVal;
        if (bitDepth === 8) gVal = row[x];
        else if (bitDepth === 16) gVal = row[x * 2];
        else gVal = Math.round((readSubByteSample(row, x, bitDepth) * 255) / maxSample);
        px[outIdx] = gVal;
        px[outIdx + 1] = gVal;
        px[outIdx + 2] = gVal;
        px[outIdx + 3] = 255;
      } else if (colorType === 4) {
        const gVal = bitDepth === 8 ? row[x * 2] : row[x * 4];
        const aVal = bitDepth === 8 ? row[x * 2 + 1] : row[x * 4 + 2];
        px[outIdx] = gVal;
        px[outIdx + 1] = gVal;
        px[outIdx + 2] = gVal;
        px[outIdx + 3] = aVal;
      }
    }
  }

  return { w, h, ch: 4, px };
}

/**
 * Extract a sub-rectangle from an image into a tight `{ w, h, ch, px }` buffer.
 */
export function cropImage(img, rect) {
  if (!rect) return img;
  const cx = Math.max(0, Math.min(img.w - 1, Math.floor(rect.x ?? 0)));
  const cy = Math.max(0, Math.min(img.h - 1, Math.floor(rect.y ?? 0)));
  const cw = Math.max(1, Math.min(img.w - cx, Math.floor(rect.w ?? img.w - cx)));
  const ch = Math.max(1, Math.min(img.h - cy, Math.floor(rect.h ?? img.h - cy)));
  if (cx === 0 && cy === 0 && cw === img.w && ch === img.h) return img;

  const out = Buffer.alloc(cw * ch * img.ch);
  const rowLen = cw * img.ch;
  for (let y = 0; y < ch; y++) {
    const srcOff = ((cy + y) * img.w + cx) * img.ch;
    img.px.copy(out, y * rowLen, srcOff, srcOff + rowLen);
  }
  return { w: cw, h: ch, ch: img.ch, px: out };
}

/**
 * Detect active viewport inside near-black letterbox/pillarbox bars (e.g. 16:9 game centered on 20:9 Android phone).
 */
export function detectContentBounds(img, blackLumaThreshold = 6) {
  const rowIsBlack = (y) => {
    for (let x = 0; x < img.w; x += 2) {
      const i = (y * img.w + x) * img.ch;
      const luma = 0.299 * img.px[i] + 0.587 * img.px[i + 1] + 0.114 * img.px[i + 2];
      if (luma > blackLumaThreshold) return false;
    }
    return true;
  };
  const colIsBlack = (x, y0, y1) => {
    for (let y = y0; y <= y1; y += 2) {
      const i = (y * img.w + x) * img.ch;
      const luma = 0.299 * img.px[i] + 0.587 * img.px[i + 1] + 0.114 * img.px[i + 2];
      if (luma > blackLumaThreshold) return false;
    }
    return true;
  };

  let top = 0;
  while (top < img.h - 1 && rowIsBlack(top)) top++;
  let bottom = img.h - 1;
  while (bottom > top && rowIsBlack(bottom)) bottom--;
  let left = 0;
  while (left < img.w - 1 && colIsBlack(left, top, bottom)) left++;
  let right = img.w - 1;
  while (right > left && colIsBlack(right, top, bottom)) right--;

  // If entire image is black, keep full dimensions so black-screen detector catches it!
  if (right - left < 8 || bottom - top < 8) {
    return { x: 0, y: 0, w: img.w, h: img.h };
  }
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/**
 * Area-averaged box/bilinear resampler for cross-resolution parity (e.g. 1920x1080 Android capture -> 480x272 PSP reference).
 */
export function resampleImage(img, targetW, targetH) {
  if (img.w === targetW && img.h === targetH) return img;
  const out = Buffer.alloc(targetW * targetH * 4);
  const scaleX = img.w / targetW;
  const scaleY = img.h / targetH;

  for (let ty = 0; ty < targetH; ty++) {
    const sy0 = ty * scaleY;
    const sy1 = Math.min(img.h, (ty + 1) * scaleY);
    const iy0 = Math.floor(sy0);
    const iy1 = Math.max(iy0 + 1, Math.ceil(sy1));

    for (let tx = 0; tx < targetW; tx++) {
      const sx0 = tx * scaleX;
      const sx1 = Math.min(img.w, (tx + 1) * scaleX);
      const ix0 = Math.floor(sx0);
      const ix1 = Math.max(ix0 + 1, Math.ceil(sx1));

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let weightSum = 0;

      for (let sy = iy0; sy < iy1 && sy < img.h; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = ix0; sx < ix1 && sx < img.w; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const idx = (sy * img.w + sx) * img.ch;
          rSum += img.px[idx] * w;
          gSum += img.px[idx + 1] * w;
          bSum += img.px[idx + 2] * w;
          aSum += (img.ch >= 4 ? img.px[idx + 3] : 255) * w;
          weightSum += w;
        }
      }

      const outIdx = (ty * targetW + tx) * 4;
      const inv = weightSum > 0 ? 1 / weightSum : 0;
      out[outIdx] = Math.round(rSum * inv);
      out[outIdx + 1] = Math.round(gSum * inv);
      out[outIdx + 2] = Math.round(bSum * inv);
      out[outIdx + 3] = Math.round(aSum * inv);
    }
  }
  return { w: targetW, h: targetH, ch: 4, px: out };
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
 */
export function classifyFrame(stats, checkpoint = {}, motionDiff = null) {
  const domFail = checkpoint.dominant_fail_threshold ?? 0.96;
  const domReview = checkpoint.dominant_review_threshold ?? 0.88;
  const minEntropy = checkpoint.min_entropy ?? 0.35;
  const reviewEntropy = checkpoint.review_entropy ?? 1.0;
  const expectsMotion = checkpoint.expects_motion === true;

  if (stats.dominant >= domFail || stats.colors <= 2 || stats.entropy < minEntropy) {
    const label =
      stats.mean_luma < 12
        ? "solid/near-black screen"
        : stats.mean_luma > 243
        ? "solid/near-white screen"
        : "monochrome/blank render";
    return {
      outcome: "fail",
      reason: `Visual sanity failed (${label}): dominant=${stats.dominant}, entropy=${stats.entropy}, colors=${stats.colors}`,
    };
  }

  if (expectsMotion && motionDiff !== null && motionDiff.diff_ratio < (checkpoint.min_motion_diff ?? 0.005)) {
    return {
      outcome: "fail",
      reason: `Frame frozen on motion-expected checkpoint '${checkpoint.id || "unnamed"}' (diff_ratio=${motionDiff.diff_ratio})`,
    };
  }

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
 * Aspect-normalized 16x9 Block-Grid SSIM Parity:
 * - Applies explicit `refCrop` / `portCrop` (or `autoCropBars` letterbox/pillarbox removal).
 * - Rejects incompatible aspect ratios (>4% drift) instead of silently comparing top-left corners!
 * - Area-resamples `portView` to `refView` resolution when resolutions differ at matching aspect ratios.
 */
export function blockGridParity(refImg, portImg, opts = {}) {
  const cols = opts.gridCols ?? 16;
  const rows = opts.gridRows ?? 9;
  const masks = opts.masks || [];
  const minBlockSsim = opts.minBlockSsim ?? 0.75;
  const minMeanSsim = opts.minMeanSsim ?? 0.85;
  const maxAspectDrift = opts.maxAspectDrift ?? 0.04;

  const refView = cropImage(refImg, opts.refCrop || null);
  let portRect = opts.portCrop || null;
  if (!portRect && opts.autoCropBars) {
    portRect = detectContentBounds(portImg);
  }
  const portCropped = cropImage(portImg, portRect);

  const refAspect = refView.w / refView.h;
  const portAspect = portCropped.w / portCropped.h;
  const aspectDrift = Math.abs(refAspect - portAspect) / refAspect;

  if (aspectDrift > maxAspectDrift) {
    return {
      passed: false,
      aspect_mismatch: true,
      error: `Aspect ratio mismatch: ref=${refView.w}x${refView.h} (${refAspect.toFixed(3)}) vs port=${portCropped.w}x${portCropped.h} (${portAspect.toFixed(3)}). Configure port_crop in checkpoints.json or pass --auto-crop-bars.`,
      dimensions: {
        ref: `${refImg.w}x${refImg.h}`,
        port: `${portImg.w}x${portImg.h}`,
        compared: "aspect_mismatch",
      },
      grid: `${cols}x${rows}`,
      mean_ssim: 0,
      worst_block: { row: 0, col: 0, ssim: 0 },
      failed_blocks_count: cols * rows,
      thresholds: { min_mean_ssim: minMeanSsim, min_block_ssim: minBlockSsim },
      diff_png: null,
    };
  }

  const resampled = portCropped.w !== refView.w || portCropped.h !== refView.h;
  const portNorm = resampled ? resampleImage(portCropped, refView.w, refView.h) : portCropped;

  const w = refView.w;
  const h = refView.h;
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
          const iA = (y * refView.w + x) * refView.ch;
          const iB = (y * portNorm.w + x) * portNorm.ch;
          const lA = 0.299 * refView.px[iA] + 0.587 * refView.px[iA + 1] + 0.114 * refView.px[iA + 2];
          const lB = 0.299 * portNorm.px[iB] + 0.587 * portNorm.px[iB + 1] + 0.114 * portNorm.px[iB + 2];

          if (diffRgba) {
            const dIdx = (y * w + x) * 4;
            const d = Math.min(255, Math.round(Math.abs(lA - lB) * 2));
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
    aspect_mismatch: false,
    resampled,
    dimensions: {
      ref: `${refImg.w}x${refImg.h}`,
      port: `${portImg.w}x${portImg.h}`,
      port_viewport: `${portCropped.w}x${portCropped.h}`,
      compared: `${w}x${h}`,
    },
    grid: `${cols}x${rows}`,
    mean_ssim: meanSsim,
    worst_block: worstBlock,
    failed_blocks_count: failedBlocks.length,
    thresholds: { min_mean_ssim: minMeanSsim, min_block_ssim: minBlockSsim },
    diff_png: diffRgba ? encodePng(w, h, diffRgba) : null,
  };
}

/**
 * First-Divergence Finder across ordered checkpoint PNGs.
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
      status: res.passed ? "match" : res.aspect_mismatch ? "aspect_mismatch" : "diverged",
      mean_ssim: res.mean_ssim,
      worst_block: res.worst_block,
      failed_blocks_count: res.failed_blocks_count,
      ...(res.error ? { error: res.error } : {}),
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
