// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Ranges as a bar draws them. Anything closer than one step of a 600-step
// bar reads as one, so a recording broken into hundreds of tiny pieces draws
// a few dozen elements, not hundreds: repainting hundreds of striped
// elements several times a second once froze the whole computer.

export function coarse(ranges, scale, steps = 600) {
  const step = (scale || 1) / steps;
  const out = [];
  for (const [s, e] of [...(ranges || [])].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s - last[1] < step) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

// Points (stall marks) closer than one step keep only the first.
export function coarsePoints(points, scale, steps = 600) {
  const step = (scale || 1) / steps;
  const out = [];
  for (const t of [...(points || [])].sort((a, b) => a - b)) if (!out.length || t - out[out.length - 1] >= step) out.push(t);
  return out;
}
