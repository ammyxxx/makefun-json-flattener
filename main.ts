import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

// Fastest Nested JSON Flattener to Dotted CSV
// Reads the single <id>.in file (a JSON array of objects) from
// MAKEFUN_INPUT_DIR (default /input), flattens nested plain objects with
// '.' keys, keeps arrays as compact JSON strings, emits null/missing as
// empty, sorts columns lexicographically, preserves row order, quotes and
// CRLF line endings per RFC 4180, and writes <id>.out to
// MAKEFUN_OUTPUT_DIR (default /output). An empty array writes an empty file.
// Plain JS syntax so Node 22 runs it directly as main.ts with no build step.
//
// Speed: homogeneous input takes an optimistic fused path — the first
// row's shape is compiled into a function that verifies each row (direct
// property access + key-count checks) and writes converted cells, with
// conversions specialized on the first row's leaf types, into a reused
// cells array joined per row. No intermediate row storage. Leaf-level
// mismatches (missing key, object where a leaf was) are detected by the
// converters throwing a sentinel, so the generated code needs no per-leaf
// checks; helpers and the cells array are closure-bound once instead of
// passed per row. Any mismatch discards the attempt and the general path
// below redoes the work in two passes (collect columns, then emit) with
// no intermediate row storage;
// deep inputs keep the single-pass stored-rows variant, where flattening
// twice costs more than the storage. Sparse, deep, or irregular inputs
// therefore keep exact semantics.

const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

// The spec guarantees exactly one <id>.in; enforce it instead of silently
// picking whichever readdir happens to return first.
let inName = '';
for (const name of readdirSync(inputDir)) {
  if (name.endsWith('.in')) {
    if (inName) throw new Error('multiple .in files in ' + inputDir);
    inName = name;
  }
}
if (!inName) throw new Error('no .in file in ' + inputDir);

let input = readFileSync(inputDir + '/' + inName, 'utf8');
const outPath = outputDir + '/' + inName.slice(0, -3) + '.out';

// Empty / whitespace-only input -> empty output. Scan only the head
// instead of trim()-ing a potentially multi-MB string.
let head = 0;
while (head < input.length && input.charCodeAt(head) <= 32) head++;
if (head === input.length) {
  writeFileSync(outPath, '');
  process.exit(0);
}

let data = JSON.parse(input);
input = null;
if (!Array.isArray(data)) data = [data];
// Empty array -> empty file (no header line, no stray newline).
if (data.length === 0) {
  writeFileSync(outPath, '');
  process.exit(0);
}

const csvSpecial = /[",\n\r]/;
// Chars JSON.stringify would escape in a string element (quote, backslash,
// control char, surrogate): their presence disqualifies the raw-join fast
// form for string arrays. A native regex scan beats a JS char loop here.
const badStr = /["\\\u0000-\u001f\ud800-\udfff]/;

// CSV field conversion. Strings are regex-scanned for , " \n \r; arrays
// of plain strings (or numbers) are built directly in CSV-escaped form,
// everything else goes through JSON.stringify. Undefined (missing key) or
// a plain object where a leaf was expected means the row does not match
// the fused path's shape: throw the MISMATCH sentinel instead of checking
// every leaf up front in the generated code. General-path callers only
// ever pass real leaves, so the sentinel only fires inside the fused
// attempt, which catches it and falls back.
const MISMATCH = {};
function field(value) {
  if (value === null) return '';
  if (value === undefined) throw MISMATCH;
  const t = typeof value;
  if (t === 'string') {
    return csvSpecial.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  }
  if (t === 'number') return String(value);
  if (t === 'boolean') return value ? 'true' : 'false';
  // Array leaf: compact JSON, then RFC 4180 quoting.
  if (!Array.isArray(value)) throw MISMATCH;
  const len = value.length;
  if (len === 0) return '[]';
  let allStrings = true;
  let allNumbers = true;
  for (let i = 0; i < len; i++) {
    const e = value[i];
    const et = typeof e;
    if (et === 'string') {
      allNumbers = false;
      if (allStrings && badStr.test(e)) allStrings = false;
    } else if (et === 'number') {
      allStrings = false;
    } else {
      allStrings = false;
      allNumbers = false;
      break;
    }
  }
  if (allStrings) return '"[""' + value.join('"",""') + '""]"';
  if (allNumbers) {
    const s = '[' + value.join(',') + ']';
    return len > 1 ? '"' + s + '"' : s;
  }
  const s = JSON.stringify(value);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 44 || c === 34 || c === 10 || c === 13) {
      return '"' + s.replaceAll('"', '""') + '"';
    }
  }
  return s;
}

