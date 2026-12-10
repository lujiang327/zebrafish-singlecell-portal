"""Build neurog2-features.h5 from the binaries written by export_features.R.

Usage: python build_features_h5.py <export_dir> <embedding_json> <atac_json> <out_h5>

Cells follow the portal export order (Cell 1..N). Before writing, every gene, activity row and motif
already bundled in the two JSON exports is compared against the new matrices, which confirms the
cell order and the gene activity method match. It also adds TF names for the bundled motifs to the embedding
JSON (features.motifNames), so the page can search them by name without the feature file.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

import h5py
import numpy as np


def read(directory: Path, name: str, dtype: str) -> np.ndarray:
    return np.fromfile(directory / name, dtype=np.dtype(dtype).newbyteorder("<"))


def lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines()


def sparse_kind(directory: Path, prefix: str, n_cells: int) -> dict[str, np.ndarray | list[str]]:
    indptr = read(directory, f"{prefix}_indptr.bin", "i4").astype(np.int64)
    indices = read(directory, f"{prefix}_indices.bin", "i4")
    data = read(directory, f"{prefix}_data.bin", "f4")
    names = lines(directory / f"{prefix}_names.txt")
    assert len(indptr) == len(names) + 1 and indptr[-1] == len(indices) == len(data), prefix
    assert indices.min(initial=0) >= 0 and indices.max(initial=0) < n_cells, prefix
    return {"names": names, "indptr": indptr, "indices": indices, "data": data}


def column(kind: dict, name: str, n_cells: int) -> np.ndarray:
    index = kind["names"].index(name)
    start, stop = kind["indptr"][index], kind["indptr"][index + 1]
    values = np.zeros(n_cells, dtype=np.float32)
    values[kind["indices"][start:stop]] = kind["data"][start:stop]
    return values


def main() -> None:
    directory, embedding_path, atac_path, out_path = (Path(arg) for arg in sys.argv[1:5])
    embedding = json.loads(embedding_path.read_text())
    atac = json.loads(atac_path.read_text())
    cells = embedding["cells"]
    n_cells = len(cells)
    assert [cell["id"] for cell in cells] == [f"Cell {k + 1}" for k in range(n_cells)]
    assert atac["cells"] == [cell["id"] for cell in cells]

    rna = sparse_kind(directory, "rna", n_cells)
    activity = sparse_kind(directory, "activity", n_cells)
    motif_ids = lines(directory / "motif_ids.txt")
    motif_names = lines(directory / "motif_names.txt")
    motif = read(directory, "motif_data.bin", "f4").reshape(len(motif_ids), n_cells)
    assert len(motif_names) == len(motif_ids)

    # Cross-check against the values already in the portal exports.
    for index, gene in enumerate(embedding["features"]["rna"]):
        expected = np.array([cell["rna"][index] for cell in cells])
        assert np.allclose(column(rna, gene, n_cells), expected, atol=1e-5), f"RNA {gene} differs"
    for index, motif_id in enumerate(embedding["features"]["motif"]):
        expected = np.array([cell["motif"][index] for cell in cells])
        assert np.allclose(motif[motif_ids.index(motif_id)], expected, atol=1e-5), f"motif {motif_id} differs"
    for row in atac["activity"]:
        assert np.array_equal(column(activity, row["gene"], n_cells), np.array(row["values"], dtype=np.float32)), \
            f"activity {row['gene']} differs"
    assert np.allclose(activity["data"], np.round(activity["data"])), "activity counts are not integers"

    def write_sparse(handle: h5py.File, kind: str, values: dict, data_dtype: str, digits: int) -> None:
        group = handle.create_group(kind)
        group.attrs["digits"] = digits
        group.create_dataset("ids", data=values["names"], dtype=h5py.string_dtype())
        group.create_dataset("names", data=values["names"], dtype=h5py.string_dtype())
        group.create_dataset("indptr", data=values["indptr"])
        for name, array in (("indices", values["indices"]), ("data", values["data"].astype(data_dtype))):
            group.create_dataset(name, data=array, chunks=(min(len(array), 65536),) if len(array) else None,
                                 compression="gzip", compression_opts=4, shuffle=True)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=out_path.parent, suffix=".h5", delete=False) as tmp:
        temporary = Path(tmp.name)
    try:
        with h5py.File(temporary, "w") as handle:
            handle.attrs["n_cells"] = n_cells
            handle.attrs["cell_order"] = "Cell 1..N of the portal embedding export"
            write_sparse(handle, "rna", rna, "f4", 4)
            max_count = float(activity["data"].max(initial=0))
            write_sparse(handle, "activity", activity, "u2" if max_count <= 65535 else "u4", 0)
            group = handle.create_group("motif")
            group.attrs["digits"] = 4
            group.create_dataset("ids", data=motif_ids, dtype=h5py.string_dtype())
            group.create_dataset("names", data=[name or motif_id for name, motif_id in zip(motif_names, motif_ids)],
                                 dtype=h5py.string_dtype())
            group.create_dataset("data", data=motif, chunks=(1, n_cells), compression="gzip", compression_opts=4)
        os.chmod(temporary, 0o600)
        os.replace(temporary, out_path)
    finally:
        temporary.unlink(missing_ok=True)
    names_by_id = dict(zip(motif_ids, motif_names))
    bundled_names = [names_by_id[motif_id] or motif_id for motif_id in embedding["features"]["motif"]]
    if embedding["features"].get("motifNames") != bundled_names:
        embedding["features"]["motifNames"] = bundled_names
        with tempfile.NamedTemporaryFile("w", dir=embedding_path.parent, suffix=".json", delete=False) as tmp:
            json.dump(embedding, tmp, separators=(",", ":"))
        os.chmod(tmp.name, embedding_path.stat().st_mode & 0o777)
        os.replace(tmp.name, embedding_path)

    print(json.dumps({
        "cells": n_cells, "rna": len(rna["names"]), "activity": len(activity["names"]), "motif": len(motif_ids),
        "named_motifs": sum(bool(name) for name in motif_names), "bytes": out_path.stat().st_size,
    }))


if __name__ == "__main__":
    main()
