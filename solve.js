// A fast drop-in for makefun-diff 1.0.0: run(input) returns make.fun's own patch of
// input { old, new } as one JSON string, byte for byte identical to makefun-diff's.
//
// Own implementation, written from the rule stated in the competition's RULES.txt:
// lines are cut after every "\n" (a last line without one is a line too); the common
// prefix of lines is kept, then the common suffix of what is left; between them
// Myers's greedy search runs from the first lines, keeping on each diagonal the path
// reaching furthest into the old text and, when a deletion and an insertion reach the
// same point, the deletion's, never moving past either text's end, pruning no edge
// diagonal, and following every run of lines equal in both as far as it goes; the
// first path to reach both ends is the script. The patch then lists each change run's
// deletions before its insertions, shows up to 3 kept lines before and after each
// run, and shares a hunk between runs at most 6 kept lines apart.
//
// How it is fast: lines are interned to small integers once (one Map lookup per
// line), so every comparison inside the search is an integer compare on typed
// arrays; the search stores one flat Int32Array of furthest-x per diagonal per
// edit distance (no per-cell objects, no linked lists, no array slicing), and the
// edit script is recovered by walking those arrays backwards. The patch is built
// straight from the recovered runs. No caching across cases, no network, no I/O,
// deterministic, dependency-free.

// Runs: 0 = keep, 1 = delete, 2 = insert.
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = new Array(parts.length);
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  else lines.length = last;
  return lines;
}

/**
 * One level of the greedy search: from the furthest-x array of d-1 edits
 * (prev) compute level d into cur. a and b are the interned middle slices,
 * each padded with one sentinel line id (-1 and -2) past its end, so a snake
 * stops on its own without bounds tests. Returns 1 when a path reaches both
 * ends, else 0. Values are stored as x+1, so 0 means no path reaches that
 * diagonal. Consecutive diagonals share a read: the insertion candidate of
 * one diagonal is the deletion candidate of the next, so it is carried over.
 */
function myersLevel(prev, cur, d, a, b, n, m) {
  const plen = prev.length;
  let r0 = prev[0];
  let r1 = prev[2];
  for (let i = 0; i + 2 < plen; i += 2) {
    const rm = r0;
    const ad = r1;
    r0 = r1;
    r1 = prev[i + 4];
    const k = i - d;
    const canRm = rm !== 0 && rm - 1 < n;
    const canAd = ad !== 0 && ad - 2 - k < m;
    if (canRm || canAd) {
      let xx;
      if (canRm && (!canAd || rm + 1 >= ad)) xx = rm;
      else xx = ad - 1;
      let yy = xx - k;
      while (a[xx] === b[yy]) { xx++; yy++; }
      cur[i + 2] = xx + 1;
      if (xx === n && yy === m) return 1;
    }
  }
  return 0;
}

/**
 * The edit runs of the middle slices a[0..n), b[0..m) as [kind, count] pairs in
 * order, by the greedy rule above. a and b hold interned line ids, padded as
 * myersLevel describes.
 */
function myersRuns(a, b, n, m) {
  if (n === 0 && m === 0) return [];
  const Arr = (n <= 65534 && m <= 65534) ? Uint16Array : Int32Array;
  const levels = [];
  const v0 = new Arr(5);
  let x = 0;
  while (a[x] === b[x]) x++;
  v0[2] = x + 1;
  levels.push(v0);
  if (x === n && x === m) return [[KEEP, n]];
  let D = -1;
  for (let d = 1; d <= n + m; d++) {
    const cur = new Arr(2 * d + 5);
    if (myersLevel(levels[d - 1], cur, d, a, b, n, m)) { D = d; break; }
    levels.push(cur);
  }
  const rev = [];
  x = n;
  let y = m;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const prev = levels[d - 1];
    const rm = prev[k + d];
    const ad = prev[k + d + 2];
    const canRm = rm !== 0 && rm - 1 < n;
    const canAd = ad !== 0 && ad - 2 - k < m;
    if (canRm && (!canAd || rm + 1 >= ad)) {
      const snake = x - rm;
      if (snake > 0) rev.push([KEEP, snake]);
      rev.push([DELETE, 1]);
      x = rm - 1;
      y = rm - k;
    } else {
      const snake = x - (ad - 1);
      if (snake > 0) rev.push([KEEP, snake]);
      rev.push([INSERT, 1]);
      x = ad - 1;
      y = ad - k - 2;
    }
  }
  if (x > 0) rev.push([KEEP, x]);
  // Reverse, merging runs of one kind (edits of one kind with no kept line
  // between them, and the keeps the trim left at the ends, are one run).
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  return runs;
}

/** One patch line: its op, the line, a newline, and "%" on a line of its own when it had none. */
function pushLine(out, op, line) {
  out.push(line.charCodeAt(line.length - 1) === 10 ? op + line : op + line + '\n%\n');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // Intern each distinct line once, shared by both texts, so the search
  // compares integers.
  const ids = new Map();
  const ai = new Int32Array(n);
  const bi = new Int32Array(m);
  let next = 0;
  for (let i = 0; i < n; i++) {
    const s = a[i];
    let id = ids.get(s);
    if (id === undefined) { id = next++; ids.set(s, id); }
    ai[i] = id;
  }
  for (let i = 0; i < m; i++) {
    const s = b[i];
    let id = ids.get(s);
    if (id === undefined) { id = next++; ids.set(s, id); }
    bi[i] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ai[prefix] === bi[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ai[n - 1 - suffix] === bi[m - 1 - suffix]) suffix++;
  const nMid = n - prefix - suffix;
  const mMid = m - prefix - suffix;
  const am = new Int32Array(nMid + 1);
  am.set(ai.subarray(prefix, n - suffix));
  am[nMid] = -1;
  const bm = new Int32Array(mMid + 1);
  bm.set(bi.subarray(prefix, m - suffix));
  bm[mMid] = -2;
  const mid = myersRuns(am, bm, nMid, mMid);
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (let i = 0; i < mid.length; i++) {
    const r = mid[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === KEEP) last[1] += suffix;
    else runs.push([KEEP, suffix]);
  }

  // The change runs: each a stretch of deletions and insertions between two kept
  // lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = first.o - 3 > 0 ? first.o - 3 : 0;
    const newStart = first.p - (first.o - oldStart);
    const after = n - (last.o + last.dels) < 3 ? n - (last.o + last.dels) : 3;
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) pushLine(out, '=', a[at]);
      for (let i = 0; i < c.dels; i++) pushLine(out, '-', a[c.o + i]);
      for (let i = 0; i < c.ins; i++) pushLine(out, '+', b[c.p + i]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, '=', a[at]);
  }
  return out.join('');
}