const colIndex = new Map();
const columns = [];
function regColumn(path) {
  let idx = colIndex.get(path);
  if (idx === undefined) {
    idx = columns.length;
    colIndex.set(path, idx);
    columns.push(path);
  }
  return idx;
}

// Build the shape tree of the first object row. Throws on excessive depth
// so the caller can disable the fast path and use the general flattener.
function buildShape(row) {
  const leafPaths = [];
  const leafTypes = [];
  let maxDepth = 0;
  function build(obj, prefix, depth) {
    if (depth > 200) throw new Error('too deep');
    if (depth > maxDepth) maxDepth = depth;
    const keys = Object.keys(obj);
    const children = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const v = obj[keys[i]];
      const path = prefix ? prefix + '.' + keys[i] : keys[i];
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        children[i] = build(v, path, depth + 1);
      } else {
        children[i] = null;
        leafPaths.push(path);
        leafTypes.push(v === null ? 'null' : Array.isArray(v) ? arrayLeafType(v) : typeof v);
      }
    }
    return { keys, children };
  }
  return { tree: build(row, '', 0), leafPaths, leafTypes, maxDepth };
}

// Compile an extractor: function(row, values) -> bool. Returns false on
// any shape mismatch (extra/missing key, object where a leaf was, leaf
// where an object was); the caller then flattens that row generally.
function codegenExtractor(shape) {
  let uid = 0;
  let leaf = 0;
  const lines = ['let n;'];
  function gen(node, expr) {
    const v = 'o' + uid++;
    lines.push('const ' + v + '=' + expr + ';');
    lines.push('if(' + v + "===null||typeof " + v + "!=='object'||Array.isArray(" + v + '))return false;');
    lines.push('n=0;for(const k in ' + v + ')n++;if(n!==' + node.keys.length + ')return false;');
    for (let i = 0; i < node.keys.length; i++) {
      const key = JSON.stringify(node.keys[i]);
      const child = node.children[i];
      if (child === null) {
        const lv = 'v' + uid++;
        lines.push('const ' + lv + '=' + v + '[' + key + '];');
        lines.push('if(' + lv + '===undefined||(' + lv + '!==null&&typeof ' + lv + "==='object'&&!Array.isArray(" + lv + ')))return false;');
        lines.push('values[' + leaf++ + ']=' + lv + ';');
      } else {
        gen(child, v + '[' + key + ']');
      }
    }
  }
  gen(shape.tree, 'row');
  lines.push('return true;');
  return new Function('row', 'values', lines.join('\n'));
}

