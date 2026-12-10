import React, { useEffect, useMemo, useRef, useState } from "react";
import { PLOT_LOOK, plotPurge, plotReact } from "./plotlySafe";
import { Hand, RotateCcw, Search, ZoomIn } from "lucide-react";

const TRACK_COLORS = {
  MG: "#006bac", MGPC: "#43a5a1", AC: "#c42342", BC: "#7967b3", Rod: "#687885", Cones: "#e68a00",
};
const TRACK_ORDER = Object.keys(TRACK_COLORS);
const SELECTED_LOCI = ["Hes1", "Neurog2", "Ascl1", "Insm1", "Neurod1", "Atoh7"];
const SELECTED_LOCUS_GROUPS = ["MG", "Intermediate", "MGPC"];

function CoveragePlot({ locus, range, expression, tracks, binSize, compact = false, dragMode }) {
  const ref = useRef(null);

  useEffect(() => {
    const node = ref.current;
    return () => plotPurge(node);
  }, []);

  useEffect(() => {
    const hasExpression = tracks.some(({ name }) => expression?.[name]?.length);
    const max = Math.max(0.001, ...tracks.flatMap(({ values }) => values.filter(Number.isFinite)));
    const annotationHeight = 0.18;
    const rowHeight = (1 - annotationHeight) / tracks.length;
    const coverageAxes = {};
    const traces = tracks.map(({ name, values }, index) => {
      const intervals = values.map((_, bin) => {
        const start = locus.start + bin * binSize;
        return [start, Math.min(start + binSize - 1, locus.end)];
      });
      const x = intervals.map(([start, end]) => (start + end) / 2);
      const id = index + 2;
      const top = 1 - index * rowHeight;
      coverageAxes[`yaxis${id}`] = {
        domain: [top - rowHeight + 0.022, top - 0.012], anchor: "x",
        range: [0, max], fixedrange: true, showgrid: false,
        tickvals: compact ? [max / 2, max] : [0, max / 2, max], tickformat: ".3~g", tickfont: { size: 10 },
        zeroline: true, zerolinecolor: "#a2aeb4",
      };
      return {
        type: "bar", name, x, y: values, yaxis: `y${id}`,
        width: intervals.map(([start, end]) => end - start + 1),
        marker: { color: TRACK_COLORS[name] ?? "#156b71", line: { width: 0 } },
        customdata: intervals,
        hovertemplate: `${locus.chromosome}:%{customdata[0]:,d}–%{customdata[1]:,d}<br>%{y:.4g} CPM<extra>%{fullData.name}</extra>`,
      };
    });
    const expressionAnnotations = [];
    if (hasExpression) {
      const expressionMax = tracks.reduce((max, { name }) =>
        (expression[name] ?? []).reduce((m, value) => Math.max(m, value), max), 0.05);
      tracks.forEach(({ name }, index) => {
        const values = expression[name];
        if (!values?.length) return;
        const axis = tracks.length + index + 2;
        coverageAxes[`yaxis${axis}`] = {
          domain: coverageAxes[`yaxis${index + 2}`].domain, anchor: "x2", range: [-0.5, 0.5],
          visible: false, fixedrange: true,
        };
        traces.push({
          type: "violin", name, orientation: "h", side: "both", spanmode: "hard",
          xaxis: "x2", yaxis: `y${axis}`, x: values, y: values.map(() => 0), points: false,
          width: 0.8, fillcolor: TRACK_COLORS[name], line: { color: TRACK_COLORS[name], width: 1 },
          hoverinfo: "x+name",
        });
        const detected = values.filter((value) => value > 0).length / values.length;
        expressionAnnotations.push({
          xref: "paper", yref: "paper", x: 1, y: coverageAxes[`yaxis${index + 2}`].domain[1],
          xanchor: "right", yanchor: "top", showarrow: false, bgcolor: "rgba(255,255,255,0.8)",
          text: `${(100 * detected).toFixed(detected > 0 && detected < 0.001 ? 2 : 1)}%`,
          hovertext: `${name}: ${(100 * detected).toFixed(2)}% of ${values.length.toLocaleString()} cells have nonzero SCT RNA`,
          font: { size: 10, color: TRACK_COLORS[name] ?? "#156b71" },
        });
      });
      coverageAxes.xaxis2 = {
        domain: [0.81, 1], anchor: "free", position: annotationHeight - 0.015,
        range: [0, expressionMax * 1.05], fixedrange: true, showgrid: false, zeroline: true,
        tickfont: { size: 9 }, nticks: 3,
      };
      expressionAnnotations.push({
        xref: "paper", yref: "paper", x: 1, y: 1, yshift: 13,
        xanchor: "right", showarrow: false, text: "SCT RNA", font: { size: 11 },
      });
    }
    const geneY = 0.12;
    const peakY = 0.57;
    const shapes = [
      { type: "line", xref: "x", yref: "y", layer: "below", x0: locus.geneStart, x1: locus.geneEnd,
        y0: geneY, y1: geneY, line: { color: "#31496a", width: 2 } },
    ];
    const exonIntervals = [...(locus.exons ?? [])].sort((a, b) => a[0] - b[0]);
    const direction = locus.strand === "-" ? "‹" : "›";
    const strandMarks = [];
    const markSpacing = Math.max(1, Math.ceil((locus.end - locus.start) / 32));
    if (locus.strand === "+" || locus.strand === "-") {
      for (let x = locus.geneStart + markSpacing / 2; x < locus.geneEnd; x += markSpacing) {
        if (!exonIntervals.some(([start, end]) => x >= start && x <= end)) {
          strandMarks.push({ x, y: geneY, xref: "x", yref: "y", text: direction,
            showarrow: false, font: { color: "#31496a", size: 12 } });
        }
      }
    }
    function intervalTrack(intervals, y, color, label) {
      return { type: "bar", x: intervals.map(([a, b]) => (a + b) / 2),
        y: intervals.map(() => 0.2), base: y - 0.1,
        width: intervals.map(([a, b]) => b - a + 1), customdata: intervals,
        marker: { color, line: { width: 0 } }, xaxis: "x", yaxis: "y",
        hovertemplate: `${label}<br>${locus.chromosome}:%{customdata[0]:,d}–%{customdata[1]:,d}<extra></extra>` };
    }
    traces.push(
      intervalTrack(exonIntervals, geneY, "#31496a", `${locus.gene} exon (${locus.strand})`),
      intervalTrack(locus.peaks ?? [], peakY, "#748794", "Called ATAC peak"),
    );
    for (const link of locus.links ?? []) {
      const x = Array.from({ length: 25 }, (_, index) => link[0] + (link[1] - link[0]) * index / 24);
      traces.push({ type: "scatter", mode: "lines", x,
        y: x.map((_, index) => peakY + 0.35 * Math.sin(Math.PI * index / 24)),
        line: { color: "#a76b24", width: 1.5 }, name: "Peak–gene link" });
    }
    plotReact(ref.current, traces, {
      ...PLOT_LOOK,
      height: compact ? tracks.length * 72 + 110 : tracks.length * 85 + 150,
      showlegend: false, hovermode: "closest", shapes, barmode: "overlay",
      dragmode: dragMode, uirevision: `${locus.gene}:${range?.join(":") ?? "full"}`,
      margin: { l: compact ? 84 : 150, r: 18, t: compact ? 18 : 28, b: 42 },
      xaxis: { anchor: "free", position: 0, domain: [0, hasExpression ? 0.74 : 1], range: range ?? [locus.start, locus.end],
        minallowed: locus.start, maxallowed: locus.end,
        title: compact ? locus.chromosome : `${locus.chromosome} position (bp)`, tickformat: ",d",
        nticks: compact ? 3 : 7, tickfont: { size: 10 }, showgrid: false },
      yaxis: { domain: [0, annotationHeight - 0.02], range: [-0.12, 1], fixedrange: true, showgrid: false, zeroline: false,
        tickvals: [peakY, geneY], ticktext: ["Peaks", `${locus.gene} (${locus.strand ?? "?"})`],
        tickfont: { size: compact ? 10 : 12 } },
      ...coverageAxes,
      annotations: [...tracks.map(({ name, cells }, index) => ({
        xref: "paper", yref: "paper", x: compact ? 0.015 : 0, xshift: compact ? 0 : -42,
        y: 1 - (index + 0.23) * rowHeight, xanchor: compact ? "left" : "right", showarrow: false,
        text: `${name} · ${cells.toLocaleString()}`, bgcolor: "rgba(255,255,255,0.85)",
        font: { size: 11, color: TRACK_COLORS[name] ?? "#156b71" },
      })), ...expressionAnnotations, ...strandMarks],
    }, { responsive: true, displaylogo: false, scrollZoom: !compact, toImageButtonOptions: { filename: `${locus.gene}-atac-coverage` } });
  }, [binSize, compact, dragMode, expression, locus, range, tracks]);

  return <div ref={ref} aria-label={`${locus.gene} ATAC locus coverage tracks`} />;
}

