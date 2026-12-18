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
BUILD = ROOT / "scripts" / "neurog2-multiome" / "build_genome_tracks_h5.py"
GROUPS = ["MG|Control", "MG|Neurog2_9SA", "Rod|Control"]
LENGTHS = {"chr1": 1_000_050, "chr2": 3_000_000}


class MultiomeTrackTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.base = base = Path(cls.tmp.name)
        rng = np.random.default_rng(1)
        # Per-base counts, so tracks can be recomputed for bins at any offset.
        cls.bases = {name: (rng.random((length, 3)) < 0.004).astype(np.int64) for name, length in LENGTHS.items()}
        keys, counts, contigs = [], [], []
        for name, length in LENGTHS.items():
            flat = cls.binned(name, 1, length).reshape(-1)
            nonzero = np.flatnonzero(flat)
            keys.append(nonzero), counts.append(flat[nonzero])
            contigs.append({"name": name, "length": length, "nonzero": len(nonzero)})
        np.concatenate(keys).astype("<i4").tofile(base / "genome_keys.bin")
        np.concatenate(counts).astype("<i4").tofile(base / "genome_counts.bin")
        (base / "genome_tracks.json").write_text(json.dumps(
            {"binSize": [100], "groups": GROUPS, "cells": [5, 6, 7], "contigs": contigs}))
        (base / "genome_genes.tsv").write_text(
            "name\ttype\tchr\tstrand\tstart\tend\texons\n"
            "Edge1\tprotein_coding\tchr1\t+\t501\t2500\t2\n"
            "Hes5\tprotein_coding\tchr2\t-\t1500033\t1501500\t1\n"
            "Hes5os\tlncRNA\tchr2\t+\t1600000\t1600900\t1\n"
            "Far\tlncRNA\tchr2\t+\t2900000\t2900900\t1\n")
        (base / "genome_exons.tsv").write_text(
            "start\tend\n501\t700\n2000\t2500\n1500033\t1501500\n1600000\t1600900\n2900000\t2900900\n")
        (base / "genome_peaks.tsv").write_text("chr\tstart\tend\nchr2\t1500000\t1500500\nchr2\t100\t600\n")
        cls.totals = sum(bases.sum(axis=0) for bases in cls.bases.values())
        start, end = 1_400_033, 1_500_000  # bins offset from the genome bins
        old = cls.binned("chr2", start, end)
        cls.atac = {"coverage": {"binSize": 100, "groups": [
            {"cellType": g.split("|")[0], "sample": g.split("|")[1], "cells": c, "totalEnds": int(t)}
            for g, c, t in zip(GROUPS, [5, 6, 7], cls.totals)]},
            "loci": [{"gene": "Old", "chromosome": "chr2", "start": start, "end": end, "tracks": [
                {"name": "MG", "sample": "All samples", "counts": old[:, :2].sum(axis=1).tolist()},
                {"name": "Rod", "sample": "Control", "counts": old[:, 2].tolist()}]}]}
        cls.h5 = base / "neurog2-tracks.h5"
        result = cls.build(cls.atac, cls.h5)
        assert result.returncode == 0, result.stderr

    @classmethod
    def binned(cls, name, start, end):
        part = cls.bases[name][start - 1:end]
        return np.add.reduceat(part, np.arange(0, len(part), 100), axis=0)

    @classmethod
    def build(cls, atac, out):
        path = cls.base / "atac.json"
        path.write_text(json.dumps(atac))
        return subprocess.run([sys.executable, str(BUILD), str(cls.base), str(path), str(out)], capture_output=True, text=True)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        from fastapi.testclient import TestClient
        from backend import main

        main._multiome_tracks.cache_clear()
        self.addCleanup(main._multiome_tracks.cache_clear)
        env = patch.dict(os.environ, {"MULTIOME_PUBLIC": "true", "MULTIOME_TRACKS_PATH": str(self.h5),
                                      "VISIT_TRACKING_ENABLED": "false"})
        env.start()
        self.addCleanup(env.stop)
        self.client = TestClient(main.app)

    def locus(self, region):
        return self.client.get(f"/api/multiome/neurog2/locus/{region}")

    def test_gene_window_matches_source_counts(self):
        body = self.locus("hes5").json()
        self.assertEqual((body["gene"], body["isGene"], body["chromosome"]), ("Hes5", True, "chr2"))
        self.assertEqual(body["view"], [1_488_033, 1_513_500])
        self.assertLessEqual(body["start"], 1_500_033 - 250_000)
        self.assertGreaterEqual(body["end"], 1_501_500 + 250_000)
        self.assertEqual([gene["name"] for gene in body["genes"]], ["Hes5", "Hes5os"])
        self.assertEqual(body["genes"][0]["exons"], [[1_500_033, 1_501_500]])
        self.assertEqual(body["peaks"], [[1_500_000, 1_500_500]])
        expected = self.binned("chr2", body["start"], body["end"])
        tracks = {(track["name"], track["sample"]): track for track in body["tracks"]}
        self.assertEqual(set(tracks), {("MG", "All samples"), ("MG", "Control"), ("MG", "Neurog2_9SA"),
                                       ("Rod", "All samples"), ("Rod", "Control")})
        pooled = tracks["MG", "All samples"]
        self.assertEqual(pooled["counts"], expected[:, :2].sum(axis=1).tolist())
        self.assertEqual((pooled["cells"], pooled["totalEnds"]), (11, int(self.totals[:2].sum())))
        self.assertEqual(tracks["Rod", "Control"]["counts"], expected[:, 2].tolist())

    def test_windows_stop_at_contig_ends(self):
        body = self.locus("Edge1").json()
        self.assertEqual((body["start"], body["view"][0]), (1, 1))
        self.assertEqual(body["genes"][0]["exons"], [[501, 700], [2000, 2500]])
        body = self.locus("chr1:900000-1000050").json()
        self.assertEqual(body["end"], 1_000_050)
        self.assertFalse(body["isGene"])
        self.assertEqual(body["genes"], [])
        self.assertEqual(body["tracks"][0]["counts"], self.binned("chr1", body["start"], body["end"])[:, :2].sum(axis=1).tolist())

    def test_search_and_rejected_regions(self):
        search = lambda q: self.client.get(f"/api/multiome/neurog2/loci?q={q}").json()["genes"]
        self.assertEqual(search("hes5"), ["Hes5", "Hes5os"])
        for region, status in (("Nope", 404), ("chr9:1-200", 404), ("chr1:500-100", 422), ("chr1:1-9000000", 422),
                               ("chr2:1-2500000", 422)):
            self.assertEqual(self.locus(region).status_code, status, region)
        with patch.dict(os.environ, {"MULTIOME_PUBLIC": "false"}):
            self.assertEqual(self.locus("Hes5").status_code, 404)

    def test_build_rejects_counts_that_differ(self):
        for change in ("locus", "total"):
            atac = json.loads(json.dumps(self.atac))
            if change == "locus":
                counts = atac["loci"][0]["tracks"][0]["counts"]
                counts[500] += 5
            else:
                atac["coverage"]["groups"][0]["totalEnds"] += 1
            out = self.base / f"bad-{change}.h5"
            result = self.build(atac, out)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("differ", result.stderr)
            self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()
