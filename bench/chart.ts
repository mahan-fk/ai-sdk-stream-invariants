// Pure-TypeScript SVG line chart for the benchmark throughput numbers.
// Reads the canonical bench/results/results.json written by bench/bench.ts and
// draws checkStream throughput (chunks/sec) vs stream size. No dependencies:
// the SVG is assembled as strings and scaled to the viewBox.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface ThroughputRow {
  chunks: number;
  medianChunksPerSec: number;
  p95ChunksPerSec: number;
}

interface BenchResults {
  meta: { script: string; seed: number };
  environment: { bunVersion: string; aiVersion: string };
  checkStream: ThroughputRow[];
}

const WIDTH = 760;
const HEIGHT = 440;
const MARGIN = { top: 64, right: 40, bottom: 80, left: 104 };
const PLOT_W = WIDTH - MARGIN.left - MARGIN.right;
const PLOT_H = HEIGHT - MARGIN.top - MARGIN.bottom;

// Smallest "nice" step (1, 2 or 5 times a power of ten) covering value, so
// both axes get round tick values.
function niceStep(value: number): number {
  const base = 10 ** Math.floor(Math.log10(value));
  for (const multiple of [1, 2, 5]) {
    if (multiple * base >= value) {
      return multiple * base;
    }
  }
  return 10 * base;
}

function trim(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, '');
}

function fmtRate(value: number): string {
  if (value >= 1_000_000) {
    return `${trim(value / 1_000_000)}M`;
  }
  if (value >= 1_000) {
    return `${trim(value / 1_000)}k`;
  }
  return trim(value);
}

const resultsPath = join(import.meta.dir, 'results', 'results.json');
const results = JSON.parse(readFileSync(resultsPath, 'utf8')) as BenchResults;
const rows = results.checkStream;
if (rows.length < 2) {
  throw new Error(`need at least two sizes in ${resultsPath}`);
}

const xPeak = Math.max(...rows.map((row) => row.chunks));
const xStep = niceStep(xPeak / 4);
const xMax = Math.ceil(xPeak / xStep) * xStep;
const yPeak = Math.max(...rows.map((row) => row.medianChunksPerSec));
const yStep = niceStep(yPeak / 4);
const yMax = Math.ceil(yPeak / yStep) * yStep;

const x = (chunks: number): number => MARGIN.left + (chunks / xMax) * PLOT_W;
const y = (rate: number): number => MARGIN.top + (1 - rate / yMax) * PLOT_H;

const svg: string[] = [];
const p = (line: string): void => {
  svg.push(line);
};

