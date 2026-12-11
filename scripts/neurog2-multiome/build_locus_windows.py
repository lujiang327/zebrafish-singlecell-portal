"""Widen the locus windows in neurog2-atac-review.json using locus_windows.json from export_locus_windows.R.

Usage: python build_locus_windows.py <locus_windows.json> <atac_json>

Before writing, every existing coverage track is recomputed from the new counts over its old window and
must match the current CPM values, which confirms the groups, bins and normalization are unchanged.
Tracks then store integer fragment-end counts (`counts`) with their genome-wide `totalEnds`; the page
computes CPM as counts * 1e6 / totalEnds. The old window is kept as each locus's default `view`.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

import numpy as np


def main() -> None:
    windows_path, atac_path = (Path(arg) for arg in sys.argv[1:3])
    windows = json.loads(windows_path.read_text())
    payload = json.loads(atac_path.read_text())
    coverage = payload["coverage"]
    bin_size = coverage["binSize"]

    groups = [f"{group['cellType']}|{group['sample']}" for group in coverage["groups"]]
    assert windows["groups"] == groups, (windows["groups"], groups)
    assert windows["cells"] == [group["cells"] for group in coverage["groups"]]
    totals = np.array([group["totalEnds"] for group in coverage["groups"]], dtype=np.int64)
    by_gene = {locus["gene"]: locus for locus in windows["loci"]}
    assert set(by_gene) == {locus["gene"] for locus in payload["loci"]}

    checked = 0
    for locus in payload["loci"]:
        wide = by_gene[locus["gene"]]
        assert wide["chr"] == locus["chromosome"] and wide["binSize"] == bin_size
        assert wide["start"] <= locus["start"] and wide["end"] >= locus["end"]
        offset, remainder = divmod(locus["start"] - wide["start"], bin_size)
        assert remainder == 0, f"{locus['gene']}: old window is not bin-aligned with the new one"
        counts = np.array(wide["counts"], dtype=np.int64)
        assert counts.shape == (len(groups), (wide["end"] - wide["start"]) // bin_size + 1)

        tracks = []
        for track in locus["tracks"]:
            rows = [index for index, name in enumerate(groups)
                    if name.split("|")[0] == track["name"]
                    and (track["sample"] == "All samples" or name.split("|")[1] == track["sample"])]
            assert int(totals[rows].sum()) == track["totalEnds"], (locus["gene"], track["name"], track["sample"])
            summed = counts[rows].sum(axis=0)
            old = np.array(track["values"])
            new = summed[offset:offset + len(old)] * 1_000_000 / track["totalEnds"]
            # The old window's last bin may be partial, so it can only be smaller.
            assert np.allclose(new[:-1], old[:-1], rtol=1e-9, atol=1e-12), f"{locus['gene']} {track['name']} differs"
            assert old[-1] <= new[-1] + 1e-12
            checked += 1
            tracks.append({"name": track["name"], "sample": track["sample"], "totalEnds": track["totalEnds"],
                           "cells": track["cells"], "counts": summed.tolist()})

        locus.update(view=[locus["start"], locus["end"]], start=wide["start"], end=wide["end"], tracks=tracks,
                     peaks=wide["peaks"], genes=wide["genes"])

    coverage["windowFlank"] = windows["flank"]
    with tempfile.NamedTemporaryFile("w", dir=atac_path.parent, suffix=".json", delete=False) as tmp:
        json.dump(payload, tmp, separators=(",", ":"), allow_nan=False)
    os.chmod(tmp.name, atac_path.stat().st_mode & 0o777)
    os.replace(tmp.name, atac_path)
    print(json.dumps({"loci": len(payload["loci"]), "tracks_checked": checked, "flank": windows["flank"],
                      "bytes": atac_path.stat().st_size}))


if __name__ == "__main__":
    main()
