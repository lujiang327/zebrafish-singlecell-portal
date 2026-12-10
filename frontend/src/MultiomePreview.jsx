import React, { useEffect, useRef, useState } from "react";
import Plotly from "plotly.js-dist-min";
import { ArrowLeft } from "lucide-react";
import LocusBrowser from "./MultiomeLocus";

const SAMPLE_COLORS = ["#006bac", "#e68a00", "#248560", "#a3508c"];
const CLUSTER_COLORS = ["#006bac", "#43a5a1", "#a3508c", "#e68a00", "#c42342", "#687885", "#7967b3"];
const CELL_TYPE_COLORS = {
  MG: "#006bac", MGPC: "#43a5a1", AC: "#c42342", BC: "#7967b3", Rod: "#687885", Cones: "#e68a00",
};
const CELL_TYPE_ORDER = Object.keys(CELL_TYPE_COLORS);
const RNA_COLORS = [[0, "#e9edf0"], [0.14, "#f7b79f"], [0.5, "#e64f36"], [1, "#981f22"]];
const sampleLabel = (name) => name === "Control" ? "mScarlet3 (control)" : name.replaceAll("_", " ");

function axisRange(cells, axis) {
  const values = cells.map((cell) => cell[axis]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = (max - min) * 0.05 || 1;
  return [min - padding, max + padding];
}

function Embedding({ label, assay, features, allCells, cells, selectedCell, onSelect, featureIndex }) {
  const nodeRef = useRef(null);
  const [choice, setChoice] = useState(0);
  const feature = featureIndex ?? choice;
  const motif = assay === "motif";
  useEffect(() => {
    const node = nodeRef.current;
    return () => Plotly.purge(node);
  }, []);

  useEffect(() => {
    const node = nodeRef.current;
    const selected = cells.find((cell) => cell.id === selectedCell);
    const allValues = allCells.map((cell) => cell[assay][feature]);
    const colorMax = motif ? Math.max(1, ...allValues.map(Math.abs)) : Math.max(1, ...allValues);
    const plotted = motif ? cells : [...cells].sort((a, b) => a[assay][feature] - b[assay][feature]);
    const traces = [{
      type: "scattergl",
      mode: "markers",
      x: plotted.map((cell) => cell.x),
      y: plotted.map((cell) => cell.y),
      customdata: plotted.map((cell) => [cell.id, cell.group, cell[assay][feature], sampleLabel(cell.sample)]),
      hovertemplate: "%{customdata[0]}<br>%{customdata[1]}<br>%{customdata[3]}<br>%{customdata[2]:.2f}<extra></extra>",
      marker: {
        size: 4,
        color: plotted.map((cell) => cell[assay][feature]),
        colorscale: motif ? [[0, "#2166ac"], [0.5, "#f1f5f9"], [1, "#b2182b"]]
          : RNA_COLORS,
        cmin: motif ? -colorMax : 0,
        cmax: colorMax,
        showscale: true,
        colorbar: { thickness: 11, len: 0.73, title: { text: motif ? "z-score" : assay === "activity" ? "counts" : "log1p" } },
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
    Plotly.react(node, traces, {
      autosize: true,
      uirevision: "multiome-preview",
      margin: { l: 50, r: 26, t: 28, b: 45 },
      xaxis: { title: "WNN UMAP 1", range: axisRange(allCells, "x"), showgrid: false, zeroline: false },
      yaxis: { title: "WNN UMAP 2", range: axisRange(allCells, "y"), showgrid: false, zeroline: false },
    }, { responsive: true, displaylogo: false, displayModeBar: false });
    const click = (event) => {
      const id = event.points[0]?.customdata?.[0];
      if (id) onSelect(id);
    };
    node.on("plotly_click", click);
    return () => node.removeListener?.("plotly_click", click);
  }, [allCells, assay, cells, feature, motif, onSelect, selectedCell]);

  return (
    <section className="multiome-panel">
      <label>{label}
        {featureIndex === undefined && <select value={feature} onChange={(event) => setChoice(Number(event.target.value))}>
          {features.map((name, index) => <option key={name} value={index}>{name}</option>)}
        </select>}
      </label>
      <div className="multiome-embedding" ref={nodeRef} aria-label={label} />
    </section>
  );
}

function MotifDistribution({ cells, featureIndex, samples, groups, groupLabel }) {
  const plotRef = useRef(null);

  useEffect(() => {
    const node = plotRef.current;
    return () => Plotly.purge(node);
  }, []);

  useEffect(() => {
    const node = plotRef.current;
    if (!cells.length) {
      Plotly.purge(node);
      return;
    }
    const traces = samples.flatMap((sample, index) => {
      const members = cells.filter((cell) => cell.sample === sample);
      if (!members.length) return [];
      return [{
        type: "box",
        name: sampleLabel(sample),
        x: members.map((cell) => cell.group),
        y: members.map((cell) => cell.motif[featureIndex]),
        marker: { color: SAMPLE_COLORS[index % SAMPLE_COLORS.length] },
        boxpoints: false,
      }];
    });
    Plotly.react(node, traces, {
      boxmode: "group",
      margin: { l: 62, r: 18, t: 22, b: 90 },
      xaxis: { title: groupLabel, type: "category", categoryorder: "array", categoryarray: groups, showgrid: false },
      yaxis: { title: "chromVAR z-score", zeroline: true, zerolinecolor: "#84929d", automargin: true },
      legend: { orientation: "h", y: -0.19 },
      showlegend: true,
    }, { responsive: true, displaylogo: false });
  }, [cells, featureIndex, groups, groupLabel, samples]);

  return (
    <section className="multiome-panel">
      <h2>Motif scores by {groupLabel.toLowerCase()} and sample</h2>
      {!cells.length && <p>No cells match the selected filters.</p>}
      <div className="multiome-embedding" ref={plotRef} aria-label="chromVAR motif score distribution" />
    </section>
  );
}

function ExpressionSummary({ cells, genes, samples, groups, groupLabel }) {
  const [kind, setKind] = useState("dot");
  const nodeRef = useRef(null);

  useEffect(() => {
    const node = nodeRef.current;
    return () => Plotly.purge(node);
  }, []);

  useEffect(() => {
    const node = nodeRef.current;
    if (!cells.length) {
      Plotly.purge(node);
      return;
    }
    const populations = groups.flatMap((group) => samples.flatMap((sample) => {
      const members = cells.filter((cell) => cell.group === group && cell.sample === sample);
      if (!members.length) return [];
      const values = genes.map((gene, index) => {
        const sum = members.reduce((total, cell) => total + cell.rna[index], 0);
        const detected = members.filter((cell) => cell.rna[index] > 0).length;
        return { gene, mean: sum / members.length, pct: 100 * detected / members.length };
      });
      return [{ label: `${group} / ${sampleLabel(sample)}`, count: members.length, values }];
    }));
    const labels = populations.map((population) => population.label);
    const points = populations.flatMap(({ label, count, values }) =>
      values.map((value) => ({ ...value, label, count })));
    const max = Math.max(0.001, ...points.map((point) => point.mean));
    const colorbar = { title: { text: "Mean SCT" }, thickness: 13 };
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
        line: { color: "#9aa9b1", width: 0.5 },
      },
    };
    Plotly.react(node, [trace], {
      height: Math.max(320, labels.length * 23 + 90),
      margin: { l: 10, r: 28, t: 12, b: 55 },
      xaxis: { type: "category", categoryorder: "array", categoryarray: genes, showgrid: false },
      yaxis: { type: "category", categoryorder: "array", categoryarray: labels,
        autorange: "reversed", automargin: true, showgrid: false },
    }, { responsive: true, displaylogo: false, toImageButtonOptions: { filename: `neurog2-multiome-${kind}` } });
  }, [cells, genes, groups, kind, samples]);

  return (
    <section className="multiome-panel multiome-summary">
      <h2>RNA expression by {groupLabel.toLowerCase()} and sample</h2>
      <div className="multiome-tabs" aria-label="Expression summary type">
        <button type="button" aria-pressed={kind === "dot"} onClick={() => setKind("dot")}>Dot plot</button>
        <button type="button" aria-pressed={kind === "heatmap"} onClick={() => setKind("heatmap")}>Heatmap</button>
      </div>
      <p>Color: mean SCT expression across visible cells.{kind === "dot" && " Dot area: percentage of cells with expression above zero."}</p>
      {!cells.length && <p>No cells match the selected filters.</p>}
      <div ref={nodeRef} aria-label={kind === "dot" ? "RNA expression dot plot" : "RNA expression heatmap"} />
    </section>
  );
}

function SampleOverview({ cells, allCells, samples, groups, groupLabel, groupBy }) {
  const plotRef = useRef(null);
  useEffect(() => {
    const node = plotRef.current;
    return () => Plotly.purge(node);
  }, []);
  useEffect(() => {
    const categories = groupBy === "celltype" ? groups : samples;
    Plotly.react(plotRef.current, categories.map((category, index) => {
      const points = cells.filter((cell) => cell[groupBy === "celltype" ? "group" : "sample"] === category);
      return {
        name: groupBy === "celltype" ? category : sampleLabel(category), type: "scattergl", mode: "markers",
        x: points.map((cell) => cell.x), y: points.map((cell) => cell.y),
        text: points.map((cell) => `${groupLabel}: ${cell.group}<br>${sampleLabel(cell.sample)}`),
        hovertemplate: "%{text}<extra>%{fullData.name}</extra>",
        marker: { size: 3, color: groupBy === "celltype" ? CELL_TYPE_COLORS[category] ?? "#84929d" : SAMPLE_COLORS[index % SAMPLE_COLORS.length] },
      };
    }), {
      margin: { l: 50, r: 20, t: 20, b: 65 },
      xaxis: { title: "WNN UMAP 1", range: axisRange(allCells, "x"), showgrid: false, zeroline: false },
      yaxis: { title: "WNN UMAP 2", range: axisRange(allCells, "y"), showgrid: false, zeroline: false },
      legend: { orientation: "h", y: -0.16, itemclick: false, itemdoubleclick: false },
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
        <h2>UMAP by {groupBy === "celltype" ? "cell type" : "sample"}</h2>
        <div className="multiome-embedding" ref={plotRef} aria-label="WNN overview UMAP" />
      </section>
      <section className="multiome-panel">
        <h2>{groupLabel} composition</h2>
        <p>Percentages are within each visible sample.</p>
        <div className="multiome-counts">
          <table>
            <thead><tr><th scope="col">{groupLabel}</th>{samples.map((sample) =>
              <th key={sample} scope="col">{sampleLabel(sample)}</th>)}</tr></thead>
            <tbody>{groups.filter((group) => counts.some((byGroup) => byGroup.has(group))).map((group, index) => (
              <tr key={group}>
                <th scope="row">{group}</th>
                {samples.map((sample, column) => {
                  const count = counts[column].get(group) ?? 0;
                  const total = totals[column];
                  const fraction = total ? count / total : 0;
                  return <td key={sample}>
                    <span className="multiome-composition-bar" aria-hidden="true" style={{
                    width: `${fraction * 100}%`, background: CELL_TYPE_COLORS[group] ?? CLUSTER_COLORS[index % CLUSTER_COLORS.length],
                    }} />
                    {format(count, total)}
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
  const [gene, setGene] = useState("Ascl1");
  const [geneQuery, setGeneQuery] = useState("Ascl1");
  const [geneError, setGeneError] = useState("");
  const [motifIndex, setMotifIndex] = useState(0);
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
        cells: data.cells.map(({ id, group, sample, x, y, ...values }) => ({
          ...values,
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
  const cells = React.useMemo(() => allCells?.filter((cell) =>
    (!group || cell.group === group) && (!sample || cell.sample === sample)), [allCells, group, sample]);
  const activity = React.useMemo(() => {
    if (!data || !atac?.activity?.length) return null;
    const rows = atac.activity.filter((row) => data.features.rna.includes(row.gene));
    const indices = new Map(atac.cells.map((id, index) => [id, index]));
    if (!rows.length || data.cells.some((cell) => !indices.has(cell.id))) return null;
    return {
      method: atac.activityMethod,
      genes: rows.map((row) => row.gene),
      cells: allCells.map((cell) => ({
        ...cell, activity: rows.map((row) => row.values[indices.get(cell.id)]),
      })),
    };
  }, [atac, data, allCells]);
  const activeGene = activity?.genes.includes(gene) ? gene : activity?.genes[0];
  const findGene = (term) => activity?.genes.find((name) => name.toLowerCase() === term.trim().toLowerCase());
  function chooseGene() {
    const term = geneQuery.trim();
    const match = findGene(term);
    if (match) {
      setGene(match);
      setGeneQuery(match);
      setGeneError("");
    } else if (term) {
      setGeneError(`${term} is not in this export. Available genes: ${activity.genes.join(", ")}.`);
    }
  }
  const activityCells = React.useMemo(() => activity?.cells.filter((cell) =>
    (!group || cell.group === group) && (!sample || cell.sample === sample)), [activity, group, sample]);
  return (
    <main className="multiome-preview">
      <a className="back-link" href="/study/neurog2-retinal-reprogramming"><ArrowLeft size={15} /> Neurog2 study</a>
      <h1>Neurog2 Multiome</h1>
      <p className="multiome-demo">{data
        ? `${import.meta.env.DEV ? "Local review · " : ""}${data.cells.length.toLocaleString()} of ${data.shared.toLocaleString()} matched cells · Harmony WNN UMAP`
        : error ? "Multiome data is unavailable." : "Loading Multiome…"}</p>
      {data && <>
      <div className="multiome-tabs" aria-label="Multiome view">
        <button type="button" aria-pressed={view === "overview"} onClick={() => setView("overview")}>Overview</button>
        <button type="button" aria-pressed={view === "activity"} onClick={() => setView("activity")}>RNA and ATAC</button>
        <button type="button" aria-pressed={view === "coverage"} onClick={() => setView("coverage")}>Accessibility tracks</button>
        <button type="button" aria-pressed={view === "motifs"} onClick={() => setView("motifs")}>Motif activity</button>
      </div>
      {view !== "coverage" && <div className="multiome-controls">
        {view === "activity" && activity && <label>Gene
          <input list="multiome-activity-genes" value={geneQuery} placeholder="Type a gene"
            onChange={(event) => {
              setGeneQuery(event.target.value);
              const match = findGene(event.target.value);
              if (match) { setGene(match); setGeneError(""); }
            }}
            onKeyDown={(event) => { if (event.key === "Enter") chooseGene(); }}
            onBlur={chooseGene} />
          <datalist id="multiome-activity-genes">{activity.genes.map((name) => <option key={name} value={name} />)}</datalist>
        </label>}
        {view === "motifs" && <label>Motif
          <select value={motifIndex} onChange={(event) => setMotifIndex(Number(event.target.value))}>
            {data.features.motif.map((name, index) => <option key={name} value={index}>{name}</option>)}
          </select>
        </label>}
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
        <span>{cells.length.toLocaleString()} visible cells</span>
        {(view === "activity" || view === "motifs") && selectedCell && <button type="button" onClick={() => setSelectedCell(null)}>Clear {selectedCell.toLowerCase()}</button>}
      </div>}
      {view === "activity" && geneError && <p role="alert">{geneError}</p>}
      {view === "overview" ? (
        <SampleOverview cells={cells} allCells={allCells} samples={samples} groups={groups} groupLabel={groupLabel} groupBy={groupBy} />
      ) : view === "activity" ? activity ? <>
        <div className="multiome-grid">
          <Embedding label="RNA expression (SCT)" assay="rna" features={data.features.rna} allCells={allCells} cells={cells} selectedCell={selectedCell} onSelect={setSelectedCell} featureIndex={data.features.rna.indexOf(activeGene)} />
          <Embedding label={activity.method === "peak-overlap" ? "ATAC peak accessibility (gene activity proxy)" : "ATAC gene activity (promoter and gene body)"} assay="activity" features={activity.genes} allCells={activity.cells} cells={activityCells} selectedCell={selectedCell} onSelect={setSelectedCell} featureIndex={activity.genes.indexOf(activeGene)} />
        </div>
        <ExpressionSummary cells={cells} genes={data.features.rna} samples={samples} groups={groups} groupLabel={groupLabel} />
      </> : <p>{atac || atacError ? "ATAC gene activity export is unavailable." : "Loading ATAC gene activity..."}</p>
      : view === "coverage" ? atac?.coverage?.source === "ATAC fragment ends" && atac.loci?.length
        ? <LocusBrowser loci={atac.loci} coverage={atac.coverage} expressionByGene={atac.locusExpression} cells={data.cells} genes={data.features.rna} />
        : <p>{atac || atacError ? "A verified accessibility track export is required." : "Loading accessibility tracks..."}</p>
      : <div className="multiome-grid">
        <Embedding label="chromVAR motif activity" assay="motif" features={data.features.motif} allCells={allCells} cells={cells} selectedCell={selectedCell} onSelect={setSelectedCell} featureIndex={motifIndex} />
        <MotifDistribution cells={cells} featureIndex={motifIndex} samples={samples} groups={groups} groupLabel={groupLabel} />
      </div>}
      </>}
    </main>
  );
}
