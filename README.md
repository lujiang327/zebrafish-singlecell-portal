# Retinal Single-Cell Portal

A multi-study web portal for interactively exploring zebrafish and mouse retinal single-cell `.h5ad` datasets.

The scaffold has two parts:

- `backend/`: FastAPI service for study metadata, cell coordinates, annotations, gene lookup, and expression summaries.
- `frontend/`: React/Vite app with an interactive WebGL UMAP scatter plot.

## Data

The current source datasets are expected at:

```text
annotated_clustered_corrected_doubletRemoved_Zebrafishes.h5ad
AC_subtypes_reproduced.h5ad
bc_9_sample_guca1b_gt2_mikiko_no_contam_26_28.h5ad
corrected_RGC_annotated_clustered_corrected_doubletRemoved_Zebrafishes.h5ad
neurog2_web_visualization.h5ad
```

Large `.h5ad` files are ignored by git in this scaffold.

## Setup

Create and activate the conda environment:

```bash
conda env create -f environment.yml
conda activate zebrafish-singlecell-portal
```

If you prefer `venv`, use Python 3.11 or newer:

```bash
python3.11 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
```

Avoid using macOS system Python 3.9 for this project; newer `anndata` and scientific Python packages are easiest to install with Python 3.11.

Install frontend dependencies:

```bash
cd frontend
npm install
cd ..
```

## Preprocess the h5ad

Run this once before starting the API:

```bash
conda activate zebrafish-singlecell-portal
python backend/preprocess.py --all --expression-cache
```

This writes:

```text
data/processed/study.json
data/processed/full-cell-types/{study.json,cells.parquet,genes.json,expression.h5ad}
data/processed/ac-subtypes/{study.json,cells.parquet,genes.json,expression.h5ad}
data/processed/bc-subtypes/{study.json,cells.parquet,genes.json,expression.h5ad}
data/processed/rgc-subtypes/{study.json,cells.parquet,genes.json,expression.h5ad}
data/processed/neurog2-reprogramming/{study.json,cells.parquet,genes.json,expression.h5ad}
```

Each `expression.h5ad` stores the plot expression matrix in CSC format so the API can read one gene across all cells efficiently. Building these files can require several gigabytes of temporary memory and disk. Existing caches are reused when the source file size and modification time are unchanged; add `--force-expression-cache` to rebuild them.

The preprocessing script chooses the first available embedding from this order:

```text
X_umap, X_tsne, X_pca, otherwise the first adata.obsm key
```

## Run Locally

Start the backend:

```bash
conda activate zebrafish-singlecell-portal
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

Start the frontend in another terminal:

```bash
cd frontend
npm run dev
```

Open:

```text
http://127.0.0.1:5173
```

### Local Neurog2 Multiome Review

Start Vite from `frontend/` with the two local review exports:

```bash
MULTIOME_PREVIEW_JSON=/private/tmp/neurog2-multiome-review.json \
MULTIOME_ATAC_JSON=/private/tmp/neurog2-atac-review.json \
npm run dev
```

Open `http://127.0.0.1:5173/preview/neurog2-multiome`. The second export supplies gene activity and precomputed locus coverage. Both files stay outside the repository. Serve this preview on loopback for local review.

Gene and motif search loads one feature at a time from the backend. To search every gene and motif locally, start the backend with the feature file:

```bash
MULTIOME_PUBLIC=true MULTIOME_FEATURES_PATH=/private/tmp/neurog2-features.h5 \
uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Without the feature file, search covers only the eight genes and eight motifs bundled in the JSON exports.

### Build The Neurog2 Feature File

`neurog2-features.h5` holds SCT RNA and ATAC gene activity for every gene and chromVAR scores and TF names for every motif. Cells follow the portal export order and no barcodes are stored. Gene activity counts fragments over the gene body plus 2 kb upstream, as in the bundled export.

Run the export on a Great Lakes compute node. It writes binaries to `~/neurog2-portal-export`:

```bash
ssh greatlakes 'srun --account=thahoang0 --partition=standard --time=03:00:00 --mem=64G --cpus-per-task=4 \
  /nfs/turbo/umms-thahoang/sherine/miniconda/envs/seurat5/bin/Rscript --vanilla -' \
  < scripts/neurog2-multiome/export_features.R
rsync -avP greatlakes:neurog2-portal-export/ /private/tmp/neurog2-portal-export/
```

Build the HDF5 file. The script stops if any bundled gene, motif or activity row differs from the new export:

```bash
python scripts/neurog2-multiome/build_features_h5.py /private/tmp/neurog2-portal-export \
  /private/tmp/neurog2-multiome-review.json /private/tmp/neurog2-atac-review.json \
  /private/tmp/neurog2-features.h5
```

### Build The Neurog2 Locus Windows

The accessibility tracks cover each exported gene plus 250 kb on either side, so the browser can pan to nearby regions and draw neighbouring genes and peaks. Export the wide windows on a Great Lakes compute node (set `FLANK` to change the 250 kb flank), copy them back, and merge them into the ATAC export:

```bash
ssh greatlakes 'srun --account=thahoang0 --partition=standard --time=01:00:00 --mem=48G --cpus-per-task=2 \
  /nfs/turbo/umms-thahoang/sherine/miniconda/envs/seurat5/bin/Rscript --vanilla -' \
  < scripts/neurog2-multiome/export_locus_windows.R
