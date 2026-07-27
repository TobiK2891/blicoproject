/**
 * Turn the authored 2D art into HUD-sized icons.
 *
 * The delivered files are 1024²–1254² PNGs of 1.1–2.4 MB each. Six of those is ~10 MB of
 * download for six chips that render at 48 CSS pixels, so they cannot ship as authored — and
 * hand-resizing them in an image editor would make the client's assets unreproducible the
 * first time the art is revised. Hence a script, and hence it lives in the repository.
 *
 * Zero dependencies on purpose. Node has `zlib`, which is the only hard part of PNG, so
 * decoding and re-encoding is ~120 lines against pulling `sharp` (a native build) into a
 * project whose whole toolchain is otherwise pure TypeScript.
 *
 * ## The white background
 *
 * The goods art sits on white with no alpha channel (colour type 2). Compositing that onto a
 * dark HUD panel would show a white tile, so `--key` recovers an alpha channel from
 * luminance. It does the un-matting properly: the observed pixel is `C = a·F + (1−a)·W` over
 * white, so the true colour is `F = (C − (1−a)·W) / a`. Skipping that step and just writing
 * an alpha leaves every edge pixel washed out — a pale fringe that reads as a halo at 48 px.
 *
 * Usage:
 *   node tools/icons.mjs probe <in.png>
 *   node tools/icons.mjs build <in.png> <out.png> <size> [--key]
 */

import { deflateSync, inflateSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/* ------------------------------------------------------------------ CRC-32 */

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* ------------------------------------------------------------------ decode */

/** Decode an 8-bit non-interlaced RGB or RGBA PNG to `{ width, height, rgba }`. */
function decode(bytes) {
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) throw new Error("not a PNG");

  let width = 0;
  let height = 0;
  let colourType = -1;
  const idat = [];

  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.subarray(at + 4, at + 8).toString("latin1");
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error(`bit depth ${data[8]} unsupported`);
      colourType = data[9];
      if (data[12] !== 0) throw new Error("interlaced PNG unsupported");
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    at += 12 + length;
  }
  if (colourType !== 2 && colourType !== 6) {
    throw new Error(`colour type ${colourType} unsupported (need 2 or 6)`);
  }

  const channels = colourType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);

  // Un-filter in place, one scanline at a time. `previous` is the already-reconstructed row,
  // which is what filter types 2–4 refer to.
  const line = new Uint8Array(stride);
  const previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base];
    for (let i = 0; i < stride; i++) {
      const x = raw[base + 1 + i];
      const a = i >= channels ? line[i - channels] : 0;
      const b = previous[i];
      const c = i >= channels ? previous[i - channels] : 0;
      let value;
      switch (filter) {
        case 0:
          value = x;
          break;
        case 1:
          value = x + a;
          break;
        case 2:
          value = x + b;
          break;
        case 3:
          value = x + ((a + b) >> 1);
          break;
        case 4: {
          // Paeth: pick whichever of a, b, c the linear prediction a+b−c is closest to.
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          value = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          throw new Error(`filter ${filter} unknown`);
      }
      line[i] = value & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      out[d] = line[s];
      out[d + 1] = line[s + 1];
      out[d + 2] = line[s + 2];
      out[d + 3] = channels === 4 ? line[s + 3] : 255;
    }
    previous.set(line);
  }

  return { width, height, rgba: out };
}

/* ------------------------------------------------------------------ encode */

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encode(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // Filter 0 throughout. At 128² the file is a few tens of kB either way, and choosing a
    // filter per row would be a heuristic to maintain for no measurable gain.
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    PNG_MAGIC,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ resample */

/**
 * Area-average resample to `size × size`.
 *
 * Averages in PREMULTIPLIED space. Averaging straight colour with alpha weights a fully
 * transparent pixel's arbitrary RGB into its neighbours, which is where dark halos around a
 * keyed icon come from.
 */
function resample(src, size) {
  const { width, height, rgba } = src;
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const y0 = Math.floor((y * height) / size);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / size));
    for (let x = 0; x < size; x++) {
      const x0 = Math.floor((x * width) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / size));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const s = (sy * width + sx) * 4;
          const alpha = rgba[s + 3] / 255;
          r += rgba[s] * alpha;
          g += rgba[s + 1] * alpha;
          b += rgba[s + 2] * alpha;
          a += alpha;
          n++;
        }
      }
      const d = (y * size + x) * 4;
      if (a <= 0) continue;
      out[d] = Math.round(r / a);
      out[d + 1] = Math.round(g / a);
      out[d + 2] = Math.round(b / a);
      out[d + 3] = Math.round((a / n) * 255);
    }
  }
  return { width: size, height: size, rgba: out };
}

/* ------------------------------------------------------------------ white key */

const LUMA = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Luma at or above this, and reachable from the border, is matte. */
const MATTE_LUMA = 251;
/** Luma at or below this on a matte-adjacent pixel is fully opaque ink. */
const EDGE_LUMA = 200;

