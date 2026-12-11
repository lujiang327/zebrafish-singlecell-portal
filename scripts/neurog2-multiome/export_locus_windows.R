# Wide accessibility windows for the Neurog2 Multiome locus browser.
#
# For each exported locus gene, counts ATAC fragment ends (start + 1 and end, 1-based) in 100 bp bins
# over the gene +/- FLANK bp, per cell type and sample. Also lists the called peaks and the reference
# GTF genes (with merged exons) inside each window. Writes ~/neurog2-portal-export/locus_windows.json.
# No cell barcodes are written. Genome-wide totals are not recomputed here: the build step reuses the
# totals already in neurog2-atac-review.json, so CPM stays on the same scale.
#
# Run on a Great Lakes compute node (see README, "Build The Neurog2 Locus Windows").
suppressPackageStartupMessages({library(Seurat); library(Signac); library(GenomicRanges); library(Rsamtools)})

flank <- as.integer(Sys.getenv("FLANK", "250000"))
bin <- 100L
outdir <- path.expand("~/neurog2-portal-export")
dir.create(outdir, showWarnings = FALSE)
root <- "/nfs/turbo/umms-thahoang/sherine/neurog2_cellranger2ndRun"
gtf_path <- "/nfs/turbo/umms-thahoang/Thanh/Genome_10x/Mouse_10xM_Neurog29SAmScarlet3/mm10_Neurog2mScarlet3/genes/genes.gtf.gz"
features <- c("Hes1", "Neurog2", "Ascl1", "Insm1", "Neurod1", "Atoh7", "Rlbp1", "Vsx2", "Chat", "Rho")

obj <- readRDS("/nfs/turbo/umms-thahoang/Thanh/Neurog2/Signac/SherineObject/Neurog2_Cells_ChromVAR.rds")
atac <- obj[["ATAC"]]
ids <- colnames(atac)
group <- setNames(paste(as.character(Idents(obj)[ids]), as.character(obj[[]][ids, "Sample"]), sep = "|"), ids)
groups <- sort(unique(group))
message("groups: ", paste(groups, collapse = ", "))

gtf <- read.table(gzfile(gtf_path), sep = "\t", quote = "", comment.char = "#",
  colClasses = c("character", "NULL", "character", "integer", "integer", "NULL", "character", "NULL", "character"))
names(gtf) <- c("chr", "type", "start", "end", "strand", "attr")
gtf$gene <- sub('.*gene_name "([^"]+)".*', "\\1", gtf$attr)
gtf$gene_type <- ifelse(grepl('gene_type "', gtf$attr), sub('.*gene_type "([^"]+)".*', "\\1", gtf$attr), NA)
gtf$attr <- NULL
gene_rows <- gtf[gtf$type == "gene", ]
exon_rows <- gtf[gtf$type == "exon", ]

ann <- Annotation(atac)
peaks <- granges(atac)
windows <- lapply(features, function(g) {
  r <- range(ann[ann$gene_name == g])
  stopifnot(length(r) == 1)
  list(gene = g, chr = as.character(seqnames(r)), start = max(1L, start(r) - flank), end = end(r) + flank)
})

# Map each fragment file's barcodes to sample/cell-type groups.
bc2grp <- list()
for (f in Fragments(atac)) {
  batch <- sub("_atac_fragments.tsv.gz$", "", basename(GetFragmentData(f, slot = "path")))
  map <- GetFragmentData(f, slot = "cells")
  map <- map[names(map) %in% ids]
  bc2grp[[batch]] <- setNames(match(group[names(map)], groups), unname(map))
}
message("fragment files: ", paste(names(bc2grp), collapse = ", "))

loci <- lapply(windows, function(w) {
  n_bins <- (w$end - w$start) %/% bin + 1L
  counts <- integer(length(groups) * n_bins)
  for (batch in names(bc2grp)) {
    path <- file.path(root, batch, "outs", "atac_fragments.tsv.gz")
    lines <- scanTabix(path, param = GRanges(w$chr, IRanges(w$start, w$end)))[[1]]
    if (!length(lines)) next
    fields <- matrix(unlist(strsplit(lines, "\t", fixed = TRUE), use.names = FALSE), ncol = 5, byrow = TRUE)
    g <- bc2grp[[batch]][fields[, 4]]
    pos <- c(as.integer(fields[, 2]) + 1L, as.integer(fields[, 3]))
    gg <- c(g, g)
    keep <- !is.na(gg) & pos >= w$start & pos <= w$end
    idx <- (gg[keep] - 1L) * n_bins + (pos[keep] - w$start) %/% bin + 1L
    counts <- counts + tabulate(idx, nbins = length(counts))
  }
  counts <- matrix(counts, nrow = length(groups), byrow = TRUE)
  inside <- gene_rows$chr == w$chr & gene_rows$end >= w$start & gene_rows$start <= w$end
  genes <- lapply(which(inside), function(i) {
    row <- gene_rows[i, ]
    ex <- exon_rows[exon_rows$gene == row$gene & exon_rows$chr == row$chr &
                    exon_rows$start >= row$start & exon_rows$end <= row$end, ]
    merged <- reduce(IRanges(ex$start, ex$end))
    list(name = row$gene, type = row$gene_type, strand = row$strand, start = row$start, end = row$end,
         exons = lapply(seq_along(merged), function(k) c(start(merged)[k], end(merged)[k])))
  })
  pk <- subsetByOverlaps(peaks, GRanges(w$chr, IRanges(w$start, w$end)))
  message(w$gene, ": ", n_bins, " bins, ", sum(counts), " ends, ", length(genes), " genes, ", length(pk), " peaks")
  c(w, list(binSize = bin, counts = lapply(seq_along(groups), function(k) counts[k, ]),
            genes = genes, peaks = lapply(seq_along(pk), function(k) c(start(pk)[k], end(pk)[k]))))
})

cells <- as.integer(table(factor(group, levels = groups)))
json <- jsonlite::toJSON(list(flank = flank, groups = groups, cells = cells, loci = loci), auto_unbox = TRUE, digits = NA)
writeLines(json, file.path(outdir, "locus_windows.json"))
message("wrote ", file.path(outdir, "locus_windows.json"))