rsync -avP greatlakes:neurog2-portal-export/locus_windows.json /private/tmp/neurog2-portal-export/
python scripts/neurog2-multiome/build_locus_windows.py /private/tmp/neurog2-portal-export/locus_windows.json \
  /private/tmp/neurog2-atac-review.json
```

The merge stops unless every existing track, recomputed from the new counts over its old window, matches the current values. The old window stays as each gene's default view.

### Enable Neurog2 Multiome In Production

The Accessibility tracks view uses 100 bp bins counted from the verified study ATAC fragments for all 17,278 eligible cells. CPM is the bin's fragment-end count per million genome-wide ends for the selected sample and cell type. Pooled tracks combine raw counts and denominators before normalizing. The reference is mouse mm10 (GRCm38) with the study's mScarlet3 sequence. The exported peak intervals and exon models use 1-based inclusive coordinates. The browser requires the fragment-based export and rejects the obsolete BigWig summary, which repeated coverage arrays across loci.

The public Multiome page is opt-in. Review both JSON exports and the feature file for public release first. They contain per-cell measurements and sample labels, plus aggregate locus coverage. The source RDS and ATAC fragment files are only needed to prepare the exports.

Create the upload directory on the Linux host:

```bash
ssh lujiang@kec-ap-ps1a.med.umich.edu \
  'mkdir -p /app/websites/zebrafish-singlecell-portal/data/public-multiome'
```

Upload the reviewed exports from the Mac:

```bash
rsync -avP --chmod=Fu=rw,Fgo=r \
  /private/tmp/neurog2-multiome-review.json \
  /private/tmp/neurog2-atac-review.json \
  /private/tmp/neurog2-features.h5 \
  lujiang@kec-ap-ps1a.med.umich.edu:/app/websites/zebrafish-singlecell-portal/data/public-multiome/
```

After pushing the code changes, pull them on the Linux host and set `MULTIOME_PUBLIC=true` in the existing server `.env`. Rebuild both images:

```bash
cd /app/websites/zebrafish-singlecell-portal
git pull --ff-only
docker compose up -d --build
docker compose ps
```

Open `/study/neurog2-retinal-reprogramming/multiome` on the deployed site and verify RNA and ATAC, Accessibility tracks, and Motif activity. The study header links to this page. RNA preprocessing is unnecessary if the existing processed datasets are ready. To disable public access, set `MULTIOME_PUBLIC=false` and run `docker compose up -d --build` again.

## Share on Local Network

To let colleagues on the same Wi-Fi or LAN view the portal from your Mac, find your local IP address:

```bash
ifconfig | grep "inet " | grep -v 127.0.0.1
```

Then start the backend so it accepts browser requests from the local network:

```bash
conda activate zebrafish-singlecell-portal
CORS_ORIGINS="*" uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

Start the frontend in another terminal:

```bash
conda activate zebrafish-singlecell-portal
cd frontend
npm run dev:lan -- --port 5173
```

Your colleagues can open:

```text
http://YOUR_LOCAL_IP:5173
```

For example, if your Mac's local IP is `192.168.1.24`, they open:

```text
http://192.168.1.24:5173
```

Keep both terminal windows running while colleagues use the site. If macOS asks whether to allow incoming network connections for Python or Node, choose allow.


## Production Deployment With Docker

This project includes a Docker Compose setup for production deployment on Linux servers such as RHEL 8.10. The production layout is:

```text
frontend container: Nginx serves the built React app and proxies /api
backend container: FastAPI serves data and expression endpoints
host-mounted data: large .h5ad files plus generated data/processed files
```

The large `.h5ad` files are intentionally not copied into Docker images. Keep them on the server and mount them into the backend container.

Quick start on the server:

```bash
cp .env.example .env
mkdir -p data/processed
docker compose build
docker compose --profile tools run --rm preprocess
docker compose up -d
```

By default, the site is published on:

```text
http://SERVER_IP:8080
```

### Redeploy After `git pull`

From the project root on the Linux server, run:

```bash
git pull --ff-only
./deploy/redeploy.sh --no-pull
```

For code-only changes, `docker compose build --pull && docker compose up -d` is enough. Keep `--pull`: the frontend image follows the stable `nginx:1.30-alpine` branch, and pulling is how it picks up nginx security patches. Check the running version with `docker compose exec frontend nginx -v`.

The redeployment script pulls fresh base images, rebuilds the frontend and backend images, backs up the current processed data, stops the existing containers, preprocesses every registered dataset, starts the complete Docker Compose stack, and verifies the health endpoint.

If the script is not executable, run this once:

```bash
chmod +x deploy/redeploy.sh
```

Alternatively, let the script perform the Git pull as part of the deployment:

```bash
./deploy/redeploy.sh
```

