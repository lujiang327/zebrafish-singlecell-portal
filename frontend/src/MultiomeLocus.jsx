import React, { useEffect, useRef, useState } from "react";
import Plotly from "plotly.js-dist-min";
import { Search } from "lucide-react";

const TRACK_COLORS = {
  MG: "#006bac", MGPC: "#43a5a1", AC: "#c42342", BC: "#7967b3", Rod: "#687885", Cones: "#e68a00",
};
const TRACK_ORDER = Object.keys(TRACK_COLORS);

export default function LocusBrowser({ loci }) {
  const initial = loci.find(({ gene }) => gene === "Ascl1") ?? loci[0];
  const [locus, setLocus] = useState(initial);
  const [range, setRange] = useState(null);
  const [query, setQuery] = useState(initial.gene);
  const [error, setError] = useState("");
  const ref = useRef(null);

  function search(event) {
    event.preventDefault();
    const term = query.trim().replaceAll(",", "");
    const interval = /^(chr[^:\s-]+)[:-](\d+)[-:](\d+)$/i.exec(term);
    const match = loci.find((item) => item.gene.toLowerCase() === term.toLowerCase()) ??
      (interval && loci.find((item) => item.chromosome === interval[1] &&
        Number(interval[2]) >= item.start && Number(interval[3]) <= item.end &&
        Number(interval[2]) < Number(interval[3])));
    if (!match) {
      setError("This gene or genomic interval is outside the exported preview loci.");
      return;
    }
    setError("");
    setLocus(match);
    setRange(interval ? [Number(interval[2]), Number(interval[3])] : null);
  }

  useEffect(() => {
    const node = ref.current;
    return () => Plotly.purge(node);
  }, []);

  useEffect(() => {
    const tracks = [...locus.tracks].sort((a, b) => TRACK_ORDER.indexOf(a.name) - TRACK_ORDER.indexOf(b.name));
    const max = Math.max(0.001, ...tracks.flatMap(({ values }) => values.filter(Number.isFinite)));
    const band = 1.15;
    const rows = tracks.map((_, index) => (tracks.length - index) * band);
    const traces = tracks.flatMap(({ name, values }, index) => {
      const x = values.map((_, bin) => locus.start + (bin + 0.5) * (locus.end - locus.start + 1) / values.length);
      const baseline = rows[index];
      return [
        { type: "scatter", mode: "lines", x, y: x.map(() => baseline), hoverinfo: "skip", line: { color: "#a2aeb4", width: 1 } },
        { type: "scatter", name, mode: "lines", x, y: values.map((v) => baseline + (v ?? 0) / max),
          customdata: values, line: { color: TRACK_COLORS[name] ?? "#156b71", width: 1 }, fill: "tonexty",
          hovertemplate: "%{x:,.0f} bp<br>%{customdata:.3f} CPM<extra>%{fullData.name}</extra>" },
      ];
    });
    const blocks = (intervals, y, color) => intervals.map(([x0, x1]) => ({
      type: "rect", x0, x1, y0: y - 0.10, y1: y + 0.10, fillcolor: color, line: { width: 0 },
    }));
    const geneY = 0.12;
    const peakY = 0.57;
    const shapes = [
      { type: "line", x0: locus.geneStart, x1: locus.geneEnd, y0: geneY, y1: geneY, line: { color: "#31496a", width: 2 } },
      ...blocks(locus.exons ?? [], geneY, "#31496a"),
      ...blocks(locus.peaks ?? [], peakY, "#748794"),
    ];
    for (const link of locus.links ?? []) {
      const x = Array.from({ length: 25 }, (_, index) => link[0] + (link[1] - link[0]) * index / 24);
      traces.push({ type: "scatter", mode: "lines", x,
        y: x.map((_, index) => peakY + 0.35 * Math.sin(Math.PI * index / 24)),
        line: { color: "#a76b24", width: 1.5 }, name: "Peak–gene link" });
    }
    Plotly.react(ref.current, traces, {
      height: 570, showlegend: false, hovermode: "closest", shapes,
      margin: { l: 90, r: 18, t: 10, b: 55 },
      xaxis: { range: range ?? [locus.start, locus.end], title: `${locus.chromosome} position (bp)`, tickformat: ",d", showgrid: false },
      yaxis: { range: [-0.12, rows[0] + 1.1], fixedrange: true, showgrid: false, zeroline: false,
        tickvals: [...rows.map((row) => row + 0.34), peakY, geneY],
        ticktext: [...tracks.map(({ name }) => name), "ATAC peaks", locus.gene] },
    }, { responsive: true, displaylogo: false, scrollZoom: true, toImageButtonOptions: { filename: `${locus.gene}-atac-coverage` } });
  }, [locus, range]);

  return (
    <section className="multiome-panel multiome-summary">
      <h2>Chromatin accessibility</h2>
      <form className="multiome-controls" onSubmit={search}>
        <label>Gene, peak ID, or genomic interval
          <input list="multiome-loci" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <datalist id="multiome-loci">{loci.map(({ gene }) => <option key={gene} value={gene} />)}</datalist>
        <button type="submit" aria-label="Search locus" title="Search locus"><Search size={16} /></button>
      </form>
      {error && <p role="alert">{error}</p>}
      <p>{locus.chromosome}:{locus.start.toLocaleString()}–{locus.end.toLocaleString()} · Cell-type coverage (CPM) · Shared vertical scale</p>
      {!locus.links?.length && <p>No peak–gene links in this locus export.</p>}
      <div ref={ref} aria-label="ATAC locus coverage tracks" />
    </section>
  );
}
