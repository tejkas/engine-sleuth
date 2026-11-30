"""Shrink saved open-loop results into the small JSON the web page (docs/) reads.

Percentiles and stability verdicts are computed here by harness/metrics.py, so the page shows the
same numbers as analyze.py. Per-request times are kept so the page can replay a run and re-check
any SLO. Chunk timestamps, most of the file size, are dropped.
"""
import argparse
import json
from pathlib import Path

from harness.config import Config, load_config
from harness.metrics import _finish_time, request_metrics, summarize


def export_run(result: dict, cfg: Config) -> dict:
    s = summarize(result, cfg)
    reqs = sorted(result["requests"], key=lambda r: r["launch_time"])
    k = int(len(reqs) * cfg.trim)
    lo, hi = (k, len(reqs) - k) if len(reqs) > 2 * k else (0, len(reqs))
    per = [request_metrics(r) for r in reqs]

    def ms(values, digits):
        return [None if v is None else round(v * 1e3, digits) for v in values]

    return {
        "rate": result["rate"],
        "role": result.get("knee_probe", {}).get("role"),
        "window": [lo, hi],  # requests that count toward metrics, as indices into the lists below
        "stability": s["stability"],
        # Last send inside the window: the stability fit covers the judged_seconds before it
        "window_end": reqs[hi - 1]["launch_time"],
        "ttft": s["ttft"],
        "tpot": s["tpot"],
        "client": s["client"],
        "notes": s["notes"],
        # One entry per request, in send order. Seconds from the start of the run.
        "launch": [round(r["launch_time"], 3) for r in reqs],
        "first": [round(r["chunk_times"][0], 3) if m and m["ttft"] is not None else None for r, m in zip(reqs, per)],
        "finish": [round(_finish_time(r), 3) for r in reqs],
        # What SLOs are checked against, in ms. A null TTFT (failed or no content) is always a miss.
        "ttft_ms": ms([m and m["ttft"] for m in per], 3),
        "tpot_ms": ms([m and m["tpot"] for m in per], 4),
        "tokens": [r["output_tokens"] if r["error"] is None else 0 for r in reqs],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", help="results/openloop_*.json or knee_*.json")
    parser.add_argument("--name", required=True, help="written to docs/data/NAME.json, opened with ?run=NAME")
    parser.add_argument("--title", required=True, help="what was measured, e.g. 'Qwen2.5-7B, vLLM 0.31, H100 PCIe'")
    parser.add_argument("--config", help="TOML file overriding the saved settings (see harness/config.py)")
    args = parser.parse_args()

    with open(args.path) as f:
        data = json.load(f)
    if data.get("mode") not in ("openloop", "knee"):
        parser.error(f"{args.path}: only open-loop results have per-request send times")
    cfg = load_config(args.config, base=Config.from_dict(data.get("config", {})))
    # rate=inf sends everything at once: no schedule to replay, and no place on a rate axis
    runs = [export_run(r, cfg) for r in data["results"] if r["rate"] != float("inf")]
    out = {
        "title": args.title,
        "dataset": data["dataset"],
        "attainment": cfg.attainment,
        "stability_tolerance": cfg.stability_tolerance,
        "runs": sorted(runs, key=lambda r: r["rate"]),  # stable sort: repeats stay in run order
    }
    path = Path(__file__).parent / "docs" / "data" / f"{args.name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"Wrote {path} ({path.stat().st_size / 1e6:.2f} MB, {len(runs)} runs)")


if __name__ == "__main__":
    main()
