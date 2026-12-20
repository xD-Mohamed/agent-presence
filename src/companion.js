import {
  ARTWORK_BASE,
  ATOM_ARTWORK_BASE,
  CLAWD_ARTWORK_BASE,
} from "./config.js";
import { ANIMATIONS } from "./activity.js";
import { atomAnimation } from "./atom.js";
import { clawdAnimation } from "./clawd.js";

export function companionImage(
  snapshot,
  codexPet,
  { noImage = false, artworkBase, now = Date.now() } = {},
) {
  if (!snapshot || noImage) return undefined;
  const claude = snapshot.provider === "claude";
  const antigravity = snapshot.provider === "antigravity";
  const pet = claude ? "clawd" : antigravity ? "atom" : codexPet;
  if (!pet) return undefined;
  const base =
    artworkBase ||
    (claude
      ? CLAWD_ARTWORK_BASE
      : antigravity
        ? ATOM_ARTWORK_BASE
        : ARTWORK_BASE);
  // Custom directories retain the existing nine-animation contract.
  const animation =
    claude && !artworkBase
      ? clawdAnimation(snapshot, now)
      : antigravity && !artworkBase
        ? atomAnimation(snapshot, now)
        : ANIMATIONS[snapshot.state] || "idle";
  return `${base.replace(/\/$/, "")}/${pet}/${animation}.gif`;
}
