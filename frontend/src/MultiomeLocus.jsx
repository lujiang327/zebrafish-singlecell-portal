import React, { useEffect, useMemo, useRef, useState } from "react";
import { PLOT_LOOK, plotPurge, plotReact } from "./plotlySafe";
import { Hand, RotateCcw, Search, ZoomIn } from "lucide-react";

const TRACK_COLORS = {
  MG: "#006bac", MGPC: "#43a5a1", AC: "#c42342", BC: "#7967b3", Rod: "#687885", Cones: "#e68a00",
};
const TRACK_ORDER = Object.keys(TRACK_COLORS);
const SELECTED_LOCI = ["Hes1", "Neurog2", "Ascl1", "Insm1", "Neurod1", "Atoh7"];
const SELECTED_LOCUS_GROUPS = ["MG", "Intermediate", "MGPC"];

const DOT_NOTE = "Each dot is one expressing cell, shown when under 20% of a group expresses the gene. Dots line up because low RNA counts are whole numbers.";

const formatBp = (value) => Math.round(value).toLocaleString();
const formatSpan = (bp) => bp >= 1e6 ? `${(bp / 1e6).toFixed(2)} Mb` : bp >= 1e3 ? `${(bp / 1e3).toFixed(1)} kb` : `${Math.round(bp)} bp`;

// CPM per 100 bp bin. Wide exports store integer fragment-end counts; older exports store CPM values.
export const trackValues = (track) => track.values ?? track.counts.map((count) => count * 1_000_000 / track.totalEnds);

// Genes in the window (wide exports), or the locus gene alone (older exports).
function windowGenes(locus) {
  const genes = locus.genes ?? [{ name: locus.gene, strand: locus.strand,
    start: locus.geneStart, end: locus.geneEnd, exons: locus.exons ?? [] }];
  return [...genes].sort((a, b) => a.start - b.start);
}

// Clamp a view to the exported window, keeping its width where possible.
function clampView([start, end], locus) {
  const width = Math.min(end - start, locus.end - locus.start);
  const left = Math.min(Math.max(start, locus.start), locus.end - width);
  return [left, left + width];
}

