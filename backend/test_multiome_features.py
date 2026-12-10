import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "scripts" / "neurog2-multiome" / "build_features_h5.py"


def write(directory: Path, name: str, array: np.ndarray, dtype: str) -> None:
    array.astype(np.dtype(dtype).newbyteorder("<")).tofile(directory / name)


def write_sparse(directory: Path, prefix: str, matrix: np.ndarray, names: list[str]) -> None:
    """matrix: features x cells, written as per-feature slices like export_features.R."""
    indptr, indices, data = [0], [], []
    for row in matrix:
        nonzero = np.flatnonzero(row)
        indices.extend(nonzero)
        data.extend(row[nonzero])
        indptr.append(len(indices))
    write(directory, f"{prefix}_indptr.bin", np.array(indptr), "i4")
    write(directory, f"{prefix}_indices.bin", np.array(indices), "i4")
    write(directory, f"{prefix}_data.bin", np.array(data), "f4")
    (directory / f"{prefix}_names.txt").write_text("\n".join(names) + "\n")


class MultiomeFeatureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        base = Path(cls.tmp.name)
        export = base / "export"
        export.mkdir()
        rng = np.random.default_rng(0)
        n_cells = 6
        cls.rna = np.round(rng.random((3, n_cells)) * (rng.random((3, n_cells)) > 0.5), 4).astype(np.float32)
        cls.activity = rng.integers(0, 4, (3, n_cells)).astype(np.float32)
        cls.motif = np.round(rng.normal(size=(2, n_cells)), 4).astype(np.float32)
        genes = ["Ascl1", "Pax6", "Sox9"]
        write_sparse(export, "rna", cls.rna, genes)
        write_sparse(export, "activity", cls.activity, genes)
        write(export, "motif_data.bin", cls.motif.reshape(-1), "f4")
        (export / "motif_ids.txt").write_text("MA0001.1\nMA0002.1\n")
        (export / "motif_names.txt").write_text("NEUROG2\n\n")
        cells = [{"id": f"Cell {k + 1}", "rna": [float(cls.rna[0, k])], "motif": [float(cls.motif[0, k])]} for k in range(n_cells)]
        (base / "embedding.json").write_text(json.dumps({"features": {"rna": ["Ascl1"], "motif": ["MA0001.1"]}, "cells": cells}))
        (base / "atac.json").write_text(json.dumps({
            "cells": [cell["id"] for cell in cells],
            "activity": [{"gene": "Ascl1", "values": cls.activity[0].astype(int).tolist()}],
        }))
        cls.h5 = base / "neurog2-features.h5"
        subprocess.run([sys.executable, str(BUILD), str(export), str(base / "embedding.json"), str(base / "atac.json"), str(cls.h5)],
                       check=True, capture_output=True)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        from fastapi.testclient import TestClient
        from backend import main

        main._multiome_features.cache_clear()
        self.addCleanup(main._multiome_features.cache_clear)
        env = patch.dict(os.environ, {"MULTIOME_PUBLIC": "true", "MULTIOME_FEATURES_PATH": str(self.h5),
                                      "VISIT_TRACKING_ENABLED": "false"})
        env.start()
        self.addCleanup(env.stop)
        self.client = TestClient(main.app)

    def test_feature_values_match_export_in_cell_order(self):
        body = self.client.get("/api/multiome/neurog2/feature/rna/pax6").json()
        self.assertEqual(body["id"], "Pax6")
        np.testing.assert_allclose(body["values"], self.rna[1], atol=1e-4)
        body = self.client.get("/api/multiome/neurog2/feature/activity/Sox9").json()
        self.assertEqual(body["values"], self.activity[2].astype(int).tolist())
        body = self.client.get("/api/multiome/neurog2/feature/motif/MA0001.1").json()
        self.assertEqual(body["name"], "NEUROG2")
        np.testing.assert_allclose(body["values"], self.motif[0], atol=1e-4)

    def test_search_matches_motif_name_or_id(self):
        search = lambda kind, q: [f["id"] for f in self.client.get(f"/api/multiome/neurog2/features?kind={kind}&q={q}").json()["features"]]
        self.assertEqual(search("motif", "neurog"), ["MA0001.1"])
        self.assertEqual(search("motif", "MA0002"), ["MA0002.1"])
        self.assertEqual(self.client.get("/api/multiome/neurog2/feature/motif/MA0002.1").json()["name"], "MA0002.1")
        self.assertEqual(search("rna", "s"), ["Sox9", "Ascl1"])

    def test_unknown_feature_and_private_mode(self):
        self.assertEqual(self.client.get("/api/multiome/neurog2/feature/rna/Nope").status_code, 404)
        self.assertEqual(self.client.get("/api/multiome/neurog2/features?kind=peaks").status_code, 404)
        with patch.dict(os.environ, {"MULTIOME_PUBLIC": "false"}):
            self.assertEqual(self.client.get("/api/multiome/neurog2/feature/rna/Pax6").status_code, 404)


if __name__ == "__main__":
    unittest.main()