// String-only CSV escaping (regex scan; no type dispatch).
function escapeStr(s) {
  return csvSpecial.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function arrayLeafType(v) {
  if (v.length === 0) return 'array';
  let allStrings = true;
  let allNumbers = true;
  for (const e of v) {
    if (typeof e === 'string') allNumbers = false;
    else if (typeof e === 'number') allStrings = false;
    else return 'array';
  }
  return allStrings ? 'array-string' : allNumbers ? 'array-number' : 'array';
}

// Array-leaf converters specialized on the first row's element type;
// any deviation delegates to the general field().
function fieldStrArr(v) {
  if (!Array.isArray(v)) return field(v);
  const len = v.length;
  if (len === 0) return '[]';
  for (let i = 0; i < len; i++) {
    const e = v[i];
    if (typeof e !== 'string' || badStr.test(e)) return field(v);
  }
  return '"[""' + v.join('"",""') + '""]"';
}

function fieldNumArr(v) {
  if (!Array.isArray(v)) return field(v);
  const len = v.length;
  if (len === 0) return '[]';
  for (let i = 0; i < len; i++) {
    if (typeof v[i] !== 'number') return field(v);
  }
  const s = '[' + v.join(',') + ']';
  return len > 1 ? '"' + s + '"' : s;
}

// Conversion expression for a leaf variable, specialized on the first
// row's leaf type; any deviation delegates to the general field() (f).
// g = escapeStr, h = fieldStrArr, j = fieldNumArr in generated code.
function convExpr(v, type) {
  switch (type) {
    case 'number': return "(typeof " + v + "==='number'?''+" + v + ':f(' + v + '))';
    case 'string': return "(typeof " + v + "==='string'?g(" + v + '):f(' + v + '))';
    case 'boolean': return '(' + v + "===true?'true':" + v + "===false?'false':f(" + v + '))';
    case 'array-string': return 'h(' + v + ')';
    case 'array-number': return 'j(' + v + ')';
    default: return 'f(' + v + ')';
  }
}

// Fused optimistic emitter: validate the shape and build the CSV line in
// one compiled function, with conversions specialized on the first row's
// leaf types. Returns null on any shape mismatch; the caller then falls
// back to the general path below. No per-row values array is allocated.
function codegenFused(shape) {
  let uid = 0;
  let leaf = 0;
  const leafVars = new Array(shape.leafPaths.length);
  const lines = ['let n;'];
  function gen(node, expr) {
    const v = 'o' + uid++;
    lines.push('const ' + v + '=' + expr + ';');
    lines.push('if(' + v + "===null||typeof " + v + "!=='object'||Array.isArray(" + v + '))return null;');
    lines.push('n=0;for(const k in ' + v + ')n++;if(n!==' + node.keys.length + ')return null;');
    for (let i = 0; i < node.keys.length; i++) {
      const key = JSON.stringify(node.keys[i]);
      const child = node.children[i];
      if (child === null) {
        const lv = 'v' + uid++;
        leafVars[leaf++] = lv;
        lines.push('const ' + lv + '=' + v + '[' + key + '];');
      } else {
        gen(child, v + '[' + key + ']');
      }
    }
  }
  gen(shape.tree, 'row');
  const order = shape.leafPaths.map((p, i) => i)
    .sort((a, b) => (shape.leafPaths[a] < shape.leafPaths[b] ? -1 : 1));
  order.forEach((i, pos) => {
    lines.push('cells[' + pos + ']=' + convExpr(leafVars[i], shape.leafTypes[i]) + ';');
  });
  lines.push("return cells.join(',');");
  const factory = new Function('f', 'g', 'cells', 'h', 'j',
    'return function(row){' + lines.join('\n') + '}');
  return { make: (cells) => factory(field, escapeStr, cells, fieldStrArr, fieldNumArr), order };
}

// Optimistic homogeneous fast path: if every row matches the first row's
// shape exactly, emit directly with no intermediate row storage. Any
// mismatch discards the attempt and the general path below redoes the
// work, so sparse/deep/irregular inputs keep their exact semantics.
if (data.length >= 64) {
  const first = data[0];
  if (first !== null && typeof first === 'object' && !Array.isArray(first)) {
    let fused = null;
    let fusedShape = null;
    try {
      const candidate = buildShape(first);
      if (candidate.leafPaths.length >= 1 && candidate.leafPaths.length <= 256 &&
          new Set(candidate.leafPaths).size === candidate.leafPaths.length) {
        fusedShape = candidate;
        fused = codegenFused(candidate);
      }
    } catch {
      fused = null;
    }
    if (fused !== null) {
      const out = new Array(data.length + 1);
      out[0] = fused.order.map((i) => escapeStr(fusedShape.leafPaths[i])).join(',');
      let ok = true;
      const cells = new Array(fusedShape.leafPaths.length);
      const fusedFn = fused.make(cells);
      try {
        for (let r = 0; r < data.length; r++) {
          const line = fusedFn(data[r]);
          if (line === null) { ok = false; break; }
          out[r + 1] = line;
        }
      } catch (e) {
        if (e !== MISMATCH) throw e;
        ok = false;
      }
      if (ok) {
        writeFileSync(outPath, out.join('\r\n') + '\r\n');
        process.exit(0);
      }
    }
  }
}

// General path. Shallow input: two passes over the parsed data with no
// intermediate row storage (no rows/pairs/values arrays kept per row) —
// pass 1 collects the column set only, pass 2 re-flattens each row
// straight into a reused cells array; shape-matching rows skip
// flattening in both passes via the compiled extractor writing into one
// reused values array. Measured faster on sparse/heterogeneous data
// (less GC), but flattening twice loses on deep nesting, where path
// strings are long: deep input (first-row depth >= 16, incl. shapes too
// deep to compile) keeps single-pass stored rows instead. A segment
// path-stack variant was also measured and lost everywhere — V8 rope
// strings make prefix concatenation cheaper than frame bookkeeping.
// Traversal order is identical in both variants, so duplicate-path
// collisions (dotted key vs nesting) resolve the same way.

let shape = null;
let shapeLeafCol = null;
let extractor = null;
let deep = false;

for (let r = 0; r < data.length; r++) {
  const row = data[r];
  if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
  try {
    const candidate = buildShape(row);
    deep = candidate.maxDepth >= 16;
    // Duplicate leaf paths (dotted keys colliding with nesting) have
    // order-dependent winners in the general path; huge shapes make
    // codegen not worth it. Either way, stay general.
    if (candidate.leafPaths.length <= 1024 &&
        new Set(candidate.leafPaths).size === candidate.leafPaths.length) {
      shape = candidate;
      shapeLeafCol = shape.leafPaths.map(regColumn);
      extractor = codegenExtractor(shape);
    }
  } catch {
    shape = null;
    extractor = null;
    deep = true;
  }
  break;
}

const stackObj = [];
const stackPre = [];
const values = shape !== null ? new Array(shape.leafPaths.length) : null;
const storedRows = deep ? new Array(data.length) : null;
const storedSparse = deep ? new Uint8Array(data.length) : null;

// Pass 1: register every leaf column. Shape-matching rows contribute
// only the already-registered shape columns. Deep input also stores
// each row's flattened form so pass 2 never re-flattens.
let shapeMatches = 0;
for (let r = 0; r < data.length; r++) {
  // Sparse input almost never matches the shape; trying the extractor on
  // every row in both passes is pure overhead. Bail out early if the
  // first chunk shows it is not paying off (output is unaffected: those
  // rows simply flatten generally).
  if (r === 2048 && extractor !== null && shapeMatches < 128) extractor = null;
  const row = data[r];
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    if (deep) { storedRows[r] = []; storedSparse[r] = 1; }
    continue;
  }
  if (extractor !== null && extractor(row, values)) {
    shapeMatches++;
    if (deep) storedRows[r] = values.slice();
    continue;
  }
  const pairs = deep ? [] : null;
  stackObj.push(row);
  stackPre.push('');
  while (stackObj.length) {
    const obj = stackObj.pop();
    const prefix = stackPre.pop();
    for (const key in obj) {
      const value = obj[key];
      const path = prefix ? prefix + '.' + key : key;
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        stackObj.push(value);
        stackPre.push(path);
      } else {
        let idx = colIndex.get(path);
        if (idx === undefined) {
          idx = columns.length;
          colIndex.set(path, idx);
          columns.push(path);
        }
        if (deep) pairs.push(idx, value);
      }
    }
  }
  if (deep) { storedRows[r] = pairs; storedSparse[r] = 1; }
}

