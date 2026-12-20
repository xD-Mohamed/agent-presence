import sharp from "sharp";

const source = "artwork/branding/antigravity-mark-transparent.svg";
const output = "artwork/branding/antigravity-mark-transparent.png";
const mark = await sharp(source, { density: 384 })
  .resize(208, 208, {
    fit: "contain",
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .png()
  .toBuffer();
await sharp({
  create: {
    width: 256,
    height: 256,
    channels: 4,
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  },
})
  .composite([{ input: mark, gravity: "center" }])
  .png()
  .toFile(output);
const { data, info } = await sharp(output)
  .ensureAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true });
const alpha = (x, y) => data[(y * info.width + x) * 4 + 3];
for (let n = 0; n < 256; n++) {
  if (alpha(n, 0) || alpha(n, 255) || alpha(0, n) || alpha(255, n))
    throw new Error("Antigravity badge must have transparent padding");
}
let opaque = 0;
for (let i = 3; i < data.length; i += 4) if (data[i] > 0) opaque++;
if (opaque < 1000) throw new Error("Antigravity badge is empty");
console.log(
  `Antigravity badge: 256 x 256, transparent background and padding verified (${opaque} visible pixels).`,
);