function CoveragePlot({ locus, range, expression, tracks, binSize, compact = false, dragMode }) {
  const ref = useRef(null);
  const defaultView = locus.view ?? [locus.start, locus.end];
  const [view, setView] = useState(() => clampView(range ?? defaultView, locus));

  useEffect(() => {
    const node = ref.current;
    return () => plotPurge(node);
  }, []);

  useEffect(() => {
    const node = ref.current;
    const [viewStart, viewEnd] = view;
    const hasExpression = tracks.some(({ name }) => expression?.[name]?.length);
    // One CPM scale shared by all tracks, fitted to the bins in view.
    const firstBin = Math.max(0, Math.floor((viewStart - locus.start) / binSize));
    const lastBin = Math.ceil((viewEnd - locus.start) / binSize);
    // A loop, not Math.max(...bins): the largest genes have more bins than a call can take as arguments.
    let max = 0.001;
    for (const { values } of tracks) {
      for (let bin = firstBin; bin <= lastBin && bin < values.length; bin += 1) if (values[bin] > max) max = values[bin];
    }
    const geneList = windowGenes(locus);
    // Stack overlapping genes (including room for their labels) into lanes.
    const pad = (viewEnd - viewStart) * 0.06;
    const laneEnds = [];
    const lanes = geneList.map((gene) => {
      let lane = laneEnds.findIndex((laneEnd) => gene.start > laneEnd + pad);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = Math.max(gene.end, gene.start + pad);
      return Math.min(lane, 2);
    });
    const laneCount = Math.max(1, Math.min(3, laneEnds.length));
    const annotationHeight = compact ? 0.19 + 0.06 * laneCount : 0.13 + 0.06 * laneCount;
    const rowHeight = (1 - annotationHeight) / tracks.length;
    const coverageAxes = {};
    const traces = tracks.map(({ name, values }, index) => {
      // Step outline: each bin is flat from its start to the next bin's start.
      const x = values.map((_, bin) => locus.start + bin * binSize);
      x.push(Math.min(locus.start + values.length * binSize, locus.end + 1));
      const y = [...values, values[values.length - 1] ?? 0];
      const id = index + 2;
      const top = 1 - index * rowHeight;
      coverageAxes[`yaxis${id}`] = {
        domain: [top - rowHeight + 0.022, top - 0.012], anchor: "x",
        range: [0, max * 1.04], fixedrange: true, showgrid: false,
        tickvals: compact ? [max / 2, max] : [0, max / 2, max], tickformat: ".3~g", tickfont: { size: 10 },
        zeroline: true, zerolinecolor: "#a2aeb4",
      };
      const color = TRACK_COLORS[name] ?? "#156b71";
      return {
        type: "scatter", mode: "lines", name, x, y, yaxis: `y${id}`,
        line: { shape: "hv", width: 0.6, color }, fill: "tozeroy", fillcolor: color,
        customdata: x.map((start) => [start, Math.min(start + binSize - 1, locus.end)]),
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
        // SCT values are discrete (log of small counts), so a wider kernel keeps the outline smooth
        // instead of tracing every step. A group with no expressing cells gets no violin, since the
        // smoothed outline would suggest values above zero.
        if (values.some((value) => value > 0)) traces.push({
          type: "violin", name, orientation: "h", side: "both", spanmode: "hard",
          xaxis: "x2", yaxis: `y${axis}`, x: values, y: values.map(() => 0), points: false,
          bandwidth: Math.max(0.12, expressionMax * 0.07),
          width: 0.8, fillcolor: TRACK_COLORS[name], line: { color: TRACK_COLORS[name], width: 1 },
          opacity: 0.85, hoverinfo: "x+name",
        });
        // Dots for expressing cells when they are a small minority, so sparse genes stay visible after
        // the violin collapses at zero. Well-expressed groups keep the violin alone. Large groups are
        // thinned with an even stride; the jitter is deterministic so plots do not shimmer.
        const expressing = values.filter((value) => value > 0);
        const sparse = expressing.length / values.length < 0.2;
        const stride = Math.max(1, Math.ceil(expressing.length / 300));
        const shown = sparse ? expressing.filter((_, index) => index % stride === 0) : [];
        if (shown.length) {
          traces.push({
            type: "scatter", mode: "markers", name, xaxis: "x2", yaxis: `y${axis}`,
            x: shown, y: shown.map((_, index) => (((index * 2654435761) % 1000) / 1000 - 0.5) * 0.7),
            marker: { size: compact ? 3 : 4, color: TRACK_COLORS[name] ?? "#156b71", opacity: 0.6,
              line: { color: "#ffffff", width: 0.3 } },
            hovertemplate: `%{x:.3f} SCT<extra>${name}</extra>`,
          });
        }
        const detected = expressing.length / values.length;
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
        xanchor: "right", showarrow: false, text: `SCT RNA · ${locus.gene}`, font: { size: 11 },
      });
    }

    // Annotation panel: peaks on top, then gene lanes. Lines use null gaps so each layer is one trace.
    const peakY = 1.35;
    const laneY = (lane) => 0.55 - lane * 0.5;
    const segments = (intervals, y) => ({
      x: intervals.flatMap(([a, b]) => [a, b, null]), y: intervals.flatMap(() => [y, y, null]),
    });
    const peaks = locus.peaks ?? [];
    // Peaks and exons are drawn at least about a pixel wide, so they do not vanish in wide views.
    const minWidth = (viewEnd - viewStart) / (compact ? 250 : 800);
    const visibleWidth = ([a, b]) => {
      const extra = Math.max(0, minWidth - (b - a)) / 2;
      return [a - extra, b + extra];
    };
    traces.push({ type: "scatter", mode: "lines", ...segments(peaks.map(visibleWidth), peakY), xaxis: "x", yaxis: "y",
      line: { simplify: false, color: "#748794", width: compact ? 6 : 8 }, hoverinfo: "skip", showlegend: false });
    traces.push({ type: "scatter", mode: "markers", xaxis: "x", yaxis: "y",
      x: peaks.map(([a, b]) => (a + b) / 2), y: peaks.map(() => peakY), customdata: peaks,
      marker: { size: 10, opacity: 0 }, hovertemplate: `Called ATAC peak<br>${locus.chromosome}:%{customdata[0]:,d}–%{customdata[1]:,d}<extra></extra>` });
    const visible = geneList.map((gene, index) => ({ gene, lane: lanes[index] }))
      .filter(({ gene }) => gene.end >= viewStart && gene.start <= viewEnd);
    for (const primary of [false, true]) {
      const group = visible.filter(({ gene }) => (gene.name === locus.gene) === primary);
      if (!group.length) continue;
      const color = primary ? "#1e3a5f" : "#8193a5";
      const introns = segments(group.map(({ gene }) => [gene.start, gene.end]), 0);
      introns.y = group.flatMap(({ lane }) => [laneY(lane), laneY(lane), null]);
      traces.push({ type: "scatter", mode: "lines", ...introns, xaxis: "x", yaxis: "y",
        line: { color, width: 1.5 }, hoverinfo: "skip" });
      const exons = { x: [], y: [] };
      for (const { gene, lane } of group) {
        for (const [a, b] of (gene.exons ?? []).map(visibleWidth)) exons.x.push(a, b, null), exons.y.push(laneY(lane), laneY(lane), null);
      }
      traces.push({ type: "scatter", mode: "lines", ...exons, xaxis: "x", yaxis: "y",
        line: { simplify: false, color, width: compact ? 7 : 9 }, hoverinfo: "skip" });
      // Strand arrows on the intron line, spaced for the current view.
      const spacing = (viewEnd - viewStart) / 30;
      const marks = { x: [], y: [], text: [] };
      for (const { gene, lane } of group) {
        if (gene.strand !== "+" && gene.strand !== "-") continue;
        for (let x = Math.max(gene.start, viewStart) + spacing / 2; x < Math.min(gene.end, viewEnd); x += spacing) {
          if ((gene.exons ?? []).some(([a, b]) => x >= a && x <= b)) continue;
          marks.x.push(x); marks.y.push(laneY(lane)); marks.text.push(gene.strand === "-" ? "‹" : "›");
        }
      }
      traces.push({ type: "scatter", mode: "text", ...marks, xaxis: "x", yaxis: "y", hoverinfo: "skip",
        textfont: { color, size: 12 } });
      // Labels sit above each gene, kept inside the view; hovering a label shows the gene span.
      const margin = (viewEnd - viewStart) * 0.03;
      traces.push({ type: "scatter", mode: "text", xaxis: "x", yaxis: "y",
        x: group.map(({ gene }) => Math.min(Math.max((gene.start + gene.end) / 2, viewStart + margin), viewEnd - margin)),
        y: group.map(({ lane }) => laneY(lane) + 0.3),
        text: group.map(({ gene }) => gene.name),
        customdata: group.map(({ gene }) => [gene.start, gene.end, gene.strand ?? "?"]),
        textfont: { color, size: compact ? 10 : 11 }, cliponaxis: true,
        hovertemplate: `%{text} (%{customdata[2]})<br>${locus.chromosome}:%{customdata[0]:,d}–%{customdata[1]:,d}<extra></extra>` });
    }
    for (const link of locus.links ?? []) {
      const x = Array.from({ length: 25 }, (_, index) => link[0] + (link[1] - link[0]) * index / 24);
      traces.push({ type: "scatter", mode: "lines", x,
        y: x.map((_, index) => peakY - 0.4 * Math.sin(Math.PI * index / 24)),
        line: { color: "#a76b24", width: 1.5 }, name: "Peak–gene link" });
    }
    plotReact(node, traces, {
      ...PLOT_LOOK,
      height: (compact ? tracks.length * 72 + 110 : tracks.length * 85 + 150) + (laneCount - 1) * 22,
      showlegend: false, hovermode: "closest",
      dragmode: dragMode, uirevision: locus.gene,
      margin: { l: compact ? 84 : 150, r: 18, t: compact ? 18 : 28, b: 42 },
      xaxis: { anchor: "free", position: 0, domain: [0, hasExpression ? 0.74 : 1], range: view,
        minallowed: locus.start, maxallowed: locus.end,
        title: compact ? locus.chromosome : `${locus.chromosome} position (bp)`, tickformat: ",d",
        nticks: compact ? 3 : 7, tickfont: { size: 10 }, showgrid: false },
      yaxis: { domain: [0, annotationHeight - 0.02], range: [laneY(laneCount - 1) - 0.25, peakY + 0.25],
        fixedrange: true, showgrid: false, zeroline: false,
        tickvals: [peakY, laneY(0)], ticktext: ["Peaks", "Genes"], tickfont: { size: compact ? 10 : 12 } },
      ...coverageAxes,
      annotations: [...tracks.map(({ name, cells }, index) => ({
        xref: "paper", yref: "paper", x: compact ? 0.015 : 0, xshift: compact ? 0 : -42,
        y: 1 - (index + 0.23) * rowHeight, xanchor: compact ? "left" : "right", showarrow: false,
        text: `${name} · ${cells.toLocaleString()}`, bgcolor: "rgba(255,255,255,0.85)",
        font: { size: 11, color: TRACK_COLORS[name] ?? "#156b71" },
      })), ...expressionAnnotations],
    }, { responsive: true, displaylogo: false, scrollZoom: !compact, toImageButtonOptions: { filename: `${locus.gene}-atac-coverage` } });

    // Keep the view in state after drag, scroll or box zoom, so the scale, labels and buttons follow it.
    const relayout = (event) => {
      const next = event["xaxis.range"] ?? (event["xaxis.range[0]"] !== undefined
        ? [event["xaxis.range[0]"], event["xaxis.range[1]"]]
        : event["xaxis.autorange"] ? [locus.start, locus.end] : null);
      if (next) setView((current) => {
        const clamped = clampView([Number(next[0]), Number(next[1])], locus);
        return Math.abs(clamped[0] - current[0]) < 1 && Math.abs(clamped[1] - current[1]) < 1 ? current : clamped;
      });
    };
    node.on?.("plotly_relayout", relayout);
    return () => node.removeListener?.("plotly_relayout", relayout);
  }, [binSize, compact, dragMode, expression, locus, tracks, view]);

  const width = view[1] - view[0];
  const move = (fraction) => setView(clampView([view[0] + width * fraction, view[1] + width * fraction], locus));
  const zoom = (factor) => {
    const center = (view[0] + view[1]) / 2;
    const next = Math.min(Math.max(width * factor, 2_000), locus.end - locus.start);
    setView(clampView([center - next / 2, center + next / 2], locus));
  };
  return <>
    {!compact && <div className="multiome-locus-nav" role="group" aria-label="Move along the genome">
      <button type="button" onClick={() => move(-0.5)} disabled={view[0] <= locus.start} title="Move left by half a view">◀ Left</button>
      <button type="button" onClick={() => zoom(2)} disabled={width >= locus.end - locus.start} title="Zoom out">−</button>
      <span className="multiome-chip">{locus.chromosome}:{formatBp(view[0])}–{formatBp(view[1])} · {formatSpan(width)}</span>
      <button type="button" onClick={() => zoom(0.5)} title="Zoom in">+</button>
      <button type="button" onClick={() => move(0.5)} disabled={view[1] >= locus.end} title="Move right by half a view">Right ▶</button>
      <button type="button" onClick={() => setView(clampView(defaultView, locus))}>Center on {locus.gene}</button>
      <button type="button" onClick={() => setView([locus.start, locus.end])}>Whole window</button>
      <span className="multiome-panel-status">Drag to pan · scroll to zoom</span>
    </div>}
    <div ref={ref} aria-label={`${locus.gene} ATAC locus coverage tracks`} />
  </>;
}

