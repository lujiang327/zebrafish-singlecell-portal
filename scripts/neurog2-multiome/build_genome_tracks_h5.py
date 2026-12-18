"""Build neurog2-tracks.h5 from the genome_* files written by export_genome_tracks.R.

Usage: python build_genome_tracks_h5.py <export_dir> <atac_json> <out_h5>

Before writing, the new counts are checked against the ATAC export already used by the page: the cell types,
samples, cell numbers and genome-wide fragment-end totals must be identical, and so must the cumulative
counts across every exported locus. Locus bins start at a different offset from the genome bins, so each
cumulative count must fall between its two neighbouring genome-bin boundaries.
"""
from __future__ import annotations

import csv
import json
import os
import sys
import tempfile
from pathlib import Path

import h5py
import numpy as np

CHUNK_BINS = 2048


def table(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle, delimiter="\t", quoting=csv.QUOTE_NONE))


def check_loci(atac: dict, groups: list[str], bin_size: int, contig_counts) -> int:
    checked = 0
    for locus in atac["loci"]:
        matrix = contig_counts(locus["chromosome"])
        first = (locus["start"] - 1) // bin_size
        n_bins = len(locus["tracks"][0]["counts"])
        # Genome bin boundaries around the locus: cumulative[k] counts ends in bins first..first+k-1.
        part = matrix[first:first + n_bins + 2]
        shift = locus["start"] - 1 - first * bin_size  # 0 when the two sets of bins are aligned
        for track in locus["tracks"]:
            rows = [k for k, name in enumerate(groups) if name.split("|")[0] == track["name"]
                    and track["sample"] in ("All samples", name.split("|")[1])]
            cumulative = np.concatenate([[0], part[:, rows].sum(axis=1, dtype=np.int64).cumsum()])
            old = np.concatenate([[0], np.cumsum(track["counts"])])
            k = np.arange(len(old) - 1)  # the last locus bin may be partial, so it is left out
            low, high = cumulative[k], cumulative[np.minimum(k + (shift > 0), len(cumulative) - 1)]
            # old counts start `shift` bases into the first genome bin: one unknown constant in [0, first bin].
            least, most = (low - old[k]).max(), (high - old[k]).min()
            assert least <= most and most >= 0 and least <= cumulative[1], \
                f"{locus['gene']} {track['name']} {track['sample']} differs"
            checked += 1
    return checked


def main() -> None:
    directory, atac_path, out_path = (Path(arg) for arg in sys.argv[1:4])
    meta = json.loads((directory / "genome_tracks.json").read_text())
    atac = json.loads(atac_path.read_text())
    coverage = atac["coverage"]
    bin_size = int(np.ravel(meta["binSize"])[0])
    groups, contigs = meta["groups"], meta["contigs"]
    n_groups = len(groups)
    keys = np.memmap(directory / "genome_keys.bin", dtype="<i4", mode="r")
    counts = np.memmap(directory / "genome_counts.bin", dtype="<i4", mode="r")
    offsets = dict(zip([c["name"] for c in contigs], np.cumsum([0] + [c["nonzero"] for c in contigs]).tolist()))
    by_name = {c["name"]: c for c in contigs}
    assert len(keys) == len(counts) == sum(c["nonzero"] for c in contigs)

    def contig_counts(name: str) -> np.ndarray:
        contig, start = by_name[name], offsets[name]
        n_bins = (contig["length"] - 1) // bin_size + 1
        dense = np.zeros(n_bins * n_groups, dtype=np.uint32)
        key = keys[start:start + contig["nonzero"]]
        assert (np.diff(key) > 0).all(), f"{name}: bins are not sorted and unique"
        dense[key] = counts[start:start + contig["nonzero"]]
        return dense.reshape(n_bins, n_groups)

    assert bin_size == coverage["binSize"]
    assert groups == [f"{g['cellType']}|{g['sample']}" for g in coverage["groups"]]
    assert meta["cells"] == [g["cells"] for g in coverage["groups"]]
    expected = np.array([g["totalEnds"] for g in coverage["groups"]], dtype=np.int64)
    genes = table(directory / "genome_genes.tsv")
    exons = np.array([[int(r["start"]), int(r["end"])] for r in table(directory / "genome_exons.tsv")], dtype=np.int32)
    peaks = table(directory / "genome_peaks.tsv")
    exon_indptr = np.cumsum([0] + [int(gene["exons"]) for gene in genes])
    assert exon_indptr[-1] == len(exons)
    checked = check_loci(atac, groups, bin_size, contig_counts)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=out_path.parent, suffix=".h5", delete=False) as tmp:
        temporary = Path(tmp.name)
    try:
        totals = np.zeros(n_groups, dtype=np.int64)
        with h5py.File(temporary, "w") as handle:
            handle.attrs["bin_size"] = bin_size
            text = h5py.string_dtype()
            handle.create_dataset("groups", data=groups, dtype=text)
            handle.create_dataset("group_cells", data=meta["cells"])
            handle.create_dataset("group_total_ends", data=expected)
            table_group = handle.create_group("genes")
            for name in ("name", "type", "chr", "strand"):
                table_group.create_dataset(name, data=[gene[name] for gene in genes], dtype=text, compression="gzip")
            for name in ("start", "end"):
                table_group.create_dataset(name, data=np.array([int(gene[name]) for gene in genes], dtype=np.int32))
            table_group.create_dataset("exon_indptr", data=exon_indptr)
            table_group.create_dataset("exons", data=exons, compression="gzip", shuffle=True)
            for contig in contigs:
                matrix = contig_counts(contig["name"])
                totals += matrix.sum(axis=0, dtype=np.int64)
                group = handle.create_group(f"contigs/{contig['name']}")
                group.attrs["length"] = contig["length"]
                # Bins x groups; a page window touches a few chunks.
                group.create_dataset("counts", data=matrix.astype("u2") if matrix.max(initial=0) <= 65535 else matrix,
                                     chunks=(min(CHUNK_BINS, len(matrix)), n_groups),
                                     compression="gzip", compression_opts=6, shuffle=True)
                intervals = sorted((int(p["start"]), int(p["end"])) for p in peaks if p["chr"] == contig["name"])
                group.create_dataset("peaks", data=np.array(intervals, dtype=np.int32).reshape(-1, 2))
        assert np.array_equal(totals, expected), f"genome-wide fragment ends differ: {totals} vs {expected}"
        os.chmod(temporary, 0o600)
        os.replace(temporary, out_path)
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps({"genes": len(genes), "peaks": len(peaks), "tracks_checked": checked,
                      "total_ends": int(totals.sum()), "bytes": out_path.stat().st_size}))


if __name__ == "__main__":
    main()
