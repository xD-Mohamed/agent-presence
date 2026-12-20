// Full ready-made Atom V2 sequences for Antigravity.
// See artwork/antigravity-atom/source/ for MIT license and provenance.
import sharp from "sharp";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

const REPOSITORY = "https://github.com/Arnav8452/atom";
const COMMIT = "c7cec4082f8a5d168f2ed60ecb4cbe38f6fc1ac4";
const SKIN_PATH = "assets/v2";
const CLIPS = [
  "angry",
  "asking",
  "canceled",
  "closed",
  "dance",
  "delegating",
  "done",
  "error",
  "exploring",
  "happy",
  "idle",
  "listening",
  "running",
  "sad",
  "thinking",
  "tired",
  "typing",
  "watching",
  "working",
];

const args = process.argv.slice(2);
const initProvenance = args.includes("--init-provenance");
const sourceDir = args.find((a) => !a.startsWith("--"));
const target = "artwork/antigravity-atom/atom";
const provenancePath = "artwork/antigravity-atom/source/provenance.json";

if (!sourceDir)
  throw new Error(
    "Usage: node scripts/build-atom.js [--init-provenance] <atom-v2-source-dir>",
  );

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function normalizeDelays(durations) {
  let cumulativeRaw = 0;
  let cumulativeCs = 0;
  return durations.map((ms) => {
    cumulativeRaw += ms;
    const nextCs = Math.round(cumulativeRaw / 10);
    const delayCs = Math.max(1, nextCs - cumulativeCs);
    cumulativeCs += delayCs;
    return delayCs * 10;
  });
}

let existingProvenance = null;
if (!initProvenance) {
  existingProvenance = JSON.parse(await readFile(provenancePath, "utf8"));
}

const sourceFiles = {};
const loaded = [];
for (const name of CLIPS) {
  const jsonBytes = await readFile(join(sourceDir, `${name}.json`));
  const webpBytes = await readFile(join(sourceDir, `${name}.webp`));
  const jsonHash = sha256(jsonBytes);
  const webpHash = sha256(webpBytes);
  if (existingProvenance) {
    const expected = existingProvenance.files?.[name];
    if (
      !expected ||
      expected.jsonSha256 !== jsonHash ||
      expected.webpSha256 !== webpHash
    )
      throw new Error(`Source file mismatch against provenance: ${name}`);
  }
  sourceFiles[name] = { jsonSha256: jsonHash, webpSha256: webpHash };
  const spec = JSON.parse(jsonBytes.toString("utf8"));
  if (
    !Number.isInteger(spec.w) ||
    !Number.isInteger(spec.h) ||
    !Number.isInteger(spec.cols) ||
    !Array.isArray(spec.durations) ||
    spec.durations.length < 1
  )
    throw new Error(`Invalid animation metadata: ${name}`);
  const { data, info } = await sharp(webpBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const frameCount = spec.durations.length;
  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    const col = i % spec.cols;
    const row = Math.floor(i / spec.cols);
    const sx = col * spec.w;
    const sy = row * spec.h;
    if (sx + spec.w > info.width || sy + spec.h > info.height)
      throw new Error(`Frame ${i} out of bounds in ${name}`);
    const frame = Buffer.alloc(spec.w * spec.h * 4);
    for (let y = 0; y < spec.h; y++) {
      const srcStart = ((sy + y) * info.width + sx) * 4;
      data.copy(frame, y * spec.w * 4, srcStart, srcStart + spec.w * 4);
    }
    frames.push(frame);
  }
  loaded.push({ name, spec, frames });
}

// Compute uniform tight bounding box across every frame of all 19 clips.
let minX = Infinity,
  minY = Infinity,
  maxX = -1,
  maxY = -1;