p(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="sans-serif">`,
);
// a11y: alternative text so screen readers and biome's noSvgWithoutTitle are satisfied.
p('  <title>checkStream throughput vs stream size</title>');
p(`  <rect width="${WIDTH}" height="${HEIGHT}" fill="white"/>`);
p(
  `  <text x="${WIDTH / 2}" y="30" text-anchor="middle" font-size="18" font-weight="bold">` +
    'checkStream throughput vs stream size</text>',
);

// Axes: left and bottom border lines of the plot area.
p(
  `  <line x1="${MARGIN.left}" y1="${MARGIN.top}" x2="${MARGIN.left}" y2="${MARGIN.top + PLOT_H}" stroke="black"/>`,
);
p(
  `  <line x1="${MARGIN.left}" y1="${MARGIN.top + PLOT_H}" x2="${MARGIN.left + PLOT_W}"` +
    ` y2="${MARGIN.top + PLOT_H}" stroke="black"/>`,
);

for (let value = 0; value <= xMax; value += xStep) {
  p(
    `  <line x1="${x(value)}" y1="${MARGIN.top + PLOT_H}" x2="${x(value)}" y2="${MARGIN.top + PLOT_H + 6}"` +
      ' stroke="black"/>',
  );
  p(
    `  <text x="${x(value)}" y="${MARGIN.top + PLOT_H + 24}" text-anchor="middle" font-size="12">` +
      `${value.toLocaleString('en-US')}</text>`,
  );
}
p(
  `  <text x="${MARGIN.left + PLOT_W / 2}" y="${MARGIN.top + PLOT_H + 48}" text-anchor="middle"` +
    ' font-size="13">stream size (chunks)</text>',
);

for (let value = 0; value <= yMax; value += yStep) {
  p(
    `  <line x1="${MARGIN.left - 6}" y1="${y(value)}" x2="${MARGIN.left}" y2="${y(value)}" stroke="black"/>`,
  );
  if (value > 0) {
    p(
      `  <line x1="${MARGIN.left}" y1="${y(value)}" x2="${MARGIN.left + PLOT_W}" y2="${y(value)}"` +
        ' stroke="#dddddd"/>',
    );
  }
  p(
    `  <text x="${MARGIN.left - 12}" y="${y(value) + 4}" text-anchor="end" font-size="12">${fmtRate(value)}</text>`,
  );
}
const yLabelY = MARGIN.top + PLOT_H / 2;
p(
  `  <text x="28" y="${yLabelY}" text-anchor="middle" font-size="13" transform="rotate(-90 28 ${yLabelY})">`,
);
p('    throughput (chunks/sec)</text>');

// Median as a solid line with a marker and label per size.
p(
  `  <polyline points="${rows.map((row) => `${x(row.chunks)},${y(row.medianChunksPerSec)}`).join(' ')}"` +
    ' fill="none" stroke="#1f77b4" stroke-width="2"/>',
);
for (const row of rows) {
  p(`  <circle cx="${x(row.chunks)}" cy="${y(row.medianChunksPerSec)}" r="4" fill="#1f77b4"/>`);
  p(
    `  <text x="${x(row.chunks)}" y="${y(row.medianChunksPerSec) - 10}" text-anchor="middle" font-size="11">` +
      `${fmtRate(row.medianChunksPerSec)}</text>`,
  );
}

// p95 as a dashed line (the conservative tail of the throughput samples).
p(
  `  <polyline points="${rows.map((row) => `${x(row.chunks)},${y(row.p95ChunksPerSec)}`).join(' ')}"` +
    ' fill="none" stroke="#d62728" stroke-width="1.5" stroke-dasharray="6 4"/>',
);
for (const row of rows) {
  p(
    `  <circle cx="${x(row.chunks)}" cy="${y(row.p95ChunksPerSec)}" r="3" fill="white" stroke="#d62728"/>`,
  );
}

p(
  `  <line x1="${MARGIN.left + 12}" y1="${MARGIN.top + 14}" x2="${MARGIN.left + 40}" y2="${MARGIN.top + 14}" stroke="#1f77b4" stroke-width="2"/>`,
);
p(`  <text x="${MARGIN.left + 48}" y="${MARGIN.top + 18}" font-size="12">median</text>`);
p(
  `  <line x1="${MARGIN.left + 120}" y1="${MARGIN.top + 14}" x2="${MARGIN.left + 148}"` +
    ` y2="${MARGIN.top + 14}" stroke="#d62728" stroke-width="1.5" stroke-dasharray="6 4"/>`,
);
p(`  <text x="${MARGIN.left + 156}" y="${MARGIN.top + 18}" font-size="12">p95</text>`);

// Data-source footer: script, seed and versions, so the chart is traceable.
const footer =
  `data: ${results.meta.script} (seed ${results.meta.seed}) | bun ${results.environment.bunVersion}` +
  ` | ai ${results.environment.aiVersion} | chart: bench/chart.ts`;
p(
  `  <text x="${WIDTH / 2}" y="${HEIGHT - 14}" text-anchor="middle" font-size="11" fill="#555555">` +
    `${footer}</text>`,
);
p('</svg>');

const outPath = join(import.meta.dir, 'results', 'throughput.svg');
writeFileSync(outPath, `${svg.join('\n')}\n`);
console.log(`wrote ${outPath}`);
