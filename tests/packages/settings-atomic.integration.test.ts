import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createNodeFsPort, type FsPort } from "../../src/main/fs-port";
import { writeSettingsDocument } from "../../src/main/packages/settings";

let isolatedDir: string | null = null;

afterEach(async () => {
  if (isolatedDir) await rm(isolatedDir, { recursive: true, force: true });
  isolatedDir = null;
});

async function tempDir(): Promise<string> {
  isolatedDir = await mkdtemp(path.join(tmpdir(), "pi-desktop-atomic-"));
  return isolatedDir;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve = (): void => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function codeError(code: string): Error & { code: string } {
  return Object.assign(new Error(`injected ${code}`), { code });
}

/** Gates real-port operations without touching any profile outside this test. */
function gateOverlap(inner: FsPort) {
  const writes: Array<{ target: string; contents: string }> = [];
  const renames: Array<{ from: string; to: string }> = [];
  const writeGates: Deferred[] = [];
  const renameGates: Deferred[] = [];
  const bothWritesDone = deferred();
  let completedWrites = 0;
  const port: FsPort = {
    ...inner,
    async writeTextFile(target, contents) {
      writes.push({ target, contents });
      const gate = deferred();
      writeGates.push(gate);
      await gate.promise;
      await inner.writeTextFile(target, contents);
      completedWrites += 1;
      if (completedWrites === 2) bothWritesDone.resolve();
    },
    async rename(from, to) {
      renames.push({ from, to });
      const gate = deferred();
      renameGates.push(gate);
      await bothWritesDone.promise;
      await gate.promise;
      await inner.rename(from, to);
    },
  };
  return { port, writes, renames, writeGates, renameGates };
}

describe("NodeFsPort atomic settings writes", () => {
  it("completes gated concurrent replacements with distinct temps and valid JSON", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "app-state.json");
    const node = createNodeFsPort();
    await node.writeTextFile(file, JSON.stringify({ seed: true }));
    const gate = gateOverlap(node);
    const docA = { writer: "A", a: 1 };
    const docB = { writer: "B", b: 2 };
    const pendingA = writeSettingsDocument(gate.port, file, docA, { platform: "linux" });
    const pendingB = writeSettingsDocument(gate.port, file, docB, { platform: "linux" });

    expect(gate.writes).toHaveLength(2);
    gate.writeGates[0]?.resolve();
    gate.writeGates[1]?.resolve();
    await vi.waitFor(() => expect(gate.renames).toHaveLength(2));

    const writeA = gate.writes.find((write) => write.contents.includes('"writer": "A"'));
    const writeB = gate.writes.find((write) => write.contents.includes('"writer": "B"'));
    expect(writeA?.target).not.toBe(writeB?.target);
    const renameA = gate.renames.findIndex((rename) => rename.from === writeA?.target);
    const renameB = gate.renames.findIndex((rename) => rename.from === writeB?.target);
    expect(renameA).toBeGreaterThanOrEqual(0);
    expect(renameB).toBeGreaterThanOrEqual(0);

    gate.renameGates[renameA]?.resolve();
    await expect(pendingA).resolves.toBeUndefined();
    gate.renameGates[renameB]?.resolve();
    await expect(pendingB).resolves.toBeUndefined();

    const written = await node.readTextFile(file);
    expect(JSON.parse(written ?? "")).toEqual(docB);
    expect(await readdir(dir)).toEqual(["app-state.json"]);
  });

  it("recovers from injected Windows sharing faults against real files", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "app-state.json");
    const node = createNodeFsPort();
    await node.writeTextFile(file, JSON.stringify({ old: true }));
    let attempts = 0;
    const rename = vi.fn(async (from: string, to: string) => {
      attempts += 1;
      if (attempts < 3) throw codeError("EPERM");
      await node.rename(from, to);
    });
    const fs: FsPort = { ...node, rename };
    const sleep = vi.fn(async () => {});
    const doc = { writer: "retry", complete: true };

    await expect(
      writeSettingsDocument(fs, file, doc, { platform: "win32", sleep }),
    ).resolves.toBeUndefined();

    expect(rename).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[20], [40]]);
    expect(JSON.parse((await node.readTextFile(file)) ?? "")).toEqual(doc);
    expect(await readdir(dir)).toEqual(["app-state.json"]);
  });
});
