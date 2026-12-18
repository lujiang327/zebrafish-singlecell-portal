import React, { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { expressionFigure, saveCsv, savePng, saveSvg } from "./figureSvg";

export function FigureDownloads({ figure, table, filename }) {
  const [error, setError] = useState("");
  if (!figure) return null;
  return <div className="figure-downloads" role="group" aria-label="Download figure">
    <button type="button" title="Editable vector figure for Illustrator or Inkscape"
      onClick={() => saveSvg(figure, `${filename}.svg`)}><Download size={15} aria-hidden="true" /> SVG (editable)</button>
    <button type="button" title="Image at 600 dpi" onClick={() => {
      setError("");
      savePng(figure, `${filename}.png`).catch(() => setError("The PNG could not be created. Try the SVG instead."));
    }}><Download size={15} aria-hidden="true" /> PNG</button>
    <button type="button" title="Values behind the figure"
      onClick={() => saveCsv(table, `${filename}.csv`)}><Download size={15} aria-hidden="true" /> Data (CSV)</button>
    {error && <span role="alert">{error}</span>}
  </div>;
}

// Builds the figure from rows; null until there is something to draw.
export function useExpressionFigure({ rows, kind, title, colorTitle, colorMax }) {
  const colorKey = colorTitle.join("\n");
  return useMemo(() => rows.length && rows[0].values.length ? expressionFigure({
    rows, genes: rows[0].values.map(({ gene }) => gene), kind, title, colorTitle: colorKey.split("\n"), colorMax,
  }) : null, [rows, kind, title, colorKey, colorMax]);
}

// The downloadable figure itself, enlarged for the screen, with exact values on hover.
export function ExpressionFigure({ figure, rows, meanLabel }) {
  const [tip, setTip] = useState(null);
  const markup = useMemo(() => ({ __html: figure.svg }), [figure]);
  function hover(event) {
    const { row, gene } = event.target.dataset ?? {};
    const value = rows[row]?.values[gene];
    if (!value) return setTip(null);
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    return setTip({ row: rows[row], value, flip: x > box.width / 2,
      x: x + event.currentTarget.scrollLeft, y: event.clientY - box.top + event.currentTarget.scrollTop });
  }
  // Figure text (7 pt) shows at about 14 px, like the rest of the page; tall figures are shown a little smaller.
  const zoom = Math.min(2, Math.max(1.7, 560 / figure.height));
  return <div className="expression-figure" onMouseMove={hover} onMouseLeave={() => setTip(null)}>
    <div style={{ width: figure.width * zoom, minWidth: figure.width * 1.35 }} dangerouslySetInnerHTML={markup} />
    {tip && <div className="expression-figure-tip" style={{ left: tip.x, top: tip.y + 14,
      transform: tip.flip ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}>
      <strong>{tip.value.gene}</strong> · {[tip.row.group, tip.row.sample].filter(Boolean).join(", ")}<br />
      {meanLabel}: {tip.value.mean.toFixed(3)}<br />Expressing: {tip.value.pct.toFixed(1)}% of {tip.row.count.toLocaleString()} cells
    </div>}
  </div>;
}
