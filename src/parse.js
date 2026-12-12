/**
 * Parse unified diffs (git and classic) into a structured postcard model.
 */

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Read a double-quoted git path token starting at `start`, handling backslash escapes.
 * @param {string} str
 * @param {number} start
 * @returns {{ raw: string, end: number } | null}
 */
function readQuotedToken(str, start) {
  if (str[start] !== '"') {
    return null;
  }
  let i = start + 1;
  while (i < str.length) {
    if (str[i] === "\\") {
      i += 2;
      continue;
    }
    if (str[i] === '"') {
      return { raw: str.slice(start, i + 1), end: i + 1 };
    }
    i += 1;
  }
  return null;
}

function commonPrefixLength(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) {
    i += 1;
  }
  return i;
}

function commonSuffixLength(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[a.length - 1 - i] === b[b.length - 1 - i]) {
    i += 1;
  }
  return i;
}

/**
 * Parse a `diff --git <old> <new>` header line, supporting both quoted and
 * unquoted filenames containing spaces.
 * @param {string} line
 * @returns {{ oldRaw: string, newRaw: string } | null}
 */
function parseGitDiffHeader(line) {
  if (!line.startsWith("diff --git ")) {
    return null;
  }
  const rest = line.slice("diff --git ".length);
  if (!rest) {
    return null;
  }

  if (rest[0] === '"') {
    const first = readQuotedToken(rest, 0);
    if (!first || rest[first.end] !== " ") {
      return null;
    }
    const second = rest.slice(first.end + 1);
    if (!second) {
      return null;
    }
    return { oldRaw: first.raw, newRaw: second };
  }

  if (rest.endsWith('"')) {
    for (let idx = rest.indexOf(' "'); idx !== -1; idx = rest.indexOf(' "', idx + 1)) {
      const second = readQuotedToken(rest, idx + 1);
      if (second && second.end === rest.length && idx > 0) {
        return { oldRaw: rest.slice(0, idx), newRaw: second.raw };
      }
    }
  }

  if (rest.length % 2 === 1) {
    const mid = (rest.length - 1) / 2;
    if (rest[mid] === " ") {
      const left = rest.slice(0, mid);
      const right = rest.slice(mid + 1);
      if (
        (left.startsWith("a/") && right.startsWith("b/") && left.slice(2) === right.slice(2)) ||
        left === right
      ) {
        return { oldRaw: left, newRaw: right };
      }
    }
  }

  if (rest.startsWith("a/")) {
    let bestSep = -1;
    let bestScore = -1;
    for (let sep = rest.indexOf(" b/", 2); sep !== -1; sep = rest.indexOf(" b/", sep + 1)) {
      const oldPath = rest.slice(2, sep);
      const newPath = rest.slice(sep + 3);
      const score = commonPrefixLength(oldPath, newPath) + commonSuffixLength(oldPath, newPath);
      if (score >= bestScore) {
        bestScore = score;
        bestSep = sep;
      }
    }
    if (bestSep !== -1) {
      return { oldRaw: rest.slice(0, bestSep), newRaw: rest.slice(bestSep + 1) };
    }
  }

  const space = rest.indexOf(" ");
  if (space > 0 && space < rest.length - 1) {
    return { oldRaw: rest.slice(0, space), newRaw: rest.slice(space + 1) };
  }

  return null;
}

/**
 * @typedef {'context' | 'add' | 'del' | 'meta'} LineKind
 *
 * @typedef {object} DiffLine
 * @property {LineKind} kind
 * @property {string} text
 * @property {number | null} oldLine
 * @property {number | null} newLine
 *
 * @typedef {object} Hunk
 * @property {string} header
 * @property {number} oldStart
 * @property {number} oldCount
 * @property {number} newStart
 * @property {number} newCount
 * @property {DiffLine[]} lines
 *
 * @typedef {'modify' | 'add' | 'delete' | 'rename'} FileStatus
 *
 * @typedef {object} FileDiff
 * @property {string} oldPath
 * @property {string} newPath
 * @property {string} path
 * @property {FileStatus} status
 * @property {boolean} binary
 * @property {Hunk[]} hunks
 * @property {number} additions
 * @property {number} deletions
 *
 * @typedef {object} ParsedDiff
 * @property {FileDiff[]} files
 * @property {number} additions
 * @property {number} deletions
 */

