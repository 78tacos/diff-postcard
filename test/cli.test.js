import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../bin/diff-postcard.js";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const binPath = join(rootDir, "bin", "diff-postcard.js");
const samplePath = join(rootDir, "examples", "sample.diff");
const { version: pkgVersion } = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));

describe("parseArgs", () => {
  it("accepts a positional file and long options", () => {
    const options = parseArgs([
      "examples/sample.diff",
      "--out",
      "out.html",
      "--title",
      "Hello",
      "--theme",
      "dark",
    ]);
    assert.equal(options.file, "examples/sample.diff");
    assert.equal(options.out, "out.html");
    assert.equal(options.title, "Hello");
    assert.equal(options.theme, "dark");
  });

  it("rejects unknown themes", () => {
    assert.throws(() => parseArgs(["--theme", "neon"]), /Unknown theme/);
  });
});

describe("CLI invocation", () => {
  it("runs when invoked through a symlink (npm/npx bin style)", () => {
    const dir = mkdtempSync(join(tmpdir(), "diff-postcard-cli-"));
    const linkPath = join(dir, "diff-postcard");
    try {
      symlinkSync(binPath, linkPath);

      const versionOut = execFileSync(process.execPath, [linkPath, "--version"], {
        encoding: "utf8",
      });
      assert.equal(versionOut.trim(), pkgVersion);

      const htmlOut = execFileSync(process.execPath, [linkPath, "--file", samplePath], {
        encoding: "utf8",
      });
      assert.match(htmlOut, /^<!doctype html>/i);
      assert.match(htmlOut, /src\/greet\.js/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
