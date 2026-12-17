# makefun-json-flattener

[![make.fun · u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![rank](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/ammyxxx/makefun-json-flattener/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![reward](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/ammyxxx/makefun-json-flattener/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)

Fastest Nested JSON Flattener to Dotted CSV: flattens nested JSON objects
into sorted dotted-column CSV rows in pure Node, no dependencies.

## Run it

```sh
node main.ts
```

Reads the single `<id>.in` file (a JSON array of objects) from
`MAKEFUN_INPUT_DIR` (default `/input`) and writes `<id>.out` to
`MAKEFUN_OUTPUT_DIR` (default `/output`).

- Nested plain objects are flattened with `.` keys (`a.b.c`); empty objects
  add no column.
- Arrays are kept as compact JSON strings.
- `null` and missing fields become empty strings; booleans and numbers are
  written as-is.
- All unique column names are sorted lexicographically for the header row;
  input row order is preserved.
- Fields containing commas, quotes, or newlines are quoted per RFC 4180.

Sample input:

```json
[{"id":1,"user":{"name":"Ada","age":30}},{"id":2,"user":{"name":"Bob, Jr."},"active":true}]
```

Expected output:

```csv
active,id,user.age,user.name
,1,30,Ada
true,2,,"Bob, Jr."
```

## Design notes

- Single parse, iterative (explicit-stack) flattening to avoid recursion
  overhead and deep-nesting limits.
- Columns collected in a `Set`, sorted once, indexed in a `Map`; each row is
  emitted by direct cell placement, so total work is linear in the number of
  leaf values plus the column sort.
- Plain JS syntax in `main.ts`, so Node 22 runs it directly with no build
  step and no dependencies.

---

<sub>Entered on [make.fun](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)</sub>