async function fetchJson(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Object.assign(new Error(typeof body.detail === "string" ? body.detail : ""), { status: response.status });
  }
  return response.json();
}

// RNA values of one gene grouped by sample and cell type, like the bundled locus expression.
function groupExpression(values, cells) {
  const result = {};
  for (const cell of cells) {
    if (!cell.celltype) continue;
    for (const key of ["All samples", cell.sample]) (((result[key] ??= {})[cell.celltype] ??= []).push(values[cell.index] ?? 0));
  }
  return result;
}

export default function LocusBrowser({ apiBase, loci, coverage, expressionByGene, cells, genes }) {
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
  const [loading, setLoading] = useState("");
  const [suggestions, setSuggestions] = useState(null);
  const [rnaNote, setRnaNote] = useState("");
  const [fetchedRna, setFetchedRna] = useState({});
  const request = useRef(null);
  const api = `${apiBase}/api/multiome/neurog2`;
  useEffect(() => () => request.current?.abort(), []);
  // Gene suggestions for the whole annotation; without the track API the bundled names are offered.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchJson(`${api}/loci?q=${encodeURIComponent(query.trim())}`, controller.signal)
        .then((body) => setSuggestions(body.genes))
        .catch(() => { if (!controller.signal.aborted) setSuggestions(null); });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, query]);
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
    return order.flatMap((name) => item.tracks.filter((track) => track.name === name && track.sample === sample))
      .map((track) => ({ ...track, values: trackValues(track) }));
  }

  function renderTracks(item, compact = false) {
    const tracks = tracksFor(item, compact);
    if (!tracks.length) return <p className="multiome-note">No eligible cells in this group.</p>;
    const rna = expression[sample]?.[item.gene] ?? fetchedRna[item.gene]?.[sample];
    return <CoveragePlot key={`${item.gene}:${reset}`} locus={item} expression={rna}
      tracks={tracks} binSize={coverage.binSize} compact={compact} dragMode={dragMode}
      range={compact ? undefined : range} />;
  }

  // Every gene drawn in an exported window can be searched; neighbours open centred on themselves.
  const neighbours = useMemo(() => {
    const found = new Map();
    for (const item of loci) {
      for (const gene of item.genes ?? []) {
        if (!found.has(gene.name.toLowerCase())) found.set(gene.name.toLowerCase(), { item, gene });
      }
    }
    return found;
  }, [loci]);

  function open(match, nextRange = null) {
    setError("");
    setRnaNote("");
    setLocus(match);
    setRange(nextRange);
    setReset((value) => value + 1);
    setView("locus");
  }

  // Genes and intervals inside the bundled windows, used when the track API is unavailable.
  function openBundled(term, interval) {
    const neighbour = neighbours.get(term.toLowerCase());
    if (neighbour) {
      const { start, end } = neighbour.gene;
      const flank = Math.max(10_000, (end - start) * 0.4);
      open(neighbour.item, [start - flank, end + flank]);
      return true;
    }
    const match = interval && loci.find((item) => item.chromosome.toLowerCase() === interval[1].toLowerCase() &&
      Number(interval[2]) >= item.start && Number(interval[3]) <= item.end && Number(interval[2]) < Number(interval[3]));
    if (match) open(match, [Number(interval[2]), Number(interval[3])]);
    return Boolean(match);
  }

  async function search(event) {
    event.preventDefault();
    const term = query.trim().replaceAll(",", "");
    if (!term) return;
    request.current?.abort();
    setLoading("");
    const own = loci.find((item) => item.gene.toLowerCase() === term.toLowerCase());
    if (own) {
      open(own);
      return;
    }
    const interval = /^([^:\s]+)[:-](\d+)[-:](\d+)$/.exec(term);
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError("");
    setLoading(term);
    try {
      const region = interval ? `${interval[1]}:${interval[2]}-${interval[3]}` : term;
      const found = await fetchJson(`${api}/locus/${encodeURIComponent(region)}`, signal);
      let note = "";
      if (found.isGene && !expression["All samples"]?.[found.gene] && !fetchedRna[found.gene]) {
        try {
          const rna = await fetchJson(`${api}/feature/rna/${encodeURIComponent(found.gene)}`, signal);
          const grouped = groupExpression(rna.values, cells);
          setFetchedRna((current) => ({ ...current, [found.gene]: grouped }));
        } catch (failure) {
          if (signal.aborted) return;
          note = failure.status === 404 ? `${found.gene} is not in the SCT RNA data, so only its tracks are shown.`
            : `RNA expression for ${found.gene} could not be loaded.`;
        }
      }
      if (signal.aborted) return;
      open(found);
      setRnaNote(note);
    } catch (failure) {
      if (signal.aborted) return;
      if ((failure.status === 404 || failure.status === 422) && failure.message && failure.message !== "Not Found") setError(`${failure.message}.`);
      else if (!openBundled(term, interval)) setError("Tracks for this gene or interval could not be loaded.");
    } finally {
      if (request.current === controller) setLoading("");
    }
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
              <input list="multiome-loci" value={query} placeholder="Any gene or chr10:87480000-87500000"
                onChange={(event) => setQuery(event.target.value)} /></span>
          </label>
          <datalist id="multiome-loci">{(suggestions ?? [...new Set([...loci.map(({ gene }) => gene),
            ...[...neighbours.values()].map(({ gene }) => gene.name)])]).map((name) => <option key={name} value={name} />)}</datalist>
          <button type="submit" className="multiome-primary" disabled={Boolean(loading)}>{loading ? "Loading…" : "Go"}</button>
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
          <p>CPM = fragment ends in a bin divided by all genome-wide fragment ends from that group, multiplied by one million. Two ends are counted per fragment record. The binning uses the original indexed ATAC fragments, with no interpolation or smoothing. Tracks in a plot share one CPM scale, fitted to the bins in view.</p>
          <p>Coordinates are 1-based and inclusive. Gene models combine annotated exons across transcripts from the reference GTF. Arrows show the annotated strand. Zoom and pan are limited to the exported window around each gene.</p>
        </details>
      </div>
      {view === "selected" ? <>
        <p className="multiome-note">ATAC coverage (CPM) and SCT RNA expression for the selected sample. Tracks in a panel share one scale, fitted to the region in view. Drag a panel to move along the genome. Percentages show cells with nonzero RNA. {DOT_NOTE}</p>
        <div className="multiome-locus-grid">{selectedLoci.map((item) => (
          <section key={item.gene} className="multiome-panel multiome-locus-panel">
            <header className="multiome-panel-head">
              <h3>{item.gene}</h3>
              <span className="multiome-chip">{item.chromosome}:{(item.view ?? [item.start])[0].toLocaleString()}–{(item.view ?? [0, item.end])[1].toLocaleString()}</span>
            </header>
            {renderTracks(item, true)}
          </section>
        ))}</div>
      </> : <section className="multiome-panel">
        <header className="multiome-panel-head">
          <h2>{locus.gene}</h2>
          <span className="multiome-panel-status">Cell-type pseudobulk coverage (CPM) · exported window {locus.chromosome}:{locus.start.toLocaleString()}–{locus.end.toLocaleString()}{locus.isGene !== false && !rnaNote && " · SCT RNA percentages show cells with nonzero expression"}</span>
        </header>
        {rnaNote ? <p className="multiome-note">{rnaNote}</p>
          : locus.isGene !== false && <p className="multiome-note">{DOT_NOTE}</p>}
        {!locus.links?.length && <p className="multiome-note">No peak–gene links in this locus export.</p>}
        {renderTracks(locus)}
      </section>}
    </div>
  );
}
