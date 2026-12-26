import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const { copyToClipboard } = require("../../cli/src/cli/utils/clipboard.js");
const linuxOnly = { skip: process.platform !== "linux" };

function fakeClipboardTools(t, commands) {
  const directory = mkdtempSync(join(tmpdir(), "apirouter-clipboard-"));
  const savedPath = process.env.PATH;
  t.after(() => {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [command, script] of Object.entries(commands)) {
    writeFileSync(join(directory, command), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  }
  process.env.PATH = directory;
}

test("clipboard helper returns without waiting for the background selection owner", linuxOnly, (t) => {
  fakeClipboardTools(t, { xclip: "/bin/cat >/dev/null\n/bin/sleep 4 &" });
  const started = performance.now();

  assert.equal(copyToClipboard("test link"), true);
  assert.ok(performance.now() - started < 2500, "waited for the background process");
});

test("clipboard helper times out a stuck command and tries the fallback", linuxOnly, (t) => {
  fakeClipboardTools(t, {
    xclip: "exec /bin/sleep 6",
    xsel: '[ "$(/bin/cat)" = "test link" ]',
  });
  const started = performance.now();

  assert.equal(copyToClipboard("test link"), true);
  assert.ok(performance.now() - started < 2500, "did not time out the stuck command");
});
