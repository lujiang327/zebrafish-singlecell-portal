// Manuscript figure for the RNA expression summary: one SVG string, shown on the page and downloaded as is.
// Units are points (1/72 inch), so text and line sizes are the printed sizes. Everything is a plain shape or
// text in a named group, which keeps the file editable in Illustrator, Inkscape, Affinity or PowerPoint.

const INK = "#000000";
const FIGURE_COLORS = [[0, [233, 237, 240]], [0.14, [247, 183, 159]], [0.5, [230, 79, 54]], [1, [152, 31, 34]]];
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const escapeXml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const number = (value) => Number(value.toFixed(2));

let context;
function textWidth(text, size, style = "") {
  context ??= document.createElement("canvas").getContext("2d");
  context.font = `${style} ${size}px Arial, Helvetica, sans-serif`;
  return context.measureText(text).width;
}

function colorAt(fraction) {
  const t = Math.min(1, Math.max(0, fraction));
  const upper = Math.max(1, FIGURE_COLORS.findIndex(([stop]) => stop >= t));
  const [a, from] = FIGURE_COLORS[upper - 1];
  const [b, to] = FIGURE_COLORS[upper];
  return `#${from.map((channel, k) => Math.round(channel + (to[k] - channel) * (t - a) / (b - a))
    .toString(16).padStart(2, "0")).join("")}`;
}

// Round axis steps (1, 2 or 5 x 10^n) giving two to five ticks between 0 and max.
function ticksFor(max) {
  const power = 10 ** Math.floor(Math.log10(max));
  const step = [0.2, 0.5, 1, 2, 5].map((k) => k * power).find((size) => max / size <= 4.5);
  return Array.from({ length: Math.floor(max / step + 1e-9) + 1 }, (_, k) => Number((k * step).toPrecision(6)));
}

// Dot area covers 0 to a round percentage just above the largest value, so weakly expressed genes stay readable.
const SIZE_SCALES = [[0.1, [0.02, 0.05, 0.1]], [0.2, [0.05, 0.1, 0.2]], [0.5, [0.1, 0.2, 0.5]], [1, [0.2, 0.5, 1]], [2, [0.5, 1, 2]], [5, [1, 2, 5]], [10, [2, 5, 10]], [25, [5, 10, 25]],
  [40, [10, 20, 30, 40]], [60, [20, 40, 60]], [80, [20, 40, 60, 80]], [100, [25, 50, 75, 100]]];

/**
 * rows: [{ group, sample, count, values: [{ gene, mean, pct }] }], with rows of a group next to each other.
 * Rows without a sample get one label each; with samples, groups are bracketed and samples label the rows.
 * colorMax clips the color scale. Row and column spacing follow the number of rows and genes, so a figure
 * fits a printed page (183 x 247 mm) up to about 40 genes and 90 rows; larger ones keep growing.
 * Returns { svg, width, height } with sizes in points.
 */
