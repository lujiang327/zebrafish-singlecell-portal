from __future__ import annotations

import asyncio
import json
import os
import re
import threading
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path
from typing import Any

import anndata as ad
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from scipy import sparse
from pydantic import BaseModel
from uuid import UUID

try:
    from backend.datasets import DATASETS, DEFAULT_DATASET_ID, dataset_for, public_dataset
    from backend.visits import configured_store, reporter
except ModuleNotFoundError:
    from datasets import DATASETS, DEFAULT_DATASET_ID, dataset_for, public_dataset
    from visits import configured_store, reporter


ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data" / "processed"
H5AD_PATH = Path(os.getenv("H5AD_PATH", ROOT / "annotated_clustered_corrected_doubletRemoved_Zebrafishes.h5ad"))
EXPRESSION_CACHE_NAME = "expression.h5ad"
MULTIOME_DIR = ROOT / "data" / "public-multiome"
MULTIOME_EXPORTS = {
    "embedding": "neurog2-multiome-review.json",
    "atac": "neurog2-atac-review.json",
}
MULTIOME_FEATURES_NAME = "neurog2-features.h5"
MULTIOME_TRACKS_NAME = "neurog2-tracks.h5"

cors_origins = os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
allow_all_origins = cors_origins == ["*"]

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.visits = None
    stop = threading.Event()
    worker = None
    if os.getenv("VISIT_TRACKING_ENABLED", "true").lower() == "true":
        app.state.visits = configured_store()
        titles = {item.get("study_id", "zebrafish-singlecell"): item.get("study_title", "Zebrafish Single-Cell Portal") for item in DATASETS}
        titles["study-list"] = "Study list"
        worker = threading.Thread(target=reporter, args=(app.state.visits, stop, titles), daemon=True)
        worker.start()
    try:
        yield
    finally:
        stop.set()
        if worker:
            await asyncio.to_thread(worker.join, 15)


