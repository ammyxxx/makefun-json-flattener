import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Fastest Nested JSON Flattener to Dotted CSV
// Reads the single <id>.in file (a JSON array of objects) from
// MAKEFUN_INPUT_DIR (default /input), flattens nested plain objects with
// '.' keys, keeps arrays as compact JSON strings, emits null/missing as
// empty, sorts columns lexicographically, preserves row order, quotes per
// RFC 4180, and writes <id>.out to MAKEFUN_OUTPUT_DIR (default /output).
// Plain JS syntax so Node 22 runs it directly as main.ts with no build step.

const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

let inName = '';
for (const name of readdirSync(inputDir)) {
  if (name.endsWith('.in')) { inName = name; break; }
}
if (!inName) process.exit(0);

const input = readFileSync(join(inputDir, inName), 'utf8');
const outPath = join(outputDir, inName.slice(0, -3) + '.out');

if (!input.trim()) {
  writeFileSync(outPath, '');
  process.exit(0);
}

let data = JSON.parse(input);
if (!Array.isArray(data)) data = [data];

const colSet = new Set();
const flatRows = new Array(data.length);

// Iterative flatten with an explicit stack: no recursion overhead and no
// call-stack limit on deeply nested objects.
for (let r = 0; r < data.length; r++) {
  const pairs = [];
  const row = data[r];
  if (row !== null && typeof row === 'object' && !Array.isArray(row)) {
    const stack = [[row, '']];
    while (stack.length) {
      const top = stack.pop();
      const obj = top[0];
      const prefix = top[1];
      for (const key in obj) {
        const value = obj[key];
        const path = prefix ? prefix + '.' + key : key;
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          // Nested plain object: descend. Empty objects add no column.
          stack.push([value, path]);
        } else {
          colSet.add(path);
          pairs.push(path, value);
        }
      }
    }
  }
  flatRows[r] = pairs;
}

const columns = [...colSet].sort();
const colIndex = new Map();
for (let i = 0; i < columns.length; i++) colIndex.set(columns[i], i);

function field(value) {
  if (value === null || value === undefined) return '';
  let s;
  if (Array.isArray(value)) s = JSON.stringify(value);
  else if (typeof value === 'string') s = value;
  else s = String(value);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return '"' + s.replaceAll('"', '""') + '"';
  }
  return s;
}

const out = new Array(data.length + 1);
out[0] = columns.map(field).join(',');

for (let r = 0; r < data.length; r++) {
  const cells = new Array(columns.length).fill('');
  const pairs = flatRows[r];
  for (let i = 0; i < pairs.length; i += 2) {
    cells[colIndex.get(pairs[i])] = field(pairs[i + 1]);
  }
  out[r + 1] = cells.join(',');
}

writeFileSync(outPath, out.join('\n') + '\n');
