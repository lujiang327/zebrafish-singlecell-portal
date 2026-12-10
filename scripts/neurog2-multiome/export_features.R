# Export every SCT gene, ATAC gene activity (fragments over gene body + 2 kb upstream) and chromVAR motif
# for the 17,278 cells, in the same anonymized order as the portal export (rownames of umap.wnn.harmony).
# Writes raw little-endian binaries to outdir; no cell barcodes are written.
suppressPackageStartupMessages({library(Seurat);library(Signac);library(GenomicRanges);library(Matrix)})
outdir <- path.expand("~/neurog2-portal-export")
dir.create(outdir, showWarnings=FALSE, mode="0700")
root <- "/nfs/turbo/umms-thahoang/sherine"
obj <- readRDS("/nfs/turbo/umms-thahoang/Thanh/Neurog2/Signac/SherineObject/Neurog2_Cells_ChromVAR.rds")
ids <- rownames(Embeddings(obj, "umap.wnn.harmony"))
stopifnot(length(ids) == 17278)
wbin <- function(x, name, what, size) { con <- file(file.path(outdir, name), "wb"); writeBin(what(x), con, size=size, endian="little"); close(con) }
sparse_by_feature <- function(m, prefix) {   # m: features x cells -> CSC of cells x features (per-feature slices)
  t <- as(t(m), "CsparseMatrix")
  wbin(t@p, paste0(prefix, "_indptr.bin"), as.integer, 4)
  wbin(t@i, paste0(prefix, "_indices.bin"), as.integer, 4)
  wbin(t@x, paste0(prefix, "_data.bin"), as.numeric, 4)
  writeLines(colnames(t), file.path(outdir, paste0(prefix, "_names.txt")))
  c(features=ncol(t), nnz=length(t@x), max=max(t@x))
}
summary <- list()

done <- function(prefix) file.exists(file.path(outdir, paste0(prefix, "_names.txt")))  # rerun-safe: skip finished parts

# RNA (SCT data, log1p normalized)
if (!done("rna")) {
  rna <- GetAssayData(obj, assay="SCT", layer="data")[, ids]
  summary$rna <- sparse_by_feature(rna, "rna")
  message("RNA written")
}

# chromVAR deviations z-scores, dense, motif-major
if (!file.exists(file.path(outdir, "motif_names.txt"))) {
mot <- as.matrix(GetAssayData(obj, assay="chromvar", layer="data")[, ids])
wbin(as.vector(t(mot)), "motif_data.bin", as.numeric, 4)
writeLines(rownames(mot), file.path(outdir, "motif_ids.txt"))
mobj <- Motifs(obj[["ATAC"]])
mnames <- unlist(mobj@motif.names)[rownames(mot)]
writeLines(ifelse(is.na(mnames), "", mnames), file.path(outdir, "motif_names.txt"))
summary$motif <- c(features=nrow(mot), named=sum(!is.na(mnames)))
message("Motifs written")
}

# ATAC gene activity: fragment counts over gene body + 2 kb upstream, same as the existing 8-gene export
atac <- obj[["ATAC"]]
ann <- Annotation(atac)
ann <- ann[!is.na(ann$gene_name) & ann$gene_name != ""]
spans <- range(split(ann, ann$gene_name))
single <- elementNROWS(spans) == 1L
regions <- unlist(spans[single])
keep <- as.character(strand(regions)) %in% c("+", "-")
regions <- regions[keep]
genes <- names(regions)
names(regions) <- NULL
plus <- as.character(strand(regions)) == "+"
start(regions)[plus] <- pmax(1L, start(regions)[plus] - 2000L)
end(regions)[!plus] <- end(regions)[!plus] + 2000L
stopifnot(is(regions, "GRanges"), length(regions) == length(genes), !anyDuplicated(genes))
frags <- lapply(Fragments(atac), function(f) {
  batch <- sub("_atac_fragments.tsv.gz$", "", basename(GetFragmentData(f, slot="path")))
  UpdatePath(f, new.path=file.path(root, "neurog2_cellranger2ndRun", batch, "outs", "atac_fragments.tsv.gz"), verbose=FALSE)
})
m <- FeatureMatrix(fragments=frags, features=regions, cells=ids, verbose=FALSE)
keys <- paste(seqnames(regions), start(regions), end(regions), sep="-")
stopifnot(all(keys %in% rownames(m)), all(ids %in% colnames(m)))
m <- m[match(keys, rownames(m)), ids]
rownames(m) <- genes
summary$activity <- sparse_by_feature(m, "activity")
summary$activityGenesSkipped <- sum(!single) + sum(!keep)
message("Activity written")
cat(jsonlite::toJSON(summary, auto_unbox=TRUE))
