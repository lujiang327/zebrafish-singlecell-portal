import React, { useEffect, useRef, useState } from "react";
import { PLOT_LOOK, plotPurge, plotReact } from "./plotlySafe";
import { ArrowLeft, AudioLines, Dna, Fingerprint, LayoutGrid, Search } from "lucide-react";
import LocusBrowser from "./MultiomeLocus";

const SAMPLE_COLORS = ["#006bac", "#e68a00", "#248560", "#a3508c"];
const CLUSTER_COLORS = ["#006bac", "#43a5a1", "#a3508c", "#e68a00", "#c42342", "#687885", "#7967b3"];
const CELL_TYPE_COLORS = {
  MG: "#006bac", MGPC: "#43a5a1", AC: "#c42342", BC: "#7967b3", Rod: "#687885", Cones: "#e68a00",
};
const CELL_TYPE_ORDER = Object.keys(CELL_TYPE_COLORS);
const RNA_COLORS = [[0, "#e9edf0"], [0.14, "#f7b79f"], [0.5, "#e64f36"], [1, "#981f22"]];
const AXIS = { linecolor: "#cbd5e1", tickcolor: "#cbd5e1", gridcolor: "#eef2f6", zeroline: false };
const sampleLabel = (name) => name === "Control" ? "mScarlet3 (control)" : name.replaceAll("_", " ");

const FEATURE_NOUNS = { rna: "gene", activity: "gene", motif: "motif" };
const featureCache = new Map();
const featureLabel = ({ id, name }) => name && name !== id ? `${name} (${id})` : id;

