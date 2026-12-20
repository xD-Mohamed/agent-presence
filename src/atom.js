// Fixed public clip names only. Each GIF contains a complete Atom V2 sequence.
export const ATOM_ANIMATIONS = Object.freeze({
  idle: ["idle", "watching", "listening", "tired"],
  thinking: ["thinking"],
  planning: ["thinking", "watching"],
  editing: ["typing", "working"],
  testing: ["running", "working"],
  reading: ["watching", "exploring"],
  searching: ["exploring", "running"],
  running: ["running", "working"],
  working: ["working", "typing"],
  reviewing: ["watching", "thinking"],
  compacting: ["delegating", "thinking"],
  designing: ["working", "happy"],
  waiting: ["asking", "listening"],
  done: ["done", "happy", "dance"],
  failed: ["error", "angry", "sad", "canceled"],
});

export function atomAnimation(snapshot, now = Date.now()) {
  const choices = Object.hasOwn(ATOM_ANIMATIONS, snapshot.state)
    ? ATOM_ANIMATIONS[snapshot.state]
    : ATOM_ANIMATIONS.idle;
  const elapsed =
    Number.isFinite(snapshot.startedAt) && Number.isFinite(now)
      ? Math.max(0, now / 1000 - snapshot.startedAt)
      : 0;
  return choices[Math.floor(elapsed / 30) % choices.length];
}
