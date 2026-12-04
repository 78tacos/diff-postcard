import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseUnifiedDiff } from "../src/parse.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const samplePath = join(dirname(fileURLToPath(import.meta.url)), "..", "examples", "sample.diff");

describe("parseUnifiedDiff", () => {
  it("parses a multi-file git diff with hunks, rename, add, delete, and binary", () => {
    const parsed = parseUnifiedDiff(readFileSync(samplePath, "utf8"));
    assert.equal(parsed.files.length, 5);
    assert.equal(parsed.additions, 14);
    assert.equal(parsed.deletions, 6);

    const [greet, calc, notes, readme, logo] = parsed.files;
    assert.equal(greet.path, "src/greet.js");
    assert.equal(greet.status, "modify");
    assert.equal(greet.hunks.length, 1);
    assert.equal(greet.additions, 5);
    assert.equal(greet.deletions, 2);

    assert.equal(calc.status, "rename");
    assert.equal(calc.oldPath, "src/math.js");
    assert.equal(calc.newPath, "src/calc.js");
    assert.match(calc.path, /math\.js/);
    assert.match(calc.path, /calc\.js/);

    assert.equal(notes.status, "delete");
    assert.equal(notes.path, "notes.md");
    assert.equal(notes.deletions, 3);

    assert.equal(readme.status, "add");
    assert.equal(readme.path, "README.md");
    assert.equal(readme.additions, 7);

    assert.equal(logo.status, "modify");
    assert.equal(logo.binary, true);
    assert.equal(logo.path, "assets/logo.png");
  });

  it("assigns old and new line numbers through mixed hunks", () => {
    const diff = `--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,4 @@
 keep
-gone
+added
 keep
+tail
`;
    const [file] = parseUnifiedDiff(diff).files;
    const kinds = file.hunks[0].lines.map((line) => [
      line.kind,
      line.oldLine,
      line.newLine,
      line.text,
    ]);
    assert.deepEqual(kinds, [
      ["context", 1, 1, "keep"],
      ["del", 2, null, "gone"],
      ["add", null, 2, "added"],
      ["context", 3, 3, "keep"],
      ["add", null, 4, "tail"],
    ]);
  });

  it("treats omitted hunk counts as 1", () => {
    const diff = `--- a/one
+++ b/one
@@ -2 +2 @@ function foo
-old
+new
`;
    const hunk = parseUnifiedDiff(diff).files[0].hunks[0];
    assert.equal(hunk.header, "@@ -2 +2 @@ function foo");
    assert.equal(hunk.section, undefined);
    assert.equal(hunk.oldStart, 2);
    assert.equal(hunk.oldCount, 1);
    assert.equal(hunk.newStart, 2);
    assert.equal(hunk.newCount, 1);
  });

  it("records no-newline markers as meta lines", () => {
    const diff = `--- a/x
+++ b/x
@@ -1 +1 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;
    const lines = parseUnifiedDiff(diff).files[0].hunks[0].lines;
    assert.equal(lines.filter((line) => line.kind === "meta").length, 2);
    assert.equal(lines[1].text, "No newline at end of file");
  });

  it("parses classic diffs without git headers", () => {
    const diff = `--- foo.ts\t2024-01-01
+++ foo.ts\t2024-01-02
@@ -1,2 +1,2 @@
 function x() {
-  return 1;
+  return 2;
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.files.length, 1);
    assert.equal(parsed.files[0].path, "foo.ts");
    assert.equal(parsed.files[0].additions, 1);
    assert.equal(parsed.files[0].deletions, 1);
  });

  it("returns an empty model for blank input", () => {
    const parsed = parseUnifiedDiff("");
    assert.deepEqual(parsed, { files: [], additions: 0, deletions: 0 });
  });

  it("does not treat quoted same-path git headers with spaces as renames", () => {
    const diff = `diff --git "a/foo bar.js" "b/foo bar.js"
--- a/foo bar.js
+++ b/foo bar.js
@@ -1 +1 @@
-old
+new
`;
    const [file] = parseUnifiedDiff(diff).files;
    assert.equal(file.status, "modify");
    assert.equal(file.path, "foo bar.js");
    assert.equal(file.oldPath, "foo bar.js");
    assert.equal(file.newPath, "foo bar.js");
  });

  it("does not treat quoted same-path git headers without ---/+++ as renames", () => {
    const diff = `diff --git "a/foo bar.js" "b/foo bar.js"
`;
    const [file] = parseUnifiedDiff(diff).files;
    assert.equal(file.status, "modify");
    assert.equal(file.path, "foo bar.js");
    assert.equal(file.oldPath, "foo bar.js");
    assert.equal(file.newPath, "foo bar.js");
  });

  it("derives rename from path inequality after rename from/to lines", () => {
    const same = parseUnifiedDiff(`diff --git "a/foo bar.js" "b/foo bar.js"
rename from "foo bar.js"
rename to "foo bar.js"
`).files[0];
    assert.equal(same.status, "modify");
    assert.equal(same.path, "foo bar.js");

    const renamed = parseUnifiedDiff(`diff --git "a/old name.js" "b/new name.js"
rename from "old name.js"
rename to "new name.js"
`).files[0];
    assert.equal(renamed.status, "rename");
    assert.equal(renamed.oldPath, "old name.js");
    assert.equal(renamed.newPath, "new name.js");
    assert.match(renamed.path, /old name\.js/);
    assert.match(renamed.path, /new name\.js/);
  });

  it("honors new and deleted file mode without ---/+++ lines", () => {
    const added = parseUnifiedDiff(`diff --git a/new.txt b/new.txt
new file mode 100644
`).files[0];
    assert.equal(added.status, "add");
    assert.equal(added.path, "new.txt");

    const deleted = parseUnifiedDiff(`diff --git a/old.txt b/old.txt
deleted file mode 100644
`).files[0];
    assert.equal(deleted.status, "delete");
    assert.equal(deleted.path, "old.txt");
  });

  it("strips a BOM and normalizes CRLF", () => {
    const diff = "\uFEFF--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n";
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.files[0].path, "x");
    assert.equal(parsed.additions, 1);
    assert.equal(parsed.deletions, 1);
  });

  it("parses multi-file classic unified diffs without merging files", () => {
    const diff = `--- first.js\t2024-01-01
+++ first.js\t2024-01-02
@@ -1,2 +1,2 @@
 const a = 1;
-const b = 2;
+const b = 3;
--- second.js\t2024-01-01
+++ second.js\t2024-01-02
@@ -1,3 +1,2 @@
 const x = 10;
-const y = 20;
 const z = 30;
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.files.length, 2);
    assert.equal(parsed.additions, 1);
    assert.equal(parsed.deletions, 2);

    assert.equal(parsed.files[0].path, "first.js");
    assert.equal(parsed.files[0].additions, 1);
    assert.equal(parsed.files[0].deletions, 1);
    assert.equal(parsed.files[0].hunks[0].lines.length, 3);

    assert.equal(parsed.files[1].path, "second.js");
    assert.equal(parsed.files[1].additions, 0);
    assert.equal(parsed.files[1].deletions, 1);
    assert.equal(parsed.files[1].hunks[0].lines.length, 3);
  });

  it("handles trailing no-newline markers before a subsequent classic diff file", () => {
    const diff = `--- a/one.txt
+++ b/one.txt
@@ -1 +1 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
--- a/two.txt
+++ b/two.txt
@@ -1 +1 @@
-foo
+bar
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.files.length, 2);
    assert.equal(parsed.files[0].path, "one.txt");
    assert.equal(parsed.files[0].hunks[0].lines.filter((l) => l.kind === "meta").length, 2);
    assert.equal(parsed.files[1].path, "two.txt");
    assert.equal(parsed.files[1].additions, 1);
    assert.equal(parsed.files[1].deletions, 1);
  });

  it("keeps --- and +++ code lines inside an active hunk", () => {
    const diff = `--- a/doc.md
+++ b/doc.md
@@ -1,3 +1,3 @@
 header
--- old divider
+++ new divider
 footer
--- a/next.md
+++ b/next.md
@@ -1 +1 @@
-x
+y
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.files.length, 2);
    assert.equal(parsed.files[0].path, "doc.md");
    assert.deepEqual(
      parsed.files[0].hunks[0].lines.map((l) => [l.kind, l.text]),
      [
        ["context", "header"],
        ["del", "-- old divider"],
        ["add", "++ new divider"],
        ["context", "footer"],
      ],
    );
    assert.equal(parsed.files[1].path, "next.md");
    assert.equal(parsed.files[1].additions, 1);
    assert.equal(parsed.files[1].deletions, 1);
  });

  it("parses multi-file git diffs containing unquoted filenames with spaces", () => {
    const diff = `diff --git a/src/first.js b/src/first.js
index 1111111..2222222 100644
--- a/src/first.js
+++ b/src/first.js
@@ -1,2 +1,2 @@
 keep
-old1
+new1
diff --git a/my docs/second file.js b/my docs/second file.js
index 3333333..4444444 100644
--- a/my docs/second file.js
+++ b/my docs/second file.js
@@ -1 +1 @@
-old2
+new2
diff --git a/my docs/old name.js b/my docs/new name.js
similarity index 100%
rename from my docs/old name.js
rename to my docs/new name.js
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.files.length, 3);
    assert.equal(parsed.additions, 2);
    assert.equal(parsed.deletions, 2);

    assert.equal(parsed.files[0].path, "src/first.js");
    assert.equal(parsed.files[0].additions, 1);
    assert.equal(parsed.files[0].deletions, 1);

    assert.equal(parsed.files[1].path, "my docs/second file.js");
    assert.equal(parsed.files[1].status, "modify");
    assert.equal(parsed.files[1].additions, 1);
    assert.equal(parsed.files[1].deletions, 1);

    assert.equal(parsed.files[2].status, "rename");
    assert.equal(parsed.files[2].oldPath, "my docs/old name.js");
    assert.equal(parsed.files[2].newPath, "my docs/new name.js");
  });

  it("parses unquoted git headers with spaces and embedded ' b/' without ---/+++", () => {
    const diff = `diff --git a/dir b/file name.txt b/dir b/file name.txt
new file mode 100644
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.files.length, 1);
    assert.equal(parsed.files[0].status, "add");
    assert.equal(parsed.files[0].path, "dir b/file name.txt");
    assert.equal(parsed.files[0].oldPath, "dir b/file name.txt");
    assert.equal(parsed.files[0].newPath, "dir b/file name.txt");
  });

  it("splits unquoted renames on the equal-length b/ separator, not the first b/", () => {
    const headerOnly = parseUnifiedDiff(`diff --git a/dir b/old.txt b/dir b/new.txt
`).files[0];
    assert.equal(headerOnly.oldPath, "dir b/old.txt");
    assert.equal(headerOnly.newPath, "dir b/new.txt");
    assert.equal(headerOnly.status, "rename");

    const renamed = parseUnifiedDiff(`diff --git a/foo b/aaa b/bar b/zzz
similarity index 100%
rename from foo b/aaa
rename to bar b/zzz
`).files[0];
    assert.equal(renamed.oldPath, "foo b/aaa");
    assert.equal(renamed.newPath, "bar b/zzz");
    assert.equal(renamed.status, "rename");
  });

  it("reads copy from/to for 100% copies whose paths contain ' b/'", () => {
    const sameLength = parseUnifiedDiff(`diff --git a/dir b/same.txt b/other b/copied.txt
similarity index 100%
copy from dir b/same.txt
copy to other b/copied.txt
`).files[0];
    assert.equal(sameLength.oldPath, "dir b/same.txt");
    assert.equal(sameLength.newPath, "other b/copied.txt");
    assert.equal(sameLength.status, "rename");

    const differentLength = parseUnifiedDiff(`diff --git a/dir b/long-name.txt b/short.txt
similarity index 100%
copy from dir b/long-name.txt
copy to short.txt
`).files[0];
    assert.equal(differentLength.oldPath, "dir b/long-name.txt");
    assert.equal(differentLength.newPath, "short.txt");
    assert.equal(differentLength.status, "rename");

    const newPathContainsSeparator = parseUnifiedDiff(`diff --git a/file b/X b/yyyyyyyy
similarity index 100%
copy from file
copy to X b/yyyyyyyy
`).files[0];
    assert.equal(newPathContainsSeparator.oldPath, "file");
    assert.equal(newPathContainsSeparator.newPath, "X b/yyyyyyyy");
  });
});