// Values for one gene or motif, in export cell order (cell.index). Fetched from the API on demand and
// cached; when the API has no feature data, falls back to the values bundled in the page exports.
function useFeature(apiBase, kind, id, fallback) {
  const key = id ? `${kind}:${id.toLowerCase()}` : null;
  const [state, setState] = useState({ key: null });
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  useEffect(() => {
    if (!key) return undefined;
    if (featureCache.has(key)) {
      setState({ key, ...featureCache.get(key) });
      return undefined;
    }
    const controller = new AbortController();
    fetch(`${apiBase}/api/multiome/neurog2/feature/${kind}/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw response.status;
        return response.json();
      })
      .then((body) => {
        const entry = { id: body.id, name: body.name, values: body.values };
        featureCache.set(key, entry);
        setState({ key, ...entry });
      })
      .catch((status) => {
        if (controller.signal.aborted) return;
        const values = fallbackRef.current?.(id);
        if (values) setState({ key, id, name: id, values });
        else setState({ key, error: status === 404
          ? `${id} has no ${kind === "activity" ? "ATAC gene activity" : kind === "rna" ? "RNA" : "motif"} data.`
          : "This feature could not be loaded." });
      });
    return () => controller.abort();
  }, [apiBase, kind, id, key]);
  // While a new feature loads, keep the previous values so plots are not torn down mid-render.
  return state.key === key ? state : { loading: Boolean(key), id: state.id, name: state.name, values: state.values };
}

// Type-to-search box for genes or motifs. Suggestions come from the API (motifs match TF name or JASPAR ID);
// without the API it offers the bundled features only.
function FeatureSearch({ apiBase, kind, label, chosen, onChoose, onError, bundled }) {
  const [query, setQuery] = useState(chosen ? featureLabel(chosen) : "");
  const [options, setOptions] = useState(bundled);
  const [apiReady, setApiReady] = useState(true);
  useEffect(() => { if (chosen) setQuery(featureLabel(chosen)); }, [chosen?.id, chosen?.name]);

  async function search(term, limit = 20) {
    if (!apiReady) {
      const lower = term.toLowerCase();
      return bundled.filter((option) => featureLabel(option).toLowerCase().includes(lower));
    }
    try {
      const response = await fetch(`${apiBase}/api/multiome/neurog2/features?kind=${kind}&limit=${limit}&q=${encodeURIComponent(term)}`);
      if (!response.ok) throw new Error(String(response.status));
      return (await response.json()).features;
    } catch {
      setApiReady(false);
      const lower = term.toLowerCase();
      return bundled.filter((option) => featureLabel(option).toLowerCase().includes(lower));
    }
  }

  useEffect(() => {
    const term = query.trim();
    const timer = setTimeout(() => {
      search(term).then((found) => {
        setOptions(found);
        const match = term && exact(term, found);
        if (match && match.id !== chosen?.id) {
          onError("");
          onChoose(match);
        }
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [query, apiReady]);

  const exact = (term, list) => {
    const lower = term.trim().toLowerCase();
    return list.find((option) => [option.id, option.name, featureLabel(option)]
      .some((value) => value?.toLowerCase() === lower));
  };

  async function choose(term = query) {
    if (!term.trim()) return;
    const found = exact(term, options) ?? exact(term, await search(term.trim(), 50));
    if (found) {
      onError("");
      onChoose(found);
      setQuery(featureLabel(found));
      return;
    }
    const hints = (await search(term.trim(), 5)).map(featureLabel);
    onError(`No ${FEATURE_NOUNS[kind]} named "${term.trim()}" in this export.${hints.length ? ` Did you mean ${hints.join(", ")}?` : ""}`);
  }

  const listId = `multiome-${kind}-options`;
  return <label className="multiome-search">{label}
    <span className="multiome-search-field"><Search size={15} aria-hidden="true" />
    <input list={listId} value={query} placeholder={`Type a ${FEATURE_NOUNS[kind]}`} autoComplete="off"
      onChange={(event) => {
        setQuery(event.target.value);
        if (exact(event.target.value, options)) choose(event.target.value);
      }}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); choose(); } }}
      onBlur={() => choose()} /></span>
    <datalist id={listId}>{options.map((option) => <option key={option.id} value={featureLabel(option)} />)}</datalist>
  </label>;
}

function axisRange(cells, axis) {
  const values = cells.map((cell) => cell[axis]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = (max - min) * 0.05 || 1;
  return [min - padding, max + padding];
}

function Embedding({ label, assay, values, allCells, cells, selectedCell, onSelect, status }) {
  const nodeRef = useRef(null);
  const motif = assay === "motif";
  useEffect(() => {
    const node = nodeRef.current;
    return () => plotPurge(node);
  }, []);

  useEffect(() => {
    const node = nodeRef.current;
    if (!values) {
      plotPurge(node);
      return undefined;
    }
    const value = (cell) => values[cell.index] ?? 0;
    const selected = cells.find((cell) => cell.id === selectedCell);
    const allValues = allCells.map(value);
    const colorMax = motif ? Math.max(1, ...allValues.map(Math.abs)) : Math.max(1, ...allValues);
    const plotted = motif ? cells : [...cells].sort((a, b) => value(a) - value(b));
    const traces = [{
      type: "scattergl",
      mode: "markers",
      x: plotted.map((cell) => cell.x),
      y: plotted.map((cell) => cell.y),
      customdata: plotted.map((cell) => [cell.id, cell.group, value(cell), sampleLabel(cell.sample)]),
      hovertemplate: "%{customdata[0]}<br>%{customdata[1]}<br>%{customdata[3]}<br>%{customdata[2]:.2f}<extra></extra>",
      marker: {
        size: 4,
        color: plotted.map(value),
        colorscale: motif ? [[0, "#2166ac"], [0.5, "#f1f5f9"], [1, "#b2182b"]]
          : RNA_COLORS,
        cmin: motif ? -colorMax : 0,
        cmax: colorMax,
        showscale: true,
        colorbar: { thickness: 10, len: 0.6, outlinewidth: 0, title: { text: motif ? "z-score" : assay === "activity" ? "counts" : "log1p", side: "top" } },
      },
      showlegend: false,
    }];
    if (selected) {
      traces.push({
        type: "scatter", mode: "markers", x: [selected.x], y: [selected.y],
        hoverinfo: "skip", showlegend: false,
        marker: { size: 14, symbol: "circle-open", color: "#111827", line: { width: 2 } },
      });
    }
    plotReact(node, traces, {
      ...PLOT_LOOK,
      autosize: true,
      uirevision: "multiome-preview",
      margin: { l: 50, r: 26, t: 16, b: 45 },
      xaxis: { ...AXIS, title: "WNN UMAP 1", range: axisRange(allCells, "x"), showgrid: false },
      yaxis: { ...AXIS, title: "WNN UMAP 2", range: axisRange(allCells, "y"), showgrid: false },
    }, { responsive: true, displaylogo: false, displayModeBar: false });
    const click = (event) => {
      const id = event.points[0]?.customdata?.[0];
      if (id) onSelect(id);
    };
    node.on("plotly_click", click);
    return () => node.removeListener?.("plotly_click", click);
  }, [allCells, assay, cells, motif, onSelect, selectedCell, values]);

  const [title, feature] = label.split(" · ");
  return (
    <section className="multiome-panel">
      <header className="multiome-panel-head">
        <h2>{title}</h2>
        {feature && <span className="multiome-chip">{feature}</span>}
        {status && <span className="multiome-panel-status">{status}</span>}
      </header>
      <div className="multiome-embedding" ref={nodeRef} aria-label={label} />
    </section>
  );
}

function MotifDistribution({ cells, values, samples, groups, groupLabel }) {
  const plotRef = useRef(null);

  useEffect(() => {
    const node = plotRef.current;
    return () => plotPurge(node);
  }, []);

  useEffect(() => {
    const node = plotRef.current;
    if (!cells.length || !values) {
      plotPurge(node);
      return;
    }
    const traces = samples.flatMap((sample, index) => {
      const members = cells.filter((cell) => cell.sample === sample);
      if (!members.length) return [];
      return [{
        type: "box",
        name: sampleLabel(sample),
        x: members.map((cell) => cell.group),
        y: members.map((cell) => values[cell.index] ?? 0),
        marker: { color: SAMPLE_COLORS[index % SAMPLE_COLORS.length] },
        boxpoints: false,
      }];
    });
    plotReact(node, traces, {
      ...PLOT_LOOK,
      boxmode: "group",
      margin: { l: 62, r: 18, t: 16, b: 90 },
      xaxis: { ...AXIS, title: groupLabel, type: "category", categoryorder: "array", categoryarray: groups, showgrid: false },
      yaxis: { ...AXIS, title: "chromVAR z-score", zeroline: true, zerolinecolor: "#94a3b8", automargin: true },
      legend: { orientation: "h", y: -0.19 },
      showlegend: true,
    }, { responsive: true, displaylogo: false });
  }, [cells, values, groups, groupLabel, samples]);

  return (
    <section className="multiome-panel">
      <header className="multiome-panel-head"><h2>Motif scores by {groupLabel.toLowerCase()} and sample</h2></header>
      {!cells.length && <p className="multiome-note">No cells match the selected filters.</p>}
      <div className="multiome-embedding" ref={plotRef} aria-label="chromVAR motif score distribution" />
    </section>
  );
}

function ExpressionSummary({ cells, columns, samples, groups, groupLabel }) {
  const genes = columns.map(({ gene }) => gene);
  const [kind, setKind] = useState("dot");
  const nodeRef = useRef(null);

  useEffect(() => {
    const node = nodeRef.current;
    return () => plotPurge(node);
  }, []);

  useEffect(() => {
    const node = nodeRef.current;
    if (!cells.length) {
      plotPurge(node);
      return;
    }
    const populations = groups.flatMap((group) => samples.flatMap((sample) => {
      const members = cells.filter((cell) => cell.group === group && cell.sample === sample);
      if (!members.length) return [];
      const values = columns.map(({ gene, value }) => {
        const sum = members.reduce((total, cell) => total + value(cell), 0);
        const detected = members.filter((cell) => value(cell) > 0).length;
        return { gene, mean: sum / members.length, pct: 100 * detected / members.length };
      });
      return [{ label: `${group} / ${sampleLabel(sample)}`, count: members.length, values }];
    }));
    const labels = populations.map((population) => population.label);
    const points = populations.flatMap(({ label, count, values }) =>
      values.map((value) => ({ ...value, label, count })));
    const max = Math.max(0.001, ...points.map((point) => point.mean));
    const colorbar = { title: { text: "Mean SCT", side: "top" }, thickness: 10, len: 0.6, outlinewidth: 0 };
    const hover = ({ mean, pct }, count) =>
      `Mean SCT: ${mean.toFixed(3)}<br>Detected: ${pct.toFixed(1)}%<br>Cells: ${count}`;
    const trace = kind === "heatmap" ? {
      type: "heatmap", x: genes, y: labels,
      z: populations.map(({ values }) => values.map(({ mean }) => mean)),
      text: populations.map(({ values, count }) => values.map((value) => hover(value, count))),
      zmin: 0, zmax: max, colorscale: RNA_COLORS, colorbar, xgap: 1, ygap: 1,
      hovertemplate: "%{x}<br>%{y}<br>%{text}<extra></extra>",
    } : {
      type: "scatter", mode: "markers",
      x: points.map(({ gene }) => gene), y: points.map(({ label }) => label),
      text: points.map((point) => hover(point, point.count)),
      hovertemplate: "%{x}<br>%{y}<br>%{text}<extra></extra>",
      marker: {
        color: points.map(({ mean }) => mean),
        size: points.map(({ pct }) => pct ? 16 * Math.sqrt(pct / 100) : 0),
        cmin: 0, cmax: max, colorscale: RNA_COLORS, colorbar, showscale: true,
        line: { color: "#94a3b8", width: 0.5 },
      },
    };
    plotReact(node, [trace], {
      ...PLOT_LOOK,
      height: Math.max(320, labels.length * 23 + 90),
      margin: { l: 10, r: 28, t: 12, b: 55 },
      xaxis: { ...AXIS, type: "category", categoryorder: "array", categoryarray: genes, showgrid: kind === "dot", gridcolor: "#f1f5f9" },
      yaxis: { ...AXIS, type: "category", categoryorder: "array", categoryarray: labels,
        autorange: "reversed", automargin: true, showgrid: kind === "dot", gridcolor: "#f1f5f9" },
    }, { responsive: true, displaylogo: false, toImageButtonOptions: { filename: `neurog2-multiome-${kind}` } });
  }, [cells, columns, groups, kind, samples]);

  return (
    <section className="multiome-panel multiome-summary">
      <header className="multiome-panel-head">
        <h2>RNA expression by {groupLabel.toLowerCase()} and sample</h2>
        <div className="multiome-tabs multiome-tabs-small" aria-label="Expression summary type">
          <button type="button" aria-pressed={kind === "dot"} onClick={() => setKind("dot")}>Dot plot</button>
          <button type="button" aria-pressed={kind === "heatmap"} onClick={() => setKind("heatmap")}>Heatmap</button>
        </div>
      </header>
      <p className="multiome-note">Color: mean SCT expression across visible cells.{kind === "dot" && " Dot area: percentage of cells with expression above zero."}</p>
      {!cells.length && <p className="multiome-note">No cells match the selected filters.</p>}
      <div ref={nodeRef} aria-label={kind === "dot" ? "RNA expression dot plot" : "RNA expression heatmap"} />
    </section>
  );
}

function SampleOverview({ cells, allCells, samples, groups, groupLabel, groupBy }) {
  const plotRef = useRef(null);
  useEffect(() => {
    const node = plotRef.current;
    return () => plotPurge(node);
  }, []);
  useEffect(() => {
    const categories = groupBy === "celltype" ? groups : samples;
    plotReact(plotRef.current, categories.map((category, index) => {
      const points = cells.filter((cell) => cell[groupBy === "celltype" ? "group" : "sample"] === category);
      return {
        name: groupBy === "celltype" ? category : sampleLabel(category), type: "scattergl", mode: "markers",
        x: points.map((cell) => cell.x), y: points.map((cell) => cell.y),
        text: points.map((cell) => `${groupLabel}: ${cell.group}<br>${sampleLabel(cell.sample)}`),
        hovertemplate: "%{text}<extra>%{fullData.name}</extra>",
        marker: { size: 3, color: groupBy === "celltype" ? CELL_TYPE_COLORS[category] ?? "#84929d" : SAMPLE_COLORS[index % SAMPLE_COLORS.length] },
      };
    }), {
      ...PLOT_LOOK,
      margin: { l: 50, r: 20, t: 16, b: 65 },
      xaxis: { ...AXIS, title: "WNN UMAP 1", range: axisRange(allCells, "x"), showgrid: false },
      yaxis: { ...AXIS, title: "WNN UMAP 2", range: axisRange(allCells, "y"), showgrid: false },
      legend: { orientation: "h", y: -0.16, itemclick: false, itemdoubleclick: false, itemsizing: "constant" },
    }, { responsive: true, displaylogo: false, displayModeBar: false });
  }, [cells, allCells, samples, groups, groupLabel, groupBy]);

  const counts = samples.map((sample) => {
    const byGroup = new Map();
    for (const cell of cells) {
      if (cell.sample === sample) byGroup.set(cell.group, (byGroup.get(cell.group) ?? 0) + 1);
    }
    return byGroup;
  });
  const totals = counts.map((byGroup) => [...byGroup.values()].reduce((sum, value) => sum + value, 0));
  const format = (count, total) => total ? `${count.toLocaleString()} (${(100 * count / total).toFixed(1)}%)` : "0";

  return (
    <div className="multiome-grid">
      <section className="multiome-panel">
        <header className="multiome-panel-head"><h2>UMAP by {groupBy === "celltype" ? "cell type" : "sample"}</h2></header>
        <div className="multiome-embedding" ref={plotRef} aria-label="WNN overview UMAP" />
      </section>
      <section className="multiome-panel">
        <header className="multiome-panel-head"><h2>{groupLabel} composition</h2></header>
        <p className="multiome-note">Percentages are within each visible sample.</p>
        <div className="multiome-counts">
          <table>
            <thead><tr><th scope="col">{groupLabel}</th>{samples.map((sample) =>
              <th key={sample} scope="col">{sampleLabel(sample)}</th>)}</tr></thead>
            <tbody>{groups.filter((group) => counts.some((byGroup) => byGroup.has(group))).map((group, index) => (
              <tr key={group}>
                <th scope="row"><span className="multiome-swatch" aria-hidden="true"
                  style={{ background: CELL_TYPE_COLORS[group] ?? CLUSTER_COLORS[index % CLUSTER_COLORS.length] }} />{group}</th>
                {samples.map((sample, column) => {
                  const count = counts[column].get(group) ?? 0;
                  const total = totals[column];
                  const fraction = total ? count / total : 0;
                  return <td key={sample}>
                    <span className="multiome-composition-value">{format(count, total)}</span>
                    <span className="multiome-composition-track" aria-hidden="true"><span style={{
                      width: `${fraction * 100}%`, background: CELL_TYPE_COLORS[group] ?? CLUSTER_COLORS[index % CLUSTER_COLORS.length],
                    }} /></span>
                  </td>;
                })}
              </tr>
            ))}</tbody>
            <tfoot><tr><th scope="row">Total</th>{totals.map((total, index) =>
              <td key={samples[index]}>{total.toLocaleString()}</td>)}</tr></tfoot>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function MultiomePreview({ apiBase }) {
  const [data, setData] = useState(null);
  const [atac, setAtac] = useState(null);
  const [atacError, setAtacError] = useState(false);
  const [gene, setGene] = useState({ id: "Ascl1", name: "Ascl1" });
  const [motif, setMotif] = useState(null);
  const [searchError, setSearchError] = useState("");
  const [error, setError] = useState(false);
  const [group, setGroup] = useState("");
  const [groupPreference, setGroupBy] = useState("celltype");
  const [sample, setSample] = useState("");
  const [view, setView] = useState("overview");
  const [selectedCell, setSelectedCell] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const base = `${apiBase}/api/multiome/neurog2`;
    fetch(import.meta.env.DEV ? "/__local/neurog2-multiome.json" : `${base}/embedding`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Preview export unavailable");
        return response.json();
      })
      .then((data) => setData({
        ...data,
        shared: Number(data.shared),
        cells: data.cells.map(({ id, group, sample, x, y, ...values }, index) => ({
          ...values,
          index,
          id: String(id),
          group: String(group),
          sample: String(sample),
          x: -Number(x),
          y: -Number(y),
        })),
      }))
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    fetch(import.meta.env.DEV ? "/__local/neurog2-atac.json" : `${base}/atac`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("ATAC export unavailable");
        return response.json();
      })
      .then(setAtac)
      .catch(() => { if (!controller.signal.aborted) setAtacError(true); });
    return () => controller.abort();
  }, [apiBase]);
  const hasCellTypes = Boolean(data?.cells.some((cell) => cell.celltype));
  const groupBy = hasCellTypes ? groupPreference : "cluster";
  const groupLabel = groupBy === "celltype" ? "Cell type" : "WNN cluster";
  const allCells = React.useMemo(() => groupBy === "celltype"
    ? data?.cells.map((cell) => ({ ...cell, group: cell.celltype || "Unassigned" }))
    : data?.cells, [data, groupBy]);
  const groups = React.useMemo(() => {
    const values = [...new Set(allCells?.map((cell) => cell.group))];
    if (groupBy === "celltype") {
      return [...CELL_TYPE_ORDER.filter((name) => values.includes(name)),
        ...values.filter((name) => !CELL_TYPE_ORDER.includes(name))];
    }
    return values.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [allCells, groupBy]);
  const samples = React.useMemo(() => [...new Set(data?.cells.map((cell) => cell.sample))].sort(), [data]);
  const cellTypeCount = React.useMemo(() => new Set(data?.cells.map((cell) => cell.celltype).filter(Boolean)).size, [data]);
  const cells = React.useMemo(() => allCells?.filter((cell) =>
    (!group || cell.group === group) && (!sample || cell.sample === sample)), [allCells, group, sample]);

  // Values bundled in the page exports, used when the feature API is unavailable.
  const bundledRna = (id) => {
    const index = data?.features.rna.findIndex((name) => name.toLowerCase() === id.toLowerCase());
    return index >= 0 ? data.cells.map((cell) => cell.rna[index]) : null;
  };
  const bundledActivity = (id) => {
    const row = atac?.activity?.find((item) => item.gene.toLowerCase() === id.toLowerCase());
    return row && atac.cells.length === data?.cells.length ? row.values : null;
  };
  // TF names for the bundled motifs (features.motifNames, parallel to features.motif); IDs when absent.
  const motifName = (id) => data?.features.motifNames?.[data.features.motif.indexOf(id)] || id;
  const bundledMotif = (id) => {
    const index = data?.features.motif.findIndex((name) => name.toLowerCase() === id.toLowerCase());
    return index >= 0 ? data.cells.map((cell) => cell.motif[index]) : null;
  };
  const activeMotif = motif ?? (data ? { id: data.features.motif[0], name: motifName(data.features.motif[0]) } : null);
  const rna = useFeature(apiBase, "rna", data && view === "activity" ? gene.id : null, bundledRna);
  const activity = useFeature(apiBase, "activity", data && view === "activity" ? gene.id : null, bundledActivity);
  const motifValues = useFeature(apiBase, "motif", data && view === "motifs" ? activeMotif?.id : null, bundledMotif);
  const shownMotif = motifValues.values
    ? { id: motifValues.id, name: motifValues.name !== motifValues.id ? motifValues.name : motifName(motifValues.id) }
    : activeMotif;
  const status = (feature) => feature.loading ? "Loading…" : feature.error;
  const summaryColumns = React.useMemo(() => {
    if (!data) return [];
    const columns = data.features.rna.map((name, index) => ({ gene: name, value: (cell) => cell.rna[index] }));
    if (rna.values && !data.features.rna.some((name) => name.toLowerCase() === rna.id.toLowerCase())) {
      const values = rna.values;
      columns.push({ gene: rna.id, value: (cell) => values[cell.index] ?? 0 });
    }
    return columns;
  }, [data, rna.id, rna.values]);
  const changeView = (next) => { setView(next); setSearchError(""); };

  return (
    <main className="portal-shell multiome-shell">
      <header className="study-header">
        <div className="study-title-block">
          <p className="eyebrow">Single Cell Portal</p>
          <a className="back-link" href="/study/neurog2-retinal-reprogramming"><ArrowLeft size={15} /> Neurog2-9SA study</a>
          <h1>Neurog2 Multiome {import.meta.env.DEV && <span className="multiome-badge">Local review</span>}</h1>
          <p>Paired single-nucleus RNA and ATAC profiles from the same cells, integrated on a Harmony WNN UMAP.
            {data && data.shared !== data.cells.length && ` Showing ${data.cells.length.toLocaleString()} of ${data.shared.toLocaleString()} matched cells.`}</p>
          {!data && <p className="multiome-note">{error ? "Multiome data is unavailable." : "Loading Multiome…"}</p>}
        </div>
        {data && <div className="study-header-stats">
          <div><strong>{data.cells.length.toLocaleString()}</strong><span>Cells</span></div>
          <div><strong>{samples.length}</strong><span>Samples</span></div>
          {hasCellTypes && <div><strong>{cellTypeCount}</strong><span>Cell types</span></div>}
        </div>}
      </header>
      {data && <div className="multiome-preview">
      <nav className="multiome-tabs multiome-views" aria-label="Multiome view">
        <button type="button" aria-pressed={view === "overview"} onClick={() => changeView("overview")}><LayoutGrid size={16} aria-hidden="true" />Overview</button>
        <button type="button" aria-pressed={view === "activity"} onClick={() => changeView("activity")}><Dna size={16} aria-hidden="true" />RNA and ATAC</button>
        <button type="button" aria-pressed={view === "coverage"} onClick={() => changeView("coverage")}><AudioLines size={16} aria-hidden="true" />Accessibility tracks</button>
        <button type="button" aria-pressed={view === "motifs"} onClick={() => changeView("motifs")}><Fingerprint size={16} aria-hidden="true" />Motif activity</button>
      </nav>
      {view !== "coverage" && <div className="multiome-controls multiome-toolbar">
        {view === "activity" && <FeatureSearch apiBase={apiBase} kind="rna" label="Gene" chosen={gene}
          onChoose={(option) => setGene(option)} onError={setSearchError}
          bundled={data.features.rna.map((name) => ({ id: name, name }))} />}
        {view === "motifs" && <FeatureSearch apiBase={apiBase} kind="motif" label="Motif (TF name or JASPAR ID)"
          chosen={shownMotif} onChoose={(option) => setMotif(option)} onError={setSearchError}
          bundled={data.features.motif.map((id) => ({ id, name: motifName(id) }))} />}
        <label>Sample
          <select value={sample} onChange={(event) => { setSample(event.target.value); setSelectedCell(null); }}>
            <option value="">All samples</option>
            {samples.map((name) => <option key={name} value={name}>{sampleLabel(name)}</option>)}
          </select>
        </label>
        {hasCellTypes && <label>Group by
          <select value={groupBy} onChange={(event) => { setGroupBy(event.target.value); setGroup(""); setSelectedCell(null); }}>
            <option value="cluster">WNN cluster</option>
            <option value="celltype">Cell type</option>
          </select>
        </label>}
        <label>{groupLabel}
          <select value={group} onChange={(event) => { setGroup(event.target.value); setSelectedCell(null); }}>
            <option value="">All {groupBy === "celltype" ? "cell types" : "clusters"}</option>
            {groups.map((name) => <option key={name}>{name}</option>)}
          </select>
        </label>
        <span className="multiome-count"><strong>{cells.length.toLocaleString()}</strong> visible cells</span>
        {(view === "activity" || view === "motifs") && selectedCell && <button type="button" onClick={() => setSelectedCell(null)}>Clear {selectedCell.toLowerCase()}</button>}
      </div>}
      {searchError && (view === "activity" || view === "motifs") && <p className="multiome-alert" role="alert">{searchError}</p>}
      {view === "overview" ? (
        <SampleOverview cells={cells} allCells={allCells} samples={samples} groups={groups} groupLabel={groupLabel} groupBy={groupBy} />
      ) : view === "activity" ? <>
        <div className="multiome-grid">
          <Embedding label={`RNA expression (SCT) · ${gene.id}`} assay="rna" values={rna.values} status={status(rna)}
            allCells={allCells} cells={cells} selectedCell={selectedCell} onSelect={setSelectedCell} />
          <Embedding label={`ATAC gene activity (promoter and gene body) · ${gene.id}`} assay="activity" values={activity.values}
            status={status(activity) || (!atac && !atacError ? "Loading…" : "")}
            allCells={allCells} cells={cells} selectedCell={selectedCell} onSelect={setSelectedCell} />
        </div>
        <ExpressionSummary cells={cells} columns={summaryColumns} samples={samples} groups={groups} groupLabel={groupLabel} />
      </>
      : view === "coverage" ? atac?.coverage?.source === "ATAC fragment ends" && atac.loci?.length
        ? <LocusBrowser apiBase={apiBase} loci={atac.loci} coverage={atac.coverage} expressionByGene={atac.locusExpression} cells={data.cells} genes={data.features.rna} />
        : <p className="multiome-note">{atac || atacError ? "A verified accessibility track export is required." : "Loading accessibility tracks…"}</p>
      : <div className="multiome-grid">
        <Embedding label={`chromVAR motif activity · ${featureLabel(shownMotif)}`} assay="motif" values={motifValues.values}
          status={status(motifValues)} allCells={allCells} cells={cells} selectedCell={selectedCell} onSelect={setSelectedCell} />
        <MotifDistribution cells={cells} values={motifValues.values} samples={samples} groups={groups} groupLabel={groupLabel} />
      </div>}
      </div>}
    </main>
  );
}