app = FastAPI(title="Zebrafish Single-Cell Portal API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=not allow_all_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _dataset_dir(dataset: str | None) -> Path:
    return DATA_DIR / dataset_for(dataset)["id"]


def _require_processed(dataset: str | None = None) -> None:
    data_dir = _dataset_dir(dataset)
    missing = [path.name for path in [data_dir / "study.json", data_dir / "cells.parquet", data_dir / "genes.json"] if not path.exists()]
    if missing:
        raise HTTPException(
            status_code=503,
            detail=f"Processed data missing: {', '.join(missing)}. Run `python backend/preprocess.py` first.",
        )


@lru_cache(maxsize=None)
def _study(dataset: str | None = None) -> dict[str, Any]:
    selected = dataset_for(dataset)
    _require_processed(selected["id"])
    payload = json.loads((_dataset_dir(selected["id"]) / "study.json").read_text(encoding="utf-8"))
    payload["study_id"] = selected.get("study_id", "zebrafish-singlecell")
    payload["title"] = selected.get("study_title", payload.get("title", "Single Cell Portal"))
    payload["default_color"] = selected.get("default_color")
    payload["default_cluster"] = selected.get("default_cluster")
    payload["expression_label"] = selected.get("expression_label")
    payload["expression_description"] = selected.get("expression_description")
    payload["default_dataset"] = DEFAULT_DATASET_ID
    payload["datasets"] = _datasets_summary()
    return payload


@lru_cache(maxsize=None)
def _cells(dataset: str | None = None) -> pd.DataFrame:
    selected = dataset_for(dataset)
    _require_processed(selected["id"])
    return pd.read_parquet(_dataset_dir(selected["id"]) / "cells.parquet")


@lru_cache(maxsize=None)
def _genes(dataset: str | None = None) -> list[str]:
    selected = dataset_for(dataset)
    _require_processed(selected["id"])
    return json.loads((_dataset_dir(selected["id"]) / "genes.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=None)
def _adata(dataset: str | None = None) -> ad.AnnData:
    selected = dataset_for(dataset)
    h5ad_path = Path(selected["h5ad"])
    if selected["id"] == DEFAULT_DATASET_ID and os.getenv("H5AD_PATH"):
        h5ad_path = H5AD_PATH
    if not h5ad_path.exists():
        raise HTTPException(status_code=503, detail=f"h5ad file not found: {h5ad_path}")
    return ad.read_h5ad(h5ad_path, backed="r")


@lru_cache(maxsize=None)
def _expression_adata(dataset: str | None = None) -> ad.AnnData:
    selected = dataset_for(dataset)
    cache_path = _dataset_dir(selected["id"]) / EXPRESSION_CACHE_NAME
    if cache_path.exists():
        cache = ad.read_h5ad(cache_path, backed="r")
        if cache.n_obs == len(_cells(selected["id"])):
            return cache
        cache.file.close()
    return _adata(selected["id"])


def _datasets_summary() -> list[dict[str, Any]]:
    summaries: list[dict[str, Any]] = []
    for dataset in DATASETS:
        public = public_dataset(dataset)
        study_path = _dataset_dir(dataset["id"]) / "study.json"
        if study_path.exists():
            payload = json.loads(study_path.read_text(encoding="utf-8"))
            public["n_cells"] = payload.get("n_cells")
            public["n_genes"] = payload.get("n_genes")
        summaries.append(public)
    return summaries


def _dense_vector(matrix: Any) -> np.ndarray:
    if sparse.issparse(matrix):
        matrix = matrix.toarray()
    return np.asarray(matrix).reshape(-1)


def _expression_var_names(adata: ad.AnnData) -> pd.Index:
    source = adata.raw if adata.raw is not None else adata
    return pd.Index(source.var_names.astype(str))


def _expression_values(adata: ad.AnnData, cell_indices: np.ndarray, gene_idx: int) -> np.ndarray:
    if getattr(adata.X, "format", None) == "csc":
        full_column = _dense_vector(adata.X[:, gene_idx])
        values = full_column[cell_indices]
    elif adata.raw is not None:
        values = _dense_vector(adata.raw.X[cell_indices, gene_idx])
    else:
        values = _dense_vector(adata[cell_indices, gene_idx].X)
    if _expression_source_name(adata) == "raw":
        values = np.clip(values, 0, None)
    return np.nan_to_num(values, nan=0.0, posinf=0.0, neginf=0.0).astype(float)


def _expression_source_name(adata: ad.AnnData) -> str:
    cached_source = adata.uns.get("expression_source")
    if cached_source:
        return str(cached_source)
    return "raw" if adata.raw is not None else "X"


def _values_filter(df: pd.DataFrame, column: str, values: list[str]) -> pd.Series:
    if not values:
        return pd.Series(True, index=df.index)
    if column not in df.columns:
        raise HTTPException(status_code=404, detail=f"Unknown metadata column: {column}")
    return df[column].astype(str).isin(values)


def _filtered_cells(
    sample: list[str],
    cluster: list[str],
    sample_column: str,
    cluster_column: str,
    filter_column: str | None = None,
    filter_value: list[str] | None = None,
    dataset: str | None = None,
) -> pd.DataFrame:
    df = _cells(dataset)
    mask = _values_filter(df, sample_column, sample) & _values_filter(df, cluster_column, cluster)
    if filter_column and filter_value:
        mask = mask & _values_filter(df, filter_column, filter_value)
    return df.loc[mask]


def _column_counts(df: pd.DataFrame, column: str) -> list[dict[str, Any]]:
    if column not in df.columns:
        return []
    counts = df[column].astype(str).replace({"": "Unannotated"}).value_counts()
    return [{"value": str(value), "count": int(count)} for value, count in counts.items()]


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


MULTIOME_FEATURE_KINDS = ("rna", "activity", "motif")


def _require_multiome_public() -> None:
    if os.getenv("MULTIOME_PUBLIC", "false") != "true":
        raise HTTPException(status_code=404, detail="Multiome export not available")


@lru_cache(maxsize=1)
def _multiome_features() -> dict[str, Any]:
    """Open the per-feature HDF5 export once and index feature names for each kind."""
    import h5py

    path = Path(os.getenv("MULTIOME_FEATURES_PATH", MULTIOME_DIR / MULTIOME_FEATURES_NAME))
    if not path.is_file():
        raise HTTPException(status_code=503, detail="Multiome feature data is not ready")
    handle = h5py.File(path, "r")
    kinds: dict[str, Any] = {}
    for kind in MULTIOME_FEATURE_KINDS:
        group = handle[kind]
        ids = [value.decode() if isinstance(value, bytes) else str(value) for value in group["ids"][()]]
        names = [value.decode() if isinstance(value, bytes) else str(value) for value in group["names"][()]]
        kinds[kind] = {
            "group": group,
            "ids": ids,
            "names": names,
            "lookup": {key.lower(): index for index, key in enumerate(ids)},
            "digits": int(group.attrs.get("digits", 4)),
        }
    return {"n_cells": int(handle.attrs["n_cells"]), "kinds": kinds}


def _multiome_kind(kind: str) -> dict[str, Any]:
    _require_multiome_public()
    if kind not in MULTIOME_FEATURE_KINDS:
        raise HTTPException(status_code=404, detail="Unknown feature kind")
    return _multiome_features()["kinds"][kind]


@app.get("/api/multiome/neurog2/features")
def neurog2_multiome_features(kind: str, q: str = "", limit: int = Query(20, ge=1, le=100)) -> dict[str, Any]:
    """Search feature names. Motifs match on JASPAR ID or transcription factor name."""
    entry = _multiome_kind(kind)
    query = q.strip().lower()
    ranked: list[tuple[int, int]] = []
    for index, (feature_id, name) in enumerate(zip(entry["ids"], entry["names"])):
        keys = (feature_id.lower(), name.lower())
        if not query:
            rank = 2
        elif query in keys:
            rank = 0
        elif any(key.startswith(query) for key in keys):
            rank = 1
        elif any(query in key for key in keys):
            rank = 2
        else:
            continue
        ranked.append((rank, len(name), name.lower(), index))
    ranked.sort()
    return {
        "kind": kind,
        "total": len(entry["ids"]),
        "features": [{"id": entry["ids"][index], "name": entry["names"][index]} for *_, index in ranked[:limit]],
    }


@app.get("/api/multiome/neurog2/feature/{kind}/{feature_id}")
def neurog2_multiome_feature(kind: str, feature_id: str) -> dict[str, Any]:
    """Return one feature's values for every exported cell, in export cell order."""
    entry = _multiome_kind(kind)
    index = entry["lookup"].get(feature_id.strip().lower())
    if index is None:
        raise HTTPException(status_code=404, detail=f"{feature_id} is not in the {kind} export")
    group = entry["group"]
    n_cells = _multiome_features()["n_cells"]
    if "indptr" in group:
        start, stop = (int(value) for value in group["indptr"][index:index + 2])
        values = np.zeros(n_cells, dtype=np.float32)
        values[group["indices"][start:stop]] = group["data"][start:stop]
    else:
        values = np.asarray(group["data"][index], dtype=np.float32)
    values = np.round(np.nan_to_num(values, nan=0.0, posinf=0.0, neginf=0.0).astype(float), entry["digits"])
    if entry["digits"] == 0:
        values = values.astype(int)
    return {"kind": kind, "id": entry["ids"][index], "name": entry["names"][index], "values": values.tolist()}


LOCUS_FLANK = 250_000  # exported window on either side of the requested gene or interval
LOCUS_VIEW_FLANK = 12_000  # default view on either side of a gene
LOCUS_MAX_INTERVAL = 2_000_000
LOCUS_INTERVAL = re.compile(r"([^:\s]+):(\d+)-(\d+)")


@lru_cache(maxsize=1)
def _multiome_tracks() -> dict[str, Any]:
    """Open the genome-wide coverage HDF5 once and index its genes."""
    import h5py

    path = Path(os.getenv("MULTIOME_TRACKS_PATH", MULTIOME_DIR / MULTIOME_TRACKS_NAME))
    if not path.is_file():
        raise HTTPException(status_code=503, detail="Multiome track data is not ready")
    handle = h5py.File(path, "r")
    genes = {name: handle["genes"][name].asstr()[()] for name in ("name", "type", "chr", "strand")}
    genes |= {name: handle["genes"][name][()] for name in ("start", "end", "exon_indptr", "exons")}
    lookup: dict[str, int] = {}
    for index, name in enumerate(genes["name"]):
        lookup.setdefault(name.lower(), index)
    tracks = []
    labels = [name.split("|") for name in handle["groups"].asstr()[()]]
    cells, totals = handle["group_cells"][()], handle["group_total_ends"][()]
    samples = list(dict.fromkeys(sample for _, sample in labels))
    for cell_type in dict.fromkeys(name for name, _ in labels):
        for sample in ["All samples", *samples]:
            rows = [k for k, label in enumerate(labels) if label[0] == cell_type and sample in ("All samples", label[1])]
            if rows:
                tracks.append({"rows": rows, "name": cell_type, "sample": sample,
                               "cells": int(cells[rows].sum()), "totalEnds": int(totals[rows].sum())})
    return {"handle": handle, "bin_size": int(handle.attrs["bin_size"]), "genes": genes, "lookup": lookup,
            "contigs": {name.lower(): name for name in handle["contigs"]}, "tracks": tracks}


def _rank_names(names: list[str], query: str, limit: int) -> list[str]:
    """Exact matches, then prefix matches, then substring matches; shorter names first."""
    ranked = sorted((0 if name.lower() == query else 1 if name.lower().startswith(query) else 2, len(name), name.lower(), name)
                    for name in names if query in name.lower())
    return [name for *_, name in ranked[:limit]]


@app.get("/api/multiome/neurog2/loci")
def neurog2_multiome_loci(q: str = "", limit: int = Query(20, ge=1, le=100)) -> dict[str, Any]:
    """Search the reference genes that have accessibility tracks."""
    _require_multiome_public()
    names = list({name: None for name in _multiome_tracks()["genes"]["name"]})
    return {"total": len(names), "genes": _rank_names(names, q.strip().lower(), limit)}


@app.get("/api/multiome/neurog2/locus/{region}")
def neurog2_multiome_locus(region: str) -> dict[str, Any]:
    """Return coverage, genes and peaks around one gene symbol or a chr:start-end interval (1-based, inclusive)."""
    _require_multiome_public()
    data = _multiome_tracks()
    genes, bin_size = data["genes"], data["bin_size"]
    region = region.strip()
    index = data["lookup"].get(region.lower())
    interval = LOCUS_INTERVAL.fullmatch(region.replace(",", ""))
    if index is not None:
        contig = genes["chr"][index]
        start, end = int(genes["start"][index]), int(genes["end"][index])
    elif interval:
        contig = data["contigs"].get(interval[1].lower())
        start, end = int(interval[2]), int(interval[3])
        if contig is None:
            raise HTTPException(status_code=404, detail=f"{interval[1]} is not in the reference genome")
        if start < 1 or start >= end or end > int(data["handle"]["contigs"][contig].attrs["length"]):
            raise HTTPException(status_code=422, detail=f"{region} is not a valid interval on {contig}")
        if end - start > LOCUS_MAX_INTERVAL:
            raise HTTPException(status_code=422, detail="Choose an interval of 2 Mb or less")
    else:
        raise HTTPException(status_code=404, detail=f"{region} is not a gene in the reference annotation")

    group = data["handle"]["contigs"][contig]
    length = int(group.attrs["length"])
    first = max(0, start - 1 - LOCUS_FLANK) // bin_size
    last = (min(length, end + LOCUS_FLANK) - 1) // bin_size
    window_start, window_end = first * bin_size + 1, min(length, (last + 1) * bin_size)
    counts = group["counts"][first:last + 1].astype(np.int64)
    peaks = group["peaks"][()]
    peaks = peaks[(peaks[:, 1] >= window_start) & (peaks[:, 0] <= window_end)]
    inside = np.flatnonzero((genes["chr"] == contig) & (genes["end"] >= window_start) & (genes["start"] <= window_end))

    def gene(k: int) -> dict[str, Any]:
        exons = genes["exons"][genes["exon_indptr"][k]:genes["exon_indptr"][k + 1]]
        return {"name": genes["name"][k], "type": genes["type"][k], "strand": genes["strand"][k],
                "start": int(genes["start"][k]), "end": int(genes["end"][k]), "exons": exons.tolist()}

    flank = LOCUS_VIEW_FLANK if index is not None else 0
    return {
        "gene": genes["name"][index] if index is not None else f"{contig}:{start}-{end}",
        "isGene": index is not None,
        "chromosome": contig, "start": window_start, "end": window_end,
        "view": [max(window_start, start - flank), min(window_end, end + flank)],
        "geneStart": start, "geneEnd": end,
        "genes": [gene(int(k)) for k in inside], "peaks": peaks.tolist(),
        "tracks": [{**{key: value for key, value in track.items() if key != "rows"},
                    "counts": counts[:, track["rows"]].sum(axis=1).tolist()} for track in data["tracks"]],
    }


@app.get("/api/multiome/neurog2/{export}")
def neurog2_multiome_export(export: str):
    filename = MULTIOME_EXPORTS.get(export)
    if os.getenv("MULTIOME_PUBLIC", "false") != "true" or filename is None:
        raise HTTPException(status_code=404, detail="Multiome export not available")
    path = MULTIOME_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=503, detail="Multiome data is not ready")
    return FileResponse(path, media_type="application/json")


class PageView(BaseModel):
    page: str
    visitor_id: UUID
    event_id: UUID


@app.post("/api/views", status_code=204)
def record_page_view(view: PageView):
    allowed = {item.get("study_id", "zebrafish-singlecell") for item in DATASETS} | {"study-list"}
    if view.page not in allowed:
        raise HTTPException(status_code=422, detail="Unknown study page")
    if app.state.visits is not None:
        app.state.visits.record(view.page, str(view.visitor_id), str(view.event_id))


@app.get("/api/study")
def study(dataset: str | None = None) -> dict[str, Any]:
    return _study(dataset)


@app.get("/api/genes")
def genes(q: str = "", limit: int = 25, dataset: str | None = None) -> dict[str, Any]:
    query = q.strip().lower()
    gene_names = _genes(dataset)
    if not query:
        return {"genes": gene_names[:limit]}

    starts = [gene for gene in gene_names if gene.lower().startswith(query)]
    contains = [gene for gene in gene_names if query in gene.lower() and gene not in starts]
    return {"genes": (starts + contains)[:limit]}


@app.get("/api/cells")
def cells(
    color: str | None = None,
    dataset: str | None = None,
    sample: list[str] = Query(default=[]),
    cluster: list[str] = Query(default=[]),
    filter_value: list[str] = Query(default=[]),
    filter_column: str | None = None,
    sample_column: str = "sample",
    cluster_column: str = "leiden",
) -> dict[str, Any]:
    df = _filtered_cells(sample, cluster, sample_column, cluster_column, filter_column, filter_value, dataset)
    columns = ["cell_id", "x", "y"]
    if color:
        if color not in df.columns:
            raise HTTPException(status_code=404, detail=f"Unknown metadata column: {color}")
        columns.append(color)
    for column in [sample_column, cluster_column]:
        if column in df.columns and column not in columns:
            columns.append(column)

    labels: list[dict[str, Any]] = []
    if cluster_column in df.columns:
        centroids = (
            df.assign(_cluster=df[cluster_column].astype(str))
            .groupby("_cluster", observed=True)
            .agg(x=("x", "median"), y=("y", "median"), count=("cell_id", "count"))
            .reset_index()
            .sort_values("_cluster", key=lambda s: s.map(lambda v: (not v.isdigit(), int(v) if v.isdigit() else v)))
        )
        labels = [
            {
                "cluster": str(row["_cluster"]),
                "x": float(row["x"]),
                "y": float(row["y"]),
                "count": int(row["count"]),
            }
            for _, row in centroids.iterrows()
        ]

    records = df[columns].replace({np.nan: None}).to_dict(orient="records")
    return {
        "cells": records,
        "color": color,
        "cluster_labels": labels,
        "filter_options": _column_counts(_cells(dataset), filter_column or color) if (filter_column or color) else [],
        "metrics": {
            "visible_cells": int(len(df)),
            "samples": _column_counts(df, sample_column),
            "clusters": _column_counts(df, cluster_column),
        },
    }


@app.get("/api/expression/{gene}")
def expression(
    gene: str,
    dataset: str | None = None,
    sample: list[str] = Query(default=[]),
    cluster: list[str] = Query(default=[]),
    filter_value: list[str] = Query(default=[]),
    filter_column: str | None = None,
    sample_column: str = "sample",
    cluster_column: str = "leiden",
) -> dict[str, Any]:
    adata = _expression_adata(dataset)
    var_names = _expression_var_names(adata)
    matches = np.where(var_names.str.lower() == gene.lower())[0]
    if len(matches) == 0:
        raise HTTPException(status_code=404, detail=f"Gene not found: {gene}")

    idx = int(matches[0])
    df = _filtered_cells(sample, cluster, sample_column, cluster_column, filter_column, filter_value, dataset)
    cell_indices = df.index.to_numpy()
    values = _expression_values(adata, cell_indices, idx)
    return {
        "gene": str(var_names[idx]),
        "min": float(values.min()) if values.size else 0.0,
        "max": float(values.max()) if values.size else 0.0,
        "mean": float(values.mean()) if values.size else 0.0,
        "pct_expressing": float((values > 0).mean() * 100) if values.size else 0.0,
        "values": values.astype(float).tolist(),
        "expression_source": _expression_source_name(adata),
    }


@app.get("/api/dotplot/{gene}")
def dotplot(
    gene: str,
    dataset: str | None = None,
    group_by: str = "leiden",
    sample: list[str] = Query(default=[]),
    cluster: list[str] = Query(default=[]),
    filter_value: list[str] = Query(default=[]),
    filter_column: str | None = None,
    sample_column: str = "sample",
    cluster_column: str = "leiden",
) -> dict[str, Any]:
    adata = _expression_adata(dataset)
    var_names = _expression_var_names(adata)
    matches = np.where(var_names.str.lower() == gene.lower())[0]
    if len(matches) == 0:
        raise HTTPException(status_code=404, detail=f"Gene not found: {gene}")

    df = _filtered_cells(sample, cluster, sample_column, cluster_column, filter_column, filter_value, dataset)
    if group_by not in df.columns:
        raise HTTPException(status_code=404, detail=f"Unknown metadata column: {group_by}")

    idx = int(matches[0])
    values = _expression_values(adata, df.index.to_numpy(), idx)

    summary = pd.DataFrame({"group": df[group_by].astype(str).to_numpy(), "expression": values})
    grouped = (
        summary.groupby("group", observed=True)
        .agg(
            mean_expression=("expression", "mean"),
            pct_expressing=("expression", lambda s: float((s > 0).mean() * 100)),
            count=("expression", "size"),
        )
        .reset_index()
    )
    grouped = grouped.sort_values("group", key=lambda s: s.map(lambda v: (not v.isdigit(), int(v) if v.isdigit() else v)))

    return {
        "gene": str(var_names[idx]),
        "group_by": group_by,
        "expression_source": _expression_source_name(adata),
        "points": [
            {
                "group": str(row["group"]),
                "mean_expression": float(row["mean_expression"]),
                "pct_expressing": float(row["pct_expressing"]),
                "count": int(row["count"]),
            }
            for _, row in grouped.iterrows()
        ],
    }


@app.get("/api/matrix")
def expression_matrix(
    genes: str,
    dataset: str | None = None,
    group_by: str = "leiden",
    sample: list[str] = Query(default=[]),
    cluster: list[str] = Query(default=[]),
    filter_value: list[str] = Query(default=[]),
    filter_column: str | None = None,
    sample_column: str = "sample",
    cluster_column: str = "leiden",
) -> dict[str, Any]:
    requested = [gene.strip() for gene in genes.split(",") if gene.strip()]
    if not requested:
        raise HTTPException(status_code=400, detail="At least one gene is required.")

    adata = _expression_adata(dataset)
    var_names = _expression_var_names(adata)
    lower_lookup = {name.lower(): i for i, name in enumerate(var_names)}
    gene_indices: list[tuple[str, int]] = []
    missing: list[str] = []
    for gene in requested:
        idx = lower_lookup.get(gene.lower())
        if idx is None:
            missing.append(gene)
        else:
            gene_indices.append((str(var_names[idx]), int(idx)))

    if not gene_indices:
        raise HTTPException(status_code=404, detail=f"No requested genes found: {', '.join(missing)}")

    df = _filtered_cells(sample, cluster, sample_column, cluster_column, filter_column, filter_value, dataset)
    if group_by not in df.columns:
        raise HTTPException(status_code=404, detail=f"Unknown metadata column: {group_by}")

    groups = df[group_by].astype(str).to_numpy()
    ordered_groups = sorted(pd.unique(groups), key=lambda v: (not str(v).isdigit(), int(v) if str(v).isdigit() else str(v)))
    cell_indices = df.index.to_numpy()
    rows: list[dict[str, Any]] = []

    for gene_name, gene_idx in gene_indices:
        values = _expression_values(adata, cell_indices, gene_idx)
        summary = pd.DataFrame({"group": groups, "expression": values})
        grouped = summary.groupby("group", observed=True).agg(
            mean_expression=("expression", "mean"),
            pct_expressing=("expression", lambda s: float((s > 0).mean() * 100)),
            count=("expression", "size"),
        )
        for group in ordered_groups:
            row = grouped.loc[group]
            rows.append(
                {
                    "gene": gene_name,
                    "group": str(group),
                    "mean_expression": float(row["mean_expression"]),
                    "pct_expressing": float(row["pct_expressing"]),
                    "count": int(row["count"]),
                }
            )

    return {
        "genes": [gene for gene, _ in gene_indices],
        "missing": missing,
        "group_by": group_by,
        "groups": [str(group) for group in ordered_groups],
        "expression_source": _expression_source_name(adata),
        "rows": rows,
    }


@app.get("/api/violin")
def violin_expression(
    genes: str,
    dataset: str | None = None,
    group_by: str = "leiden",
    sample: list[str] = Query(default=[]),
    cluster: list[str] = Query(default=[]),
    filter_value: list[str] = Query(default=[]),
    filter_column: str | None = None,
    sample_column: str = "sample",
    cluster_column: str = "leiden",
    max_points_per_group: int = Query(default=400, ge=50, le=1200),
) -> dict[str, Any]:
    requested = [gene.strip() for gene in genes.split(",") if gene.strip()]
    if not requested:
        raise HTTPException(status_code=400, detail="At least one gene is required.")

    adata = _expression_adata(dataset)
    var_names = _expression_var_names(adata)
    lower_lookup = {name.lower(): i for i, name in enumerate(var_names)}
    gene_indices: list[tuple[str, int]] = []
    missing: list[str] = []
    for gene in requested:
        idx = lower_lookup.get(gene.lower())
        if idx is None:
            missing.append(gene)
        else:
            gene_indices.append((str(var_names[idx]), int(idx)))

    if not gene_indices:
        raise HTTPException(status_code=404, detail=f"No requested genes found: {', '.join(missing)}")

    df = _filtered_cells(sample, cluster, sample_column, cluster_column, filter_column, filter_value, dataset)
    if group_by not in df.columns:
        raise HTTPException(status_code=404, detail=f"Unknown metadata column: {group_by}")

    groups = df[group_by].astype(str).to_numpy()
    ordered_groups = sorted(pd.unique(groups), key=lambda v: (not str(v).isdigit(), int(v) if str(v).isdigit() else str(v)))
    cell_indices = df.index.to_numpy()
    rng = np.random.default_rng(7)
    rows: list[dict[str, Any]] = []

    for gene_name, gene_idx in gene_indices:
        values = _expression_values(adata, cell_indices, gene_idx)
        for group in ordered_groups:
            group_mask = groups == group
            group_values = values[group_mask]
            count = int(group_values.size)
            if count > max_points_per_group:
                selected = rng.choice(count, size=max_points_per_group, replace=False)
                sampled = group_values[selected]
            else:
                sampled = group_values
            rows.append(
                {
                    "gene": gene_name,
                    "group": str(group),
                    "values": sampled.astype(float).tolist(),
                    "count": count,
                    "sampled_count": int(sampled.size),
                    "mean_expression": float(group_values.mean()) if count else 0.0,
                    "pct_expressing": float((group_values > 0).mean() * 100) if count else 0.0,
                }
            )

    return {
        "genes": [gene for gene, _ in gene_indices],
        "missing": missing,
        "group_by": group_by,
        "groups": [str(group) for group in ordered_groups],
        "max_points_per_group": max_points_per_group,
        "expression_source": _expression_source_name(adata),
        "rows": rows,
    }