export default function LocusBrowser({ loci, coverage, expressionByGene, cells, genes }) {
  const initial = loci.find(({ gene }) => gene === "Ascl1") ?? loci[0];
  const [view, setView] = useState("selected");
  const [locus, setLocus] = useState(initial);
  const [range, setRange] = useState(null);
  const [query, setQuery] = useState(initial.gene);
  const [error, setError] = useState("");
  const [sample, setSample] = useState("All samples");
  const [cellType, setCellType] = useState("");
  const [dragMode, setDragMode] = useState("pan");
  const [reset, setReset] = useState(0);
  const selectedLoci = SELECTED_LOCI.map((gene) => loci.find((item) => item.gene === gene)).filter(Boolean);
  // RNA values by sample, gene and cell type. Locus genes without per-cell RNA come grouped by cell type
  // in the embedding's cell order, so they are matched back to cells to recover each cell's sample.
  const expression = useMemo(() => {
    const result = {};
    const push = (key, gene, name, value) => ((((result[key] ??= {})[gene] ??= {})[name] ??= []).push(value));
    const typed = cells.filter((cell) => cell.celltype);
    const members = {};
    for (const cell of typed) (members[cell.celltype] ??= []).push(cell);
    genes.forEach((gene, index) => {
      if (expressionByGene?.[gene]) return;
      for (const cell of typed) {
        push("All samples", gene, cell.celltype, cell.rna[index]);
        push(cell.sample, gene, cell.celltype, cell.rna[index]);
      }
    });
    for (const [gene, byType] of Object.entries(expressionByGene ?? {})) {
      for (const [name, values] of Object.entries(byType)) {
        const aligned = members[name]?.length === values.length;
        values.forEach((value, index) => {
          push("All samples", gene, name, value);
          if (aligned) push(members[name][index].sample, gene, name, value);
        });
      }
    }
    return result;
  }, [cells, expressionByGene, genes]);

  function tracksFor(item, compact) {
    const order = cellType ? [cellType] : compact ? SELECTED_LOCUS_GROUPS : TRACK_ORDER;
    return order.flatMap((name) => item.tracks.filter((track) => track.name === name && track.sample === sample));
  }

  function renderTracks(item, compact = false) {
    const tracks = tracksFor(item, compact);
    if (!tracks.length) return <p className="multiome-note">No eligible cells in this group.</p>;
    const rna = expression[sample]?.[item.gene];
    return <CoveragePlot key={`${item.gene}:${reset}`} locus={item} expression={rna}
      tracks={tracks} binSize={coverage.binSize} compact={compact} dragMode={dragMode}
      range={compact ? undefined : range} />;
  }

  function search(event) {
    event.preventDefault();
    const term = query.trim().replaceAll(",", "");
    const interval = /^(chr[^:\s-]+)[:-](\d+)[-:](\d+)$/i.exec(term);
    const match = loci.find((item) => item.gene.toLowerCase() === term.toLowerCase()) ??
      (interval && loci.find((item) => item.chromosome === interval[1] &&
        Number(interval[2]) >= item.start && Number(interval[3]) <= item.end &&
        Number(interval[2]) < Number(interval[3])));
    if (!match) {
      setError("This gene or genomic interval is outside the exported loci.");
      return;
    }
    setError("");
    setLocus(match);
    setRange(interval ? [Number(interval[2]), Number(interval[3])] : null);
    setView("locus");
  }

  const sampleName = (name) => name === "Control" ? "mScarlet3 (control)" : name.replaceAll("_", "-");
  return (
    <div className="multiome-loci">
      <div className="multiome-controls multiome-toolbar" aria-label="Coverage controls">
        <div className="multiome-tabs multiome-tabs-small" aria-label="Accessibility view">
          <button type="button" aria-pressed={view === "selected"} onClick={() => setView("selected")}>Selected loci</button>
          <button type="button" aria-pressed={view === "locus"} onClick={() => setView("locus")}>Single locus</button>
        </div>
        <form className="multiome-locus-search" onSubmit={search}>
          <label className="multiome-search">Gene or genomic interval
            <span className="multiome-search-field"><Search size={15} aria-hidden="true" />
              <input list="multiome-loci" value={query} placeholder="Ascl1 or chr10:87480000-87500000"
                onChange={(event) => setQuery(event.target.value)} /></span>
          </label>
          <datalist id="multiome-loci">{loci.map(({ gene }) => <option key={gene} value={gene} />)}</datalist>
          <button type="submit" className="multiome-primary">Go</button>
        </form>
        <label>Sample<select value={sample} onChange={(event) => setSample(event.target.value)}>
          {coverage.samples.map((name) => <option key={name} value={name}>{sampleName(name)}</option>)}
        </select></label>
        <label>Cell type<select value={cellType} onChange={(event) => setCellType(event.target.value)}>
          <option value="">Default groups</option>
          {TRACK_ORDER.map((name) => <option key={name}>{name}</option>)}
        </select></label>
        <div className="multiome-icon-group" role="group" aria-label="Plot tools">
          <button type="button" aria-label="Pan" title="Pan" aria-pressed={dragMode === "pan"} onClick={() => setDragMode("pan")}><Hand size={16} /></button>
          <button type="button" aria-label="Box zoom" title="Box zoom" aria-pressed={dragMode === "zoom"} onClick={() => setDragMode("zoom")}><ZoomIn size={16} /></button>
          <button type="button" aria-label="Reset view" title="Reset view" onClick={() => { setRange(null); setReset(reset + 1); }}><RotateCcw size={16} /></button>
        </div>
      </div>
      {error && <p className="multiome-alert" role="alert">{error}</p>}
      <div className="multiome-meta">
        <span className="multiome-chip">{coverage.assembly}</span>
        <span className="multiome-chip">{coverage.cells.toLocaleString()} ATAC cells</span>
        <span className="multiome-chip">{coverage.binSize} bp bins</span>
        <span className="multiome-chip">{sampleName(sample)}</span>
        <details>
          <summary>How coverage is normalized</summary>
          <p>CPM = fragment ends in a bin divided by all genome-wide fragment ends from that group, multiplied by one million. Two ends are counted per fragment record. The binning uses the original indexed ATAC fragments, with no interpolation or smoothing. Tracks within a locus share a CPM scale.</p>
          <p>Coordinates are 1-based and inclusive. The gene model combines annotated exons across transcripts. Arrows show the annotated strand. Zoom and pan are limited to the exported locus window.</p>
        </details>
      </div>
      {view === "selected" ? <>
        <p className="multiome-note">ATAC coverage (CPM) and SCT RNA expression for the selected sample. Coverage uses a shared scale within each locus. Percentages show cells with nonzero RNA.</p>
        <div className="multiome-locus-grid">{selectedLoci.map((item) => (
          <section key={item.gene} className="multiome-panel multiome-locus-panel">
            <header className="multiome-panel-head">
              <h3>{item.gene}</h3>
              <span className="multiome-chip">{item.chromosome}:{item.start.toLocaleString()}–{item.end.toLocaleString()}</span>
            </header>
            {renderTracks(item, true)}
          </section>
        ))}</div>
      </> : <section className="multiome-panel">
        <header className="multiome-panel-head">
          <h2>{locus.gene}</h2>
          <span className="multiome-chip">{locus.chromosome}:{locus.start.toLocaleString()}–{locus.end.toLocaleString()}</span>
          <span className="multiome-panel-status">Cell-type pseudobulk coverage (CPM) · SCT RNA percentages show cells with nonzero expression</span>
        </header>
        {!locus.links?.length && <p className="multiome-note">No peak–gene links in this locus export.</p>}
        {renderTracks(locus)}
      </section>}
    </div>
  );
}