// Sort columns lexicographically (UTF-16 code unit order, like .sort()).
const order = columns.map((c, i) => i)
  .sort((a, b) => (columns[a] < columns[b] ? -1 : 1));
const remap = new Array(columns.length);
for (let n = 0; n < order.length; n++) remap[order[n]] = n;

// For dense (shape) rows: traversal index per sorted column, -1 = empty.
let emitter = null;
if (shape !== null) {
  const denseSrc = new Array(columns.length).fill(-1);
  for (let i = 0; i < shapeLeafCol.length; i++) {
    denseSrc[remap[shapeLeafCol[i]]] = i;
  }
  // Type-specialized conversions, same as the fused path: most cells
  // avoid the general field() dispatch entirely.
  const lines = ['let x;'];
  for (let c = 0; c < columns.length; c++) {
    const src = denseSrc[c];
    lines.push(src >= 0
      ? 'x=v[' + src + '];cells[' + c + ']=' + convExpr('x', shape.leafTypes[src]) + ';'
      : "cells[" + c + "]='';");
  }
  lines.push("return cells.join(',');");
  try {
    emitter = new Function('v', 'f', 'cells', 'g', 'h', 'j', lines.join('\n'));
  } catch {
    emitter = null;
  }
}

const out = new Array(data.length + 1);
out[0] = order.map((i) => escapeStr(columns[i])).join(',');
const cells = new Array(columns.length);