Set `PORT=80` in `.env` if you want to serve on normal HTTP port 80. See [deploy/README-rhel.md](deploy/README-rhel.md) for RHEL 8.10 prerequisites, firewall commands, SELinux notes, and update instructions.

## Daily Website Views And Notifications

The portal records page views and daily unique browser visitors for the study list and each study. Opening or reloading a page counts as a view; changing genes, filters, datasets, or plot tabs within that study does not add another view. Website visitors are deduplicated across study pages for each day. A browser ID stored in local storage estimates visitors, not individual people; clearing browser storage or using another device counts as a new visitor. Browsers blocking JavaScript or tracking requests are not counted.

Counts are stored in SQLite in the Docker `analytics` volume, independent of processed single-cell data. The analytics database stores daily hashed browser IDs and optional city/country labels. Records are retained for 90 days. Normal redeployment preserves the volume; `docker compose down -v` deletes the analytics history.

To enable approximate visitor locations, download the monthly MMDB release from [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite). Extract the file as `data/geoip/DB-IP-City-Lite.mmdb` on the server and make it readable by the backend container. Compose mounts the directory read-only. Run `docker compose up -d --build` to apply the update. Restart the backend after replacing the database with a newer copy. Existing MaxMind users can set `VISIT_GEOIP_FILENAME=GeoLite2-City.mmdb` in the server's `.env`.

The default database uses [IP Geolocation by DB-IP](https://db-ip.com) under CC BY 4.0. Lookups run on the server. The daily summary shows approximate locations such as `Ann Arbor, US - 3`, using the first resolved location for each browser that day. Country-only results appear when city data is missing. Raw IPs stay out of analytics reports and ntfy notifications. Ordinary web server access logs may still contain IP addresses. Visits still count when the database or location is unavailable, and older visits have no location data.

The standard Compose setup uses the address supplied by its bundled Nginx proxy. If a university reverse proxy sits in front of it, configure Nginx to recover the real client IP from that proxy's trusted addresses. Otherwise the lookup may reflect the proxy's location.

Production defaults send a summary to `https://ntfy.sh/lutest` shortly after midnight in `America/Detroit` for the **previous day**, only when that day has at least one view. Subscribe to the `lutest` topic in your ntfy app or at <https://ntfy.sh/lutest>. Reports include total website visitors/views and visitors/views for each visited study. Failed notifications retry every minute, and missed days are reported on restart within the retention period. After successful delivery, the day is marked as sent. A crash between delivery and saving that status can cause a duplicate report.

Add or override these settings in the server's `.env` (existing `.env` files are not overwritten):

```dotenv
VISIT_TRACKING_ENABLED=true
VISIT_TIMEZONE=America/Detroit
NTFY_TOPIC_URL=https://ntfy.sh/lutest
NTFY_TOKEN=
```

The `lutest` topic is public unless protected with ntfy access controls. Only aggregate counts and study titles are published. Set `NTFY_TOKEN` for an authenticated topic, or set `NTFY_TOPIC_URL=` to disable notifications while retaining counts. Local development records counts but does not send notifications unless `NTFY_TOPIC_URL` is explicitly set in the backend environment.

After pulling these changes, rebuild and restart the containers:

```bash
docker compose up -d --build --remove-orphans
docker compose logs --tail=100 backend
```

This feature does not require rerunning H5AD preprocessing. Outbound HTTPS access to `ntfy.sh` must be available from the backend container. To read a day's counts without an admin page or sending a notification:

```bash
docker compose exec backend python -m backend.visits --date 2026-10-08
# Omit --date to view today's counts.
docker compose exec backend python -m backend.visits
```

Counts describe client-reported visits and are not an audited measure of human traffic.

## API

Useful endpoints:

```text
GET /api/health
GET /api/study
GET /api/cells?color=cell_type
GET /api/cells?color=sample&filter_column=sample&filter_value=Zebra
GET /api/genes?q=pax
GET /api/expression/{gene}
GET /api/dotplot/{gene}?group_by=leiden
```

## Explorer Features

- UMAP cluster labels are shown at cluster centroids using the `leiden` column.
- UMAP defaults to coloring by `sample`.
- The annotation-value list follows the selected color annotation and controls which cells are visible.
- Gene search recolors the UMAP by expression and renders a dot plot by cluster.
- The sidebar reports total cells, genes, visible cells, cluster count, and gene expression metrics after a gene search.
- The current view is reflected in the URL, similar to Broad Single Cell Portal Explore links.

Example shareable URL:

```text
http://10.65.118.91:5173/?genes=actn3b&annotation=sample&cluster=leiden&annotationValue=Zebra&subsample=all&tab=scatter
```

Supported URL parameters:

```text
genes=actn3b
annotation=sample
cluster=leiden
annotationValue=Zebra
tab=scatter
tab=dotplot
tab=heatmap
```

## Next Improvements

- Add multiple embeddings if the `.h5ad` has UMAP, tSNE, and PCA.
- Add selected-cell download.
- Add dataset description, paper citation, lab contact, and methods.
- Cache gene expression responses for common marker genes.
