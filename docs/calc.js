// Pure calculations, separate from the page so they can be checked against harness/metrics.py.
const Calc = {
  // Share of window requests meeting both targets (ms; null = no target). Same rule as meets_slo().
  // lagMs shifts every request by the client's timestamp error: a late stamp inflates TTFT by up to
  // lag, and moves TPOT either way by up to lag / (tokens - 1). sign +1 = harsher, -1 = kinder.
  attainment(run, ttft, tpot, lagMs = 0, sign = 0) {
    const [lo, hi] = run.window;
    let good = 0;
    for (let i = lo; i < hi; i++) {
      const t = run.ttft_ms[i], p = run.tpot_ms[i];
      if (t === null) continue;
      const tAdj = sign < 0 ? t - lagMs : t;  // stamps are never early, so only the kinder side moves
      const pAdj = p === null ? null : p + sign * lagMs / Math.max(1, run.tokens[i] - 1);
      if (ttft !== null && tAdj > ttft) continue;
      if (tpot !== null && pAdj !== null && pAdj > tpot) continue;
      good++;
    }
    return good / (hi - lo);
  },

  // Verdict for one run, and whether the client's lag could flip it
  judge(run, ttft, tpot, target) {
    const lag = (run.client.loop_lag_p99 || 0) * 1e3;
    const at = Calc.attainment(run, ttft, tpot);
    const low = Calc.attainment(run, ttft, tpot, lag, 1);
    const high = Calc.attainment(run, ttft, tpot, lag, -1);
    const stable = run.stability === null || run.stability.stable;
    return { at, low, high, stable, pass: stable && at >= target, lagMatters: stable && (low >= target) !== (high >= target) };
  },

  // Highest rate where every probe at it and below passes, and the lowest rate above it that doesn't
  knee(runs, verdicts) {
    const rates = [...new Set(runs.map(r => r.rate))];
    let pass = null;
    for (const rate of rates) {
      const v = verdicts.filter((_, i) => runs[i].rate === rate);
      if (v.every(x => x.pass)) { pass = rate; continue; }
      return { pass, fail: rate, mixed: v.some(x => x.pass) };
    }
    return { pass, fail: null, mixed: false };
  },

  // How many values of a sorted list are <= t
  countUpTo(sorted, t) {
    let a = 0, b = sorted.length;
    while (a < b) { const m = (a + b) >> 1; if (sorted[m] <= t) a = m + 1; else b = m; }
    return a;
  },

  // Each request keeps the lowest free slot from launch to finish, so dots don't move
  lanes(run) {
    const until = [];
    return run.launch.map((t, i) => {
      let k = until.findIndex(x => x <= t);
      if (k < 0) k = until.length;
      until[k] = run.finish[i];
      return k;
    });
  },
};
if (typeof module !== "undefined") module.exports = Calc;
