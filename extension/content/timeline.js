// Media-time coverage for one recording session.
//
// A run is one uninterrupted stretch of captured frames, stamped with the
// video's own clock (mediaTime), never wall-clock time. Runs never overlap:
// the recorder asks covers() before encoding a frame and skips frames that a
// run already holds. Saving concatenates runs in media order, so rewatching
// never duplicates and rewinding into a hole fills it.

export const DEFAULT_FRAME = 1 / 30;
const EPS = 0.004;          // frames this close to a held one are the same frame
const JOIN = 0.05;          // runs closer than this read as one covered span
export const MIN_GAP = 0.25; // holes shorter than this are not reported

export class Timeline {
  constructor(saved) {
    this.runs = [];
    this.stalls = [];
    this.nextId = 1;
    if (saved) this.restore(saved);
  }

  restore({ runs = [], stalls = [] }) {
    this.runs = runs.map((r) => ({ ...r, open: false }));
    this.stalls = [...stalls];
    this.nextId = this.runs.reduce((m, r) => Math.max(m, r.id), 0) + 1;
  }

  begin(t) {
    const run = { id: this.nextId++, start: t, last: t, minDt: null, open: true };
    this.runs.push(run);
    return run;
  }

  extend(run, t) {
    if (t <= run.last) return;
    const dt = t - run.last;
    if (dt > 0.001 && (run.minDt == null || dt < run.minDt)) run.minDt = dt;
    run.last = t;
  }

  close(run) {
    if (run) run.open = false;
  }

  addStall(t) {
    if (!Number.isFinite(t)) return;
    if (this.stalls.some((s) => Math.abs(s - t) < 0.5)) return;
    this.stalls.push(t);
  }

  covers(t) {
    for (const r of this.runs) {
      if (t >= r.start - EPS && t <= r.last + EPS) return true;
    }
    return false;
  }

  frameDur(run) {
    return run.minDt ?? DEFAULT_FRAME;
  }

  // Runs in media order with the span each one contributes to the output.
  // A run's end is its last frame plus one frame, clipped so it never runs
  // into the next run.
  spans() {
    const sorted = this.runs.filter((r) => r.last >= r.start).sort((a, b) => a.start - b.start);
    return sorted.map((run, i) => {
      let end = run.last + this.frameDur(run);
      const next = sorted[i + 1];
      if (next && end > next.start) end = Math.max(run.last + 0.001, next.start);
      return { run, start: run.start, end };
    });
  }

  covered() {
    const out = [];
    for (const { start, end } of this.spans()) {
      const prev = out[out.length - 1];
      if (prev && start <= prev[1] + JOIN) prev[1] = Math.max(prev[1], end);
      else out.push([start, end]);
    }
    return out;
  }

  recorded() {
    return this.covered().reduce((sum, [s, e]) => sum + (e - s), 0);
  }

  // Holes inside [0, duration]. For a live stream (no finite duration) only
  // holes between recorded spans count.
  gaps(duration) {
    const cov = this.covered();
    const finite = Number.isFinite(duration) && duration > 0;
    const out = [];
    let cursor = finite ? 0 : (cov[0]?.[0] ?? 0);
    for (const [s, e] of cov) {
      if (s - cursor >= MIN_GAP) out.push([cursor, s]);
      cursor = Math.max(cursor, e);
    }
    if (finite && duration - cursor >= MIN_GAP) out.push([cursor, duration]);
    return out;
  }

  summary(duration) {
    const covered = this.covered();
    const gaps = this.gaps(duration);
    const finite = Number.isFinite(duration) && duration > 0;
    const scale = finite ? duration : Math.max(1, ...covered.map((c) => c[1]));
    return {
      duration: finite ? duration : null,
      scale,
      covered,
      gaps,
      stalls: [...this.stalls],
      recorded: this.recorded(),
      complete: finite && covered.length > 0 && gaps.length === 0,
    };
  }

  serialize() {
    return {
      runs: this.runs.map(({ id, start, last, minDt }) => ({ id, start, last, minDt })),
      stalls: [...this.stalls],
    };
  }
}