/**
 * @param {string} text
 * @returns {ParsedDiff}
 */
export function parseUnifiedDiff(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const rawLines = source.split("\n");
  if (rawLines.length && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  /** @type {FileDiff[]} */
  const files = [];
  /** @type {FileDiff | null} */
  let current = null;
  /** @type {Hunk | null} */
  let hunk = null;
  /** @type {Hunk | null} */
  let trailingMetaHunk = null;
  let sawMinusHeader = false;
  let remainingOld = 0;
  let remainingNew = 0;
  let oldLine = 0;
  let newLine = 0;

  /**
   * @param {Partial<FileDiff> & { path?: string }} [init]
   * @returns {FileDiff}
   */
  function startFile(init = {}) {
    hunk = null;
    trailingMetaHunk = null;
    sawMinusHeader = false;
    remainingOld = 0;
    remainingNew = 0;
    const file = {
      oldPath: init.oldPath ?? "",
      newPath: init.newPath ?? "",
      path: init.path ?? "",
      status: init.status ?? "modify",
      binary: init.binary ?? false,
      hunks: [],
      additions: 0,
      deletions: 0,
    };
    files.push(file);
    current = file;
    return file;
  }

  function ensureFile() {
    if (!current) {
      return startFile();
    }
    return current;
  }

  /**
   * @param {string} value
   * @returns {string}
   */
  function cleanPath(value) {
    let path = value;
    const tab = path.indexOf("\t");
    if (tab !== -1) {
      path = path.slice(0, tab);
    }
    path = path.trim();
    if (
      (path.startsWith('"') && path.endsWith('"')) ||
      (path.startsWith("'") && path.endsWith("'"))
    ) {
      path = path.slice(1, -1);
    }
    if (path === "/dev/null") {
      return path;
    }
    if (path.startsWith("a/") || path.startsWith("b/")) {
      return path.slice(2);
    }
    return path;
  }

  function finalizePath() {
    if (!current) {
      return;
    }
    if (!current.oldPath && current.newPath) {
      current.oldPath = current.newPath;
    }
    if (!current.newPath && current.oldPath) {
      current.newPath = current.oldPath;
    }
    if (current.oldPath === "/dev/null") {
      current.status = "add";
      current.path = current.newPath;
      return;
    }
    if (current.newPath === "/dev/null") {
      current.status = "delete";
      current.path = current.oldPath;
      return;
    }
    if (current.oldPath !== current.newPath) {
      current.status = "rename";
    }
    current.path =
      current.status === "rename"
        ? `${current.oldPath} → ${current.newPath}`
        : current.newPath || current.oldPath;
  }

  function closeHunkIfDone() {
    if (hunk && remainingOld <= 0 && remainingNew <= 0) {
      trailingMetaHunk = hunk;
      hunk = null;
    }
  }

  for (const line of rawLines) {
    if (!hunk && trailingMetaHunk && line.startsWith("\\")) {
      trailingMetaHunk.lines.push({
        kind: "meta",
        text: line.slice(1).trimStart(),
        oldLine: null,
        newLine: null,
      });
      continue;
    }
    trailingMetaHunk = null;

    const gitHeader = parseGitDiffHeader(line);
    if (gitHeader) {
      if (current) {
        finalizePath();
      }
      const oldPath = cleanPath(gitHeader.oldRaw);
      const newPath = cleanPath(gitHeader.newRaw);
      startFile({
        oldPath,
        newPath,
        path: newPath || oldPath,
        status: "modify",
      });
      continue;
    }

    if (!hunk && line.startsWith("new file mode")) {
      const file = ensureFile();
      file.status = "add";
      continue;
    }

    if (!hunk && line.startsWith("deleted file mode")) {
      const file = ensureFile();
      file.status = "delete";
      continue;
    }

    if (!hunk && (line.startsWith("rename from ") || line.startsWith("copy from "))) {
      const file = ensureFile();
      const prefixLen = line.startsWith("rename from ") ? "rename from ".length : "copy from ".length;
      file.oldPath = cleanPath(line.slice(prefixLen));
      continue;
    }

    if (!hunk && (line.startsWith("rename to ") || line.startsWith("copy to "))) {
      const file = ensureFile();
      const prefixLen = line.startsWith("rename to ") ? "rename to ".length : "copy to ".length;
      file.newPath = cleanPath(line.slice(prefixLen));
      continue;
    }

    if (
      !hunk &&
      (line.startsWith("Binary files ") ||
        line.startsWith("GIT binary patch") ||
        line === "Binary files differ")
    ) {
      if (current && (current.hunks.length > 0 || current.binary)) {
        finalizePath();
        const binMatch = line.match(/^Binary files (.+) and (.+) differ$/);
        if (binMatch) {
          startFile({
            oldPath: cleanPath(binMatch[1]),
            newPath: cleanPath(binMatch[2]),
            binary: true,
          });
          continue;
        }
        startFile({ binary: true });
        continue;
      }
      const file = ensureFile();
      file.binary = true;
      hunk = null;
      continue;
    }

    if (line.startsWith("--- ") && !hunk) {
      if (!current || current.hunks.length > 0 || current.binary || sawMinusHeader) {
        if (current) {
          finalizePath();
        }
        startFile();
      }
      sawMinusHeader = true;
      current.oldPath = cleanPath(line.slice(4));
      continue;
    }

    if (line.startsWith("+++ ") && !hunk) {
      const file = ensureFile();
      file.newPath = cleanPath(line.slice(4));
      continue;
    }

    const hunkMatch = line.match(HUNK_RE);
    if (hunkMatch) {
      const file = ensureFile();
      hunk = {
        header: line,
        oldStart: Number(hunkMatch[1]),
        oldCount: hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]),
        newStart: Number(hunkMatch[3]),
        newCount: hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]),
        lines: [],
      };
      file.hunks.push(hunk);
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
      remainingOld = hunk.oldCount;
      remainingNew = hunk.newCount;
      closeHunkIfDone();
      continue;
    }

    if (!hunk) {
      continue;
    }

    const prefix = line[0];
    const body = line.length > 0 ? line.slice(1) : "";

    if (prefix === "+") {
      hunk.lines.push({
        kind: "add",
        text: body,
        oldLine: null,
        newLine,
      });
      current.additions += 1;
      newLine += 1;
      remainingNew -= 1;
      closeHunkIfDone();
      continue;
    }

    if (prefix === "-") {
      hunk.lines.push({
        kind: "del",
        text: body,
        oldLine,
        newLine: null,
      });
      current.deletions += 1;
      oldLine += 1;
      remainingOld -= 1;
      closeHunkIfDone();
      continue;
    }

    if (prefix === "\\") {
      hunk.lines.push({
        kind: "meta",
        text: line.slice(1).trimStart(),
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    hunk.lines.push({
      kind: "context",
      text: prefix === " " || prefix === undefined ? body : line,
      oldLine,
      newLine,
    });
    oldLine += 1;
    newLine += 1;
    remainingOld -= 1;
    remainingNew -= 1;
    closeHunkIfDone();
  }

  if (current) {
    finalizePath();
  }

  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    if (!file.path) {
      file.path = file.newPath || file.oldPath || "unknown";
    }
    additions += file.additions;
    deletions += file.deletions;
  }

  return { files, additions, deletions };
}