export function expressionFigure({ rows, genes, kind, title, colorTitle, colorMax }) {
  const heat = kind === "heatmap";
  const grouped = rows.some(({ sample }) => sample);
  const COLUMN = clamp(360 / genes.length, 9, 22 + 2 * Math.max(0, 8 - genes.length)); // roomier for short gene lists
  const ROW = clamp(640 / rows.length, 7, 16);
  const MAX_DIAMETER = Math.min(COLUMN, ROW) * 0.8;
  const FONT = ROW < 8.5 ? 6 : 7;
  const GROUP_GAP = grouped ? ROW * 0.28 : 0;
  const text = (x, y, value, extra = "") => `<text x="${number(x)}" y="${number(y)}" ${extra}>${escapeXml(value)}</text>`;
  const line = (x1, y1, x2, y2, width = 0.5) =>
    `<line x1="${number(x1)}" y1="${number(y1)}" x2="${number(x2)}" y2="${number(y2)}" stroke="${INK}" stroke-width="${width}"/>`;
  const baseline = FONT * 0.36; // centers text on a row without dominant-baseline, which Illustrator ignores
  const pad = 4;

  const spans = [];
  let cursor = 0;
  const centers = rows.map((row, index) => {
    if (rows[index - 1]?.group !== row.group) {
      if (index) cursor += GROUP_GAP;
      spans.push({ group: row.group, start: cursor });
    }
    cursor += ROW;
    spans.at(-1).end = cursor;
    return cursor - ROW / 2;
  });
  const plotHeight = cursor;
  const plotWidth = genes.length * COLUMN;

  const rowLabels = rows.map(({ group, sample }) => grouped ? sample : group);
  const groupWidth = grouped ? Math.max(...spans.map(({ group }) => textWidth(group, FONT, "bold"))) : 0;
  const bracketX = pad + groupWidth + 4;
  const geneWidths = genes.map((gene) => textWidth(gene, FONT, "italic"));
  // Slanted gene labels reach left of their column, so leave room for the first ones. Narrow columns get
  // vertical labels, which stay readable closer together.
  const vertical = COLUMN < 12;
  const overhang = vertical ? 0 : Math.max(...geneWidths.map((width, g) => width * Math.SQRT1_2 + 4 - (g + 0.5) * COLUMN));
  const left = Math.max((grouped ? bracketX + 4 : pad) + Math.max(...rowLabels.map((label) => textWidth(label, FONT))) + 5, pad + overhang);
  const top = pad + 2;
  const right = left + plotWidth;
  const bottom = top + plotHeight;
  const geneDrop = Math.max(...geneWidths) * (vertical ? 1 : Math.SQRT1_2) + FONT;

  const largest = Math.max(0, ...rows.flatMap(({ values }) => values.map(({ mean }) => mean)));
  const max = Math.min(largest, colorMax ?? largest) || 1;
  const clipped = largest > max * 1.0001;
  const maxPct = Math.max(0, ...rows.flatMap(({ values }) => values.map(({ pct }) => pct)));
  const [sizeMax, sizes] = SIZE_SCALES.find(([limit]) => maxPct <= limit + 1e-9) ?? SIZE_SCALES.at(-1);
  const diameter = (pct) => Math.max(1, MAX_DIAMETER * Math.sqrt(pct / sizeMax)); // at least 1 pt, so rare expression prints
  const marks = rows.flatMap((row, r) => row.values.map((value, g) => {
    const x = left + (g + 0.5) * COLUMN;
    const y = top + centers[r];
    const data = `data-row="${r}" data-gene="${g}"`;
    if (heat) {
      return `<rect ${data} x="${number(x - COLUMN / 2)}" y="${number(y - ROW / 2)}" width="${number(COLUMN)}" height="${number(ROW)}" `
        + `fill="${colorAt(value.mean / max)}" stroke="#ffffff" stroke-width="0.5"/>`;
    }
    return value.pct > 0 ? `<circle ${data} cx="${number(x)}" cy="${number(y)}" r="${Number((diameter(value.pct) / 2).toFixed(3))}" `
      + `fill="${colorAt(value.mean / max)}" stroke="#4b5563" stroke-width="0.25"/>` : "";
  }));

  // Legends to the right of the plot.
  const legendX = right + 14;
  const titleStep = FONT + 1.5;
  const barHeight = 34;
  const barTop = top + 5 + (colorTitle.length - 1) * titleStep + 7;
  const tickY = (value) => barTop + barHeight * (1 - value / max);
  const ticks = ticksFor(max).filter((value) => !clipped || tickY(value) - barTop > FONT + 1).map((value) => [value, String(value)]);
  if (clipped) ticks.push([max, `\u2265${Number(max.toPrecision(3))}`]);
  const colorLegend = [
    ...colorTitle.map((part, k) => text(legendX, top + 5 + k * titleStep, part)),
    `<rect x="${number(legendX)}" y="${number(barTop)}" width="7" height="${barHeight}" fill="url(#mean-expression)" stroke="${INK}" stroke-width="0.25"/>`,
    ...ticks.flatMap(([value, label]) => [line(legendX + 7, tickY(value), legendX + 9, tickY(value)),
      text(legendX + 11, tickY(value) + baseline, label)]),
  ];
  const sizeLegend = [];
  let legendBottom = barTop + barHeight + 4;
  if (!heat) {
    let y = barTop + barHeight + 15;
    sizeLegend.push(text(legendX, y, "Cells expressing (%)"));
    y += 4;
    for (const pct of sizes) {
      const step = Math.max(diameter(pct), FONT) + 2;
      y += step / 2;
      sizeLegend.push(`<circle cx="${number(legendX + MAX_DIAMETER / 2)}" cy="${number(y)}" r="${number(diameter(pct) / 2)}" fill="#9ca3af" stroke="#4b5563" stroke-width="0.25"/>`,
        text(legendX + MAX_DIAMETER + 5, y + baseline, pct));
      y += step / 2;
    }
    legendBottom = y;
  }

  const width = number(legendX + Math.max(...colorTitle.map((part) => textWidth(part, FONT)), heat ? 0 : textWidth("Cells expressing (%)", FONT)) + pad);
  const height = number(Math.max(bottom + geneDrop + 6, legendBottom + pad));
  const group = (id, parts, extra = "") => `<g id="${id}" ${extra}>\n${parts.filter(Boolean).join("\n")}\n</g>`;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}" `
      + `font-family="Arial" font-size="${FONT}" fill="${INK}" role="img">`,
    `<title>${escapeXml(title)}</title>`,
    `<defs><linearGradient id="mean-expression" x1="0" y1="1" x2="0" y2="0">${FIGURE_COLORS.map(([stop]) =>
      `<stop offset="${stop}" stop-color="${colorAt(stop)}"/>`).join("")}</linearGradient></defs>`,
    `<rect id="background" width="${width}" height="${height}" fill="#ffffff"/>`,
    grouped ? group("group-labels", spans.flatMap(({ group: name, start, end }) => [
      text(bracketX - 4, top + (start + end) / 2 + baseline, name, 'text-anchor="end" font-weight="bold"'),
      line(bracketX, top + start + 2, bracketX, top + end - 2, 0.75),
    ])) : "",
    group("row-labels", rowLabels.map((label, r) => text(left - 5, top + centers[r] + baseline, label, 'text-anchor="end"'))),
    group(heat ? "cells" : "dots", marks),
    group("frame", [
      `<rect x="${number(left)}" y="${number(top)}" width="${number(plotWidth)}" height="${number(plotHeight)}" fill="none" stroke="${INK}" stroke-width="0.5"/>`,
      ...centers.map((y) => line(left - 2.5, top + y, left, top + y)),
      ...genes.map((_, g) => line(left + (g + 0.5) * COLUMN, bottom, left + (g + 0.5) * COLUMN, bottom + 2.5)),
    ]),
    group("gene-labels", genes.map((gene, g) => {
      const x = number(left + (g + 0.5) * COLUMN + (vertical ? baseline : 2));
      const y = number(bottom + (vertical ? 5 : 8));
      return text(x, y, gene, `text-anchor="end" font-style="italic" transform="rotate(${vertical ? -90 : -45} ${x} ${y})"`);
    })),
    group("color-legend", colorLegend),
    heat ? "" : group("size-legend", sizeLegend),
    "</svg>",
  ].filter(Boolean).join("\n");
  return { svg, width, height };
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function saveSvg({ svg }, filename) {
  save(new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`], { type: "image/svg+xml" }), filename);
}

export function saveCsv({ rows, groupLabel, valueLabel }, filename) {
  const quote = (value) => /[",\n]/.test(value) ? `"${String(value).replaceAll('"', '""')}"` : value;
  const grouped = rows.some(({ sample }) => sample);
  const lines = [[groupLabel, ...(grouped ? ["Sample"] : []), "Cells", "Gene", valueLabel, "Cells expressing (%)"],
    ...rows.flatMap(({ group, sample, count, values }) => values.map(({ gene, mean, pct }) =>
      [group, ...(grouped ? [sample] : []), count, gene, mean.toFixed(4), pct.toFixed(2)]))];
  save(new Blob([`${lines.map((line) => line.map(quote).join(",")).join("\n")}\n`], { type: "text/csv" }), filename);
}

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}

// Canvas PNGs carry no resolution, so add a pHYs chunk after the 33-byte signature and header.
function withResolution(png, dpi) {
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4); // "pHYs"
  view.setUint32(8, Math.round(dpi / 0.0254));
  view.setUint32(12, Math.round(dpi / 0.0254));
  chunk[16] = 1;
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  return new Blob([png.subarray(0, 33), chunk, png.subarray(33)], { type: "image/png" });
}

export async function savePng({ svg, width, height }, filename, dpi = 600) {
  const scale = dpi / 72;
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(width * scale), height: Math.round(height * scale) });
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    save(withResolution(new Uint8Array(await blob.arrayBuffer()), dpi), filename);
  } finally {
    URL.revokeObjectURL(url);
  }
}