// Pass 2: emit each row. Deep input emits from the stored flattened
// rows; shallow input re-flattens directly, retaining nothing per row.
for (let r = 0; r < data.length; r++) {
  if (deep) {
    const stored = storedRows[r];
    if (!storedSparse[r] && emitter !== null) {
      out[r + 1] = emitter(stored, field, cells, escapeStr, fieldStrArr, fieldNumArr);
    } else if (!storedSparse[r]) {
      cells.fill('');
      for (let i = 0; i < stored.length; i++) {
        const val = stored[i];
        const t = typeof val;
        cells[remap[shapeLeafCol[i]]] = val === null ? ''
          : t === 'string' ? escapeStr(val)
          : t === 'number' ? '' + val
          : t === 'boolean' ? (val ? 'true' : 'false')
          : field(val);
      }
      out[r + 1] = cells.join(',');
    } else {
      cells.fill('');
      for (let i = 0; i < stored.length; i += 2) {
        const val = stored[i + 1];
        const t = typeof val;
        cells[remap[stored[i]]] = val === null ? ''
          : t === 'string' ? escapeStr(val)
          : t === 'number' ? '' + val
          : t === 'boolean' ? (val ? 'true' : 'false')
          : field(val);
      }
      out[r + 1] = cells.join(',');
    }
    continue;
  }
  const row = data[r];
  if (row !== null && typeof row === 'object' && !Array.isArray(row)) {
    if (extractor !== null && extractor(row, values)) {
      if (emitter !== null) {
        out[r + 1] = emitter(values, field, cells, escapeStr, fieldStrArr, fieldNumArr);
        continue;
      }
      // Dense row but emitter unavailable (codegen failed): same mapping,
      // computed inline. Primitive conversions inlined to skip field().
      cells.fill('');
      for (let i = 0; i < values.length; i++) {
        const val = values[i];
        const t = typeof val;
        cells[remap[shapeLeafCol[i]]] = val === null ? ''
          : t === 'string' ? escapeStr(val)
          : t === 'number' ? '' + val
          : t === 'boolean' ? (val ? 'true' : 'false')
          : field(val);
      }
      out[r + 1] = cells.join(',');
      continue;
    }
    cells.fill('');
    stackObj.push(row);
    stackPre.push('');
    while (stackObj.length) {
      const obj = stackObj.pop();
      const prefix = stackPre.pop();
      for (const key in obj) {
        const value = obj[key];
        const path = prefix ? prefix + '.' + key : key;
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          stackObj.push(value);
          stackPre.push(path);
        } else {
          const t = typeof value;
          cells[remap[colIndex.get(path)]] = value === null ? ''
            : t === 'string' ? escapeStr(value)
            : t === 'number' ? '' + value
            : t === 'boolean' ? (value ? 'true' : 'false')
            : field(value);
        }
      }
    }
    out[r + 1] = cells.join(',');
  } else {
    cells.fill('');
    out[r + 1] = cells.join(',');
  }
}

writeFileSync(outPath, out.join('\r\n') + '\r\n');
