import Plotly from "plotly.js-dist-min";

// Plotly finishes some layout work (auto-margins, responsive resize) after Plotly.react returns.
// Purging a plot during that window throws inside Plotly, so purges wait for the pending render.
const pending = new WeakMap();

export function plotReact(node, ...args) {
  const render = Promise.resolve(Plotly.react(node, ...args)).catch(() => {});
  pending.set(node, render);
  return render;
}

export function plotPurge(node) {
  if (!node) return;
  const render = pending.get(node);
  pending.delete(node);
  if (render) render.then(() => { if (!pending.has(node)) Plotly.purge(node); });
  else Plotly.purge(node);
}

// Shared Plotly styling: page font, muted axes, transparent background so plots sit on their cards.
export const PLOT_LOOK = {
  font: { family: "Inter, ui-sans-serif, system-ui, -apple-system, sans-serif", size: 12, color: "#475569" },
  paper_bgcolor: "rgba(0,0,0,0)",
  plot_bgcolor: "rgba(0,0,0,0)",
  hoverlabel: { bgcolor: "#0f172a", bordercolor: "#0f172a", font: { color: "#f8fafc", size: 12 } },
};
