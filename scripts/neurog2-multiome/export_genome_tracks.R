# Genome-wide accessibility counts for the Neurog2 Multiome locus browser.
#
# Counts ATAC fragment ends (start + 1 and end, 1-based) in 100 bp bins over every contig, per cell type
# and sample, with the same rules as export_locus_windows.R. Bins start at position 1 of each contig.
# Only nonzero bins are written. Also writes every reference GTF gene (with merged exons) and every called
# peak. Output goes to ~/neurog2-portal-export/genome_*; no cell barcodes are written.
#
# Run on a Great Lakes compute node (see README, "Build The Neurog2 Genome Tracks").
suppressPackageStartupMessages({library(Seurat); library(Signac); library(GenomicRanges); library(Rsamtools); library(parallel)})

bin <- 100L
chunk <- 5000000L  # a multiple of the bin size, so no bin is split between chunks
cores <- as.integer(Sys.getenv("SLURM_CPUS_PER_TASK", "4"))
outdir <- path.expand("~/neurog2-portal-export")
dir.create(outdir, showWarnings = FALSE)
root <- "/nfs/turbo/umms-thahoang/sherine/neurog2_cellranger2ndRun"
genome <- "/nfs/turbo/umms-thahoang/Thanh/Genome_10x/Mouse_10xM_Neurog29SAmScarlet3/mm10_Neurog2mScarlet3"

obj <- readRDS("/nfs/turbo/umms-thahoang/Thanh/Neurog2/Signac/SherineObject/Neurog2_Cells_ChromVAR.rds")
atac <- obj[["ATAC"]]
ids <- colnames(atac)
group <- setNames(paste(as.character(Idents(obj)[ids]), as.character(obj[[]][ids, "Sample"]), sep = "|"), ids)
groups <- sort(unique(group))
message("groups: ", paste(groups, collapse = ", "))

# Map each fragment file's barcodes to sample/cell-type groups.
bc2grp <- list()
for (f in Fragments(atac)) {
  batch <- sub("_atac_fragments.tsv.gz$", "", basename(GetFragmentData(f, slot = "path")))
  map <- GetFragmentData(f, slot = "cells")
  map <- map[names(map) %in% ids]
  bc2grp[[batch]] <- setNames(match(group[names(map)], groups), unname(map))
}
message("fragment files: ", paste(names(bc2grp), collapse = ", "))
peaks <- granges(atac)
rm(obj, atac); invisible(gc())

fai <- read.table(file.path(genome, "fasta", "genome.fa.fai"), sep = "\t", stringsAsFactors = FALSE)
lengths <- setNames(as.integer(fai$V2), fai$V1)
paths <- setNames(file.path(root, names(bc2grp), "outs", "atac_fragments.tsv.gz"), names(bc2grp))
present <- lapply(paths, function(path) headerTabix(path)$seqnames)
stopifnot(all(unlist(present) %in% names(lengths)))

tasks <- do.call(rbind, lapply(names(lengths), function(chr) {
  start <- seq(1L, lengths[[chr]], by = chunk)
  data.frame(chr = chr, start = start, end = pmin(start + chunk - 1L, lengths[[chr]]))
}))
n_groups <- length(groups)
count_chunk <- function(i) {
  task <- tasks[i, ]
  n_bins <- (task$end - task$start) %/% bin + 1L
  counts <- integer(n_groups * n_bins)
  for (batch in names(paths)) {
    if (!task$chr %in% present[[batch]]) next
    lines <- scanTabix(paths[[batch]], param = GRanges(task$chr, IRanges(task$start, task$end)))[[1]]
    if (!length(lines)) next
    fields <- matrix(unlist(strsplit(lines, "\t", fixed = TRUE), use.names = FALSE), ncol = 5, byrow = TRUE)
    g <- bc2grp[[batch]][fields[, 4]]
    pos <- c(as.integer(fields[, 2]) + 1L, as.integer(fields[, 3]))
    gg <- c(g, g)
    keep <- !is.na(gg) & pos >= task$start & pos <= task$end
    idx <- ((pos[keep] - task$start) %/% bin) * n_groups + gg[keep]
    counts <- counts + tabulate(idx, nbins = length(counts))
  }
  nonzero <- which(counts > 0L)
  # Key = contig bin * number of groups + group, both 0-based.
  list(key = nonzero - 1L + ((task$start - 1L) %/% bin) * n_groups, count = counts[nonzero])
}
results <- mclapply(seq_len(nrow(tasks)), count_chunk, mc.cores = cores, mc.preschedule = FALSE)
stopifnot(vapply(results, function(r) is.list(r) && identical(names(r), c("key", "count")), logical(1)))

keys <- file(file.path(outdir, "genome_keys.bin"), "wb")
counts <- file(file.path(outdir, "genome_counts.bin"), "wb")
for (r in results) {
  writeBin(r$key, keys, size = 4, endian = "little")
  writeBin(r$count, counts, size = 4, endian = "little")
}
close(keys); close(counts)
nonzero <- tapply(vapply(results, function(r) length(r$key), integer(1)), factor(tasks$chr, levels = names(lengths)), sum)
message("nonzero bins: ", sum(nonzero))

gtf <- read.table(gzfile(file.path(genome, "genes", "genes.gtf.gz")), sep = "\t", quote = "", comment.char = "#",
  colClasses = c("character", "NULL", "character", "integer", "integer", "NULL", "character", "NULL", "character"))
names(gtf) <- c("chr", "type", "start", "end", "strand", "attr")
gtf <- gtf[gtf$type %in% c("gene", "exon"), ]
gtf$id <- sub('.*gene_id "([^"]+)".*', "\\1", gtf$attr)
gtf$gene <- sub('.*gene_name "([^"]+)".*', "\\1", gtf$attr)
gtf$gene_type <- ifelse(grepl('gene_type "', gtf$attr), sub('.*gene_type "([^"]+)".*', "\\1", gtf$attr), "")
gene_rows <- gtf[gtf$type == "gene", ]
exon_rows <- gtf[gtf$type == "exon", ]
stopifnot(!anyDuplicated(gene_rows$id), all(exon_rows$id %in% gene_rows$id))
merged <- reduce(split(IRanges(exon_rows$start, exon_rows$end), factor(exon_rows$id, levels = gene_rows$id)))
n_exons <- elementNROWS(merged)
merged <- unlist(merged, use.names = FALSE)
write_tsv <- function(x, name) write.table(x, file.path(outdir, name), sep = "\t", quote = FALSE, row.names = FALSE)
write_tsv(data.frame(name = gene_rows$gene, type = gene_rows$gene_type, chr = gene_rows$chr, strand = gene_rows$strand,
  start = gene_rows$start, end = gene_rows$end, exons = n_exons), "genome_genes.tsv")
write_tsv(data.frame(start = start(merged), end = end(merged)), "genome_exons.tsv")
write_tsv(data.frame(chr = as.character(seqnames(peaks)), start = start(peaks), end = end(peaks)), "genome_peaks.tsv")

cells <- as.integer(table(factor(group, levels = groups)))
json <- jsonlite::toJSON(list(binSize = bin, groups = groups, cells = cells,
  contigs = data.frame(name = names(lengths), length = unname(lengths), nonzero = as.integer(nonzero))), digits = NA)
writeLines(json, file.path(outdir, "genome_tracks.json"))
message("wrote genome tracks: ", nrow(gene_rows), " genes, ", length(peaks), " peaks")