/**
 * Recover alpha from a white matte by flooding in from the border.
 *
 * A plain luminance threshold is wrong for this art set and the wool icon proves it: it is a
 * cream sheep on white, 6.3 % of it sits in the 200–240 band, and thresholding punches holes
 * through the brightest fleece. What actually distinguishes matte from ink is not how white a
 * pixel is but whether it is **connected to the edge of the image** — the sheep's highlights
 * are enclosed by its own darker outline, so a fill cannot reach them.
 *
 * So: flood the matte strictly (`MATTE_LUMA`, which the histograms show is the background and
 * nothing else), then give the one-pixel rim around it a partial alpha from its luminance and
 * un-matte its colour. Everything the fill never reached stays fully opaque whatever its
 * brightness.
 *
 * Runs at FULL resolution, before the resample — which then averages real alpha and produces
 * the smooth edge for free.
 */
function keyMatte(image) {
  const { width, height, rgba } = image;
  const total = width * height;
  const luma = new Float32Array(total);
  for (let p = 0; p < total; p++) {
    luma[p] = LUMA(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]);
  }

  // Flood 4-connected from every border pixel that is already matte-bright.
  const matte = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const push = (p) => {
    if (matte[p] || luma[p] < MATTE_LUMA) return;
    matte[p] = 1;
    queue[tail++] = p;
  };
  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    if (x > 0) push(p - 1);
    if (x < width - 1) push(p + 1);
    if (p >= width) push(p - width);
    if (p < total - width) push(p + width);
  }

  for (let p = 0; p < total; p++) {
    const k = p * 4;
    if (matte[p]) {
      rgba[k] = rgba[k + 1] = rgba[k + 2] = rgba[k + 3] = 0;
      continue;
    }
    // Is this pixel on the rim — that is, does it touch the matte?
    const x = p % width;
    const onRim =
      (x > 0 && matte[p - 1]) ||
      (x < width - 1 && matte[p + 1]) ||
      (p >= width && matte[p - width]) ||
      (p < total - width && matte[p + width]);
    if (!onRim) continue;

    const l = luma[p];
    if (l <= EDGE_LUMA) continue;
    const a = (MATTE_LUMA - l) / (MATTE_LUMA - EDGE_LUMA);
    // F = (C − (1−a)·255) / a, clamped. Without this un-matting the rim stays washed out and
    // reads as a pale halo at 48 px.
    for (let c = 0; c < 3; c++) {
      const f = (rgba[k + c] - (1 - a) * 255) / a;
      rgba[k + c] = f < 0 ? 0 : f > 255 ? 255 : Math.round(f);
    }
    rgba[k + 3] = Math.round(a * 255);
  }
  return image;
}

/* ------------------------------------------------------------------ commands */

function probe(path) {
  const image = decode(readFileSync(path));
  const { width, height, rgba } = image;
  const histogram = new Int32Array(256);
  const alphas = new Int32Array(256);
  // Brightest luma among pixels the artist actually drew, which is what sets a safe key
  // threshold: anything above it is matte, anything below is ink.
  let brightestOpaqueInk = 0;
  for (let k = 0; k < rgba.length; k += 4) {
    const luma = Math.round(LUMA(rgba[k], rgba[k + 1], rgba[k + 2]));
    histogram[luma]++;
    alphas[rgba[k + 3]]++;
    if (rgba[k + 3] === 255 && luma < 240 && luma > brightestOpaqueInk) brightestOpaqueInk = luma;
  }
  const corner = [rgba[0], rgba[1], rgba[2], rgba[3]];
  const total = width * height;
  const top = [...histogram.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  console.log(`${path}  ${width}×${height}`);
  console.log(`  corner rgba      ${corner.join(", ")}`);
  console.log(`  busiest lumas    ${top.map(([l, n]) => `${l}×${n}`).join("  ")}`);
  console.log(
    `  alpha            0:${((alphas[0] / total) * 100).toFixed(1)} %` +
      `  255:${((alphas[255] / total) * 100).toFixed(1)} %` +
      `  partial:${(((total - alphas[0] - alphas[255]) / total) * 100).toFixed(2)} %`,
  );
  console.log(`  brightest ink    luma ${brightestOpaqueInk}`);
  for (const cut of [200, 216, 224, 232, 240, 248, 252]) {
    let n = 0;
    for (let l = cut; l < 256; l++) n += histogram[l];
    console.log(`  luma ≥ ${cut}        ${((n / total) * 100).toFixed(2)} %`);
  }
}

function build(input, output, size, key) {
  const source = decode(readFileSync(input));
  // Key before resampling: the fill needs the artist's own edge, and the resample then turns
  // the hard 0/255 alpha into a smooth one.
  if (key) keyMatte(source);
  const small = resample(source, size);
  const png = encode(small.width, small.height, small.rgba);
  writeFileSync(output, png);
  console.log(
    `${output}  ${size}×${size}  ${(png.length / 1024).toFixed(1)} kB` +
      `  (from ${source.width}×${source.height})`,
  );
}

const [command, ...rest] = process.argv.slice(2);
if (command === "probe") {
  for (const path of rest) probe(path);
} else if (command === "build") {
  const [input, output, size, ...flags] = rest;
  build(input, output, Number(size), flags.includes("--key"));
} else {
  console.error("usage: icons.mjs probe <in.png> | build <in.png> <out.png> <size> [--key]");
  process.exit(2);
}