const refW = loaded[0].spec.w;
const refH = loaded[0].spec.h;
for (const { spec, frames } of loaded) {
  if (spec.w !== refW || spec.h !== refH)
    throw new Error("All Atom V2 clips must share the same frame dimensions");
  for (const frame of frames) {
    for (let y = 0; y < spec.h; y++) {
      for (let x = 0; x < spec.w; x++) {
        if (frame[(y * spec.w + x) * 4 + 3] > 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
}

const cropW = maxX - minX + 1;
const cropH = maxY - minY + 1;
const fitSize = 244;
const scale = fitSize / Math.max(cropW, cropH);
const outW = Math.round(cropW * scale);
const outH = Math.round(cropH * scale);
const padLeft = Math.floor((256 - outW) / 2);
const padTop = Math.floor((256 - outH) / 2);
if (padLeft < 0 || padTop < 0 || padLeft + outW > 256 || padTop + outH > 256)
  throw new Error("Atom V2 scaled frames exceed 256x256 canvas");

const totalSourceFrames = loaded.reduce((n, x) => n + x.frames.length, 0);
const provenance = existingProvenance || {
  repository: REPOSITORY,
  commit: COMMIT,
  path: SKIN_PATH,
  license: "MIT",
  animations: loaded.length,
  sourceFrames: totalSourceFrames,
  files: sourceFiles,
};

await mkdir(target, { recursive: true });
await mkdir("artwork/antigravity-atom/source", { recursive: true });
if (initProvenance) {
  await writeFile(provenancePath, JSON.stringify(provenance, null, 2) + "\n");
}

const manifest = {
  repository: provenance.repository,
  commit: provenance.commit,
  path: provenance.path,
  license: provenance.license,
  animations: loaded.length,
  sourceFrames: totalSourceFrames,
  canvas: 256,
  crop: { x: minX, y: minY, width: cropW, height: cropH },
  scaled: { width: outW, height: outH, left: padLeft, top: padTop },
  clips: {},
};

for (const { name, spec, frames } of loaded) {
  const rendered = [];
  for (const frame of frames) {
    // Crop tightly to shared bounds, resize with nearest-neighbor, center on 256x256.
    const cropped = Buffer.alloc(cropW * cropH * 4);
    for (let y = 0; y < cropH; y++) {
      const srcStart = ((minY + y) * spec.w + minX) * 4;
      frame.copy(cropped, y * cropW * 4, srcStart, srcStart + cropW * 4);
    }
    const scaled = await sharp(cropped, {
      raw: { width: cropW, height: cropH, channels: 4 },
    })
      .resize(outW, outH, { kernel: sharp.kernel.nearest })
      .ensureAlpha()
      .raw()
      .toBuffer();
    const canvas = Buffer.alloc(256 * 256 * 4);
    for (let y = 0; y < outH; y++) {
      const srcStart = y * outW * 4;
      const dstStart = ((padTop + y) * 256 + padLeft) * 4;
      scaled.copy(canvas, dstStart, srcStart, srcStart + outW * 4);
    }
    rendered.push(canvas);
  }
  const delays = normalizeDelays(spec.durations);
  const output = join(target, `${name}.gif`);
  await sharp(Buffer.concat(rendered), {
    raw: {
      width: 256,
      height: 256 * frames.length,
      channels: 4,
      pageHeight: 256,
    },
  })
    .gif({
      delay: delays,
      loop: 0,
      effort: 7,
      dither: 0,
      keepDuplicateFrames: true,
    })
    .toFile(output);
  const result = await sharp(output, { animated: true }).metadata();
  const totalDelay = delays.reduce((a, b) => a + b, 0);
  const actualDelay = result.delay.reduce((a, b) => a + b, 0);
  if (
    result.pages !== frames.length ||
    result.pageHeight !== 256 ||
    result.width !== 256 ||
    !result.hasAlpha ||
    result.loop !== 0 ||
    actualDelay !== totalDelay
  )
    throw new Error(
      `Animation verification failed for ${name}: pages=${result.pages}/${frames.length}, delay=${actualDelay}/${totalDelay}, alpha=${result.hasAlpha}, loop=${result.loop}`,
    );
  const bytes = await readFile(output);
  manifest.clips[name] = {
    frames: frames.length,
    durationMs: totalDelay,
    bytes: bytes.length,
    sha256: sha256(bytes),
  };
  if (name === "idle") {
    await sharp(rendered[0], {
      raw: { width: 256, height: 256, channels: 4 },
    })
      .png()
      .toFile(join(target, "preview.png"));
  }
}

await writeFile(
  join(target, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
const totalKB = Math.round(
  Object.values(manifest.clips).reduce((n, c) => n + c.bytes, 0) / 1024,
);
const maxClip = Object.entries(manifest.clips).sort(
  (a, b) => b[1].bytes - a[1].bytes,
)[0];
console.log(
  `Verified ${loaded.length} Atom V2 animations (${totalSourceFrames} frames), crop=${cropW}x${cropH} -> ${outW}x${outH}, total=${totalKB} KB, largest=${maxClip[0]} (${Math.round(maxClip[1].bytes / 1024)} KB).`,
);
