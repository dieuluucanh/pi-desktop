import * as path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createMemoryFsPort, type FsPort } from "../../src/main/fs-port";
import {
  MAX_REPLACEMENT_ATTEMPTS,
  REPLACEMENT_RETRY_DELAYS_MS,
  SettingsParseError,
  addPackageToSettings,
  backupFile,
  hasPackageSource,
  isRetryableReplacementError,
  readPackageEntries,
  readSettingsDocument,
  removePackageFromSettings,
  removePackageSource,
  serializeSettingsDocument,
  upsertPackageSource,
  writeSettingsDocument,
} from "../../src/main/packages/settings";

const AGENT_DIR = path.join("C:", "agent");
const SETTINGS = path.join(AGENT_DIR, "settings.json");
const ORIGINAL = JSON.stringify({ intact: true }, null, 2);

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

/** Gates each write/rename so the Linux A/B report's schedule is reproducible. */
function createOverlapPort(inner: FsPort) {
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

describe("upsertPackageSource", () => {
  it("appends a new package", () => {
    const result = upsertPackageSource(["npm:pi-lens"], "npm:@dieulc/pi-office-bridge@^0.4.1");
    expect(result.action).toBe("added");
    expect(result.previousSource).toBeNull();
    expect(result.packages).toEqual(["npm:pi-lens", "npm:@dieulc/pi-office-bridge@^0.4.1"]);
  });

  it("replaces the version of an existing package", () => {
    const result = upsertPackageSource(
      ["npm:pi-lens@4.2.1", "npm:@dieulc/pi-office-bridge"],
      "npm:@dieulc/pi-office-bridge@^0.4.1",
    );
    expect(result.action).toBe("replaced");
    expect(result.previousSource).toBe("npm:@dieulc/pi-office-bridge");
    expect(result.packages[1]).toBe("npm:@dieulc/pi-office-bridge@^0.4.1");
    expect(result.packages[0]).toBe("npm:pi-lens@4.2.1");
  });

  it("preserves per-package filters when re-pinning an object entry", () => {
    const entry = {
      source: "npm:@dieulc/pi-office-bridge",
      skills: [],
      extensions: ["extensions/*.ts"],
    };
    const result = upsertPackageSource([entry], "npm:@dieulc/pi-office-bridge@^0.4.1");
    expect(result.packages[0]).toEqual({
      source: "npm:@dieulc/pi-office-bridge@^0.4.1",
      skills: [],
      extensions: ["extensions/*.ts"],
    });
  });

  it("is idempotent", () => {
    const result = upsertPackageSource(
      ["npm:@dieulc/pi-office-bridge@^0.4.1"],
      "npm:@dieulc/pi-office-bridge@^0.4.1",
    );
    expect(result.action).toBe("unchanged");
    expect(result.packages).toHaveLength(1);
  });

  it("keeps unparseable entries untouched", () => {
    const result = upsertPackageSource([42 as unknown as string, "npm:pi-lens"], "npm:pi-memory");
    expect(result.packages).toHaveLength(3);
    expect(result.packages[0]).toBe(42);
  });
});

describe("removePackageSource / hasPackageSource", () => {
  it("removes by identity regardless of version", () => {
    const result = removePackageSource(
      ["npm:pi-lens", "npm:@dieulc/pi-office-bridge@^0.4.1", "npm:pi-memory"],
      "npm:@dieulc/pi-office-bridge",
    );
    expect(result.removed).toEqual(["npm:@dieulc/pi-office-bridge@^0.4.1"]);
    expect(result.packages).toEqual(["npm:pi-lens", "npm:pi-memory"]);
  });

  it("detects presence by identity", () => {
    expect(hasPackageSource(["npm:pi-lens@4.2.1"], "pi-lens")).toBe(true);
    expect(hasPackageSource(["npm:pi-lens"], "npm:pi-memory")).toBe(false);
  });
});

describe("readSettingsDocument", () => {
  it("returns an empty document when the file is missing", async () => {
    const fs = createMemoryFsPort();
    expect(await readSettingsDocument(fs, SETTINGS)).toEqual({});
  });

  it("refuses to touch invalid JSON", async () => {
    const fs = createMemoryFsPort({ files: { [SETTINGS]: "{ not json" } });
    await expect(readSettingsDocument(fs, SETTINGS)).rejects.toBeInstanceOf(SettingsParseError);
  });

  it("rejects a non-object root", async () => {
    const fs = createMemoryFsPort({ files: { [SETTINGS]: "[1,2,3]" } });
    await expect(readSettingsDocument(fs, SETTINGS)).rejects.toBeInstanceOf(SettingsParseError);
  });
});

describe("writeSettingsDocument", () => {
  it("keeps both documents when the Linux A/B rename schedule is forced", async () => {
    // Regression: the old shared `${filePath}.${pid}.tmp` path made the second
    // rename consume a source the first rename had already moved (ENOENT).
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const gate = createOverlapPort(inner);
    const docA = { writer: "A", a: 1 };
    const docB = { writer: "B", b: 2 };
    const pendingA = writeSettingsDocument(gate.port, SETTINGS, docA);
    const pendingB = writeSettingsDocument(gate.port, SETTINGS, docB);

    expect(gate.writes).toHaveLength(2);
    gate.writeGates[0]?.resolve();
    gate.writeGates[1]?.resolve();
    await vi.waitFor(() => expect(gate.renames).toHaveLength(2));

    const writeA = gate.writes.find((write) => write.contents.includes('"writer": "A"'));
    const writeB = gate.writes.find((write) => write.contents.includes('"writer": "B"'));
    const renameA = gate.renames.findIndex((rename) => rename.from === writeA?.target);
    const renameB = gate.renames.findIndex((rename) => rename.from === writeB?.target);
    expect(writeA?.target).not.toBe(writeB?.target);
    expect(renameA).toBeGreaterThanOrEqual(0);
    expect(renameB).toBeGreaterThanOrEqual(0);
    expect(gate.renames[renameA]?.from).toBe(writeA?.target);
    expect(gate.renames[renameB]?.from).toBe(writeB?.target);

    gate.renameGates[renameA]?.resolve();
    await expect(pendingA).resolves.toBeUndefined();
    gate.renameGates[renameB]?.resolve();
    await expect(pendingB).resolves.toBeUndefined();

    const written = await inner.readTextFile(SETTINGS);
    expect(written).toBe(serializeSettingsDocument(docB));
    expect([...inner.files.keys()].some((key) => key.includes(".tmp"))).toBe(false);
  });
});

describe("writeSettingsDocument replacement retry", () => {
  it("retries only the rename of the same written bytes on Windows sharing errors", async () => {
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const failure = codeError("EPERM");
    let attempts = 0;
    const rename = vi.fn(async (from: string, to: string) => {
      attempts += 1;
      if (attempts <= 2) throw failure;
      await inner.rename(from, to);
    });
    const remove = vi.fn(inner.remove);
    const fs: FsPort = { ...inner, rename, remove };
    const sleep = vi.fn(async () => {});
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      writeSettingsDocument(fs, SETTINGS, { theme: "dark" }, { platform: "win32", sleep }),
    ).resolves.toBeUndefined();

    expect(rename).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[20], [40]]);
    expect(remove).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
    expect(await inner.readTextFile(SETTINGS)).toBe(serializeSettingsDocument({ theme: "dark" }));
  });

  it("exhausts exactly six attempts and the 620 ms sleep budget", async () => {
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const failure = codeError("EBUSY");
    const rename = vi.fn(async () => {
      throw failure;
    });
    const remove = vi.fn(inner.remove);
    const fs: FsPort = { ...inner, rename, remove };
    const sleep = vi.fn(async () => {});

    await expect(
      writeSettingsDocument(fs, SETTINGS, { theme: "dark" }, { platform: "win32", sleep }),
    ).rejects.toBe(failure);

    expect(MAX_REPLACEMENT_ATTEMPTS).toBe(6);
    expect(rename).toHaveBeenCalledTimes(6);
    expect(sleep.mock.calls).toEqual(REPLACEMENT_RETRY_DELAYS_MS.map((ms) => [ms]));
    expect(sleep.mock.calls.flat().reduce((sum, ms) => sum + Number(ms), 0)).toBe(620);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await inner.readTextFile(SETTINGS)).toBe(ORIGINAL);
    expect([...inner.files.keys()].some((key) => key.includes(".tmp"))).toBe(false);
  });

  it("preserves a terminal rename error and destination when cleanup also fails", async () => {
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const failure = codeError("EACCES");
    const rename = vi.fn(async () => {
      throw failure;
    });
    const remove = vi.fn(async () => {
      throw new Error("cleanup failed");
    });
    const fs: FsPort = { ...inner, rename, remove };
    const sleep = vi.fn(async () => {});

    await expect(
      writeSettingsDocument(fs, SETTINGS, { theme: "light" }, { platform: "win32", sleep }),
    ).rejects.toBe(failure);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await inner.readTextFile(SETTINGS)).toBe(ORIGINAL);
  });

  it.each([
    { platform: "win32", code: "EINVAL" },
    { platform: "linux", code: "EPERM" },
    { platform: "darwin", code: "EBUSY" },
  ])("fails immediately for $platform/$code", async ({ platform, code }) => {
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const failure = codeError(code);
    const rename = vi.fn(async () => {
      throw failure;
    });
    const fs: FsPort = { ...inner, rename };
    const sleep = vi.fn(async () => {});

    await expect(
      writeSettingsDocument(fs, SETTINGS, { theme: "dark" }, { platform, sleep }),
    ).rejects.toBe(failure);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(await inner.readTextFile(SETTINGS)).toBe(ORIGINAL);
  });

  it("does not retry a missing rename source", async () => {
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const failure = codeError("ENOENT");
    const rename = vi.fn(async (from: string) => {
      if (inner.files.has(from)) inner.files.delete(from);
      throw failure;
    });
    const fs: FsPort = { ...inner, rename };
    const sleep = vi.fn(async () => {});

    await expect(
      writeSettingsDocument(fs, SETTINGS, { theme: "dark" }, { platform: "win32", sleep }),
    ).rejects.toBe(failure);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(await inner.readTextFile(SETTINGS)).toBe(ORIGINAL);
  });

  it("classifies only Windows sharing codes as retryable", () => {
    const policy = {
      platform: "win32",
      delaysMs: REPLACEMENT_RETRY_DELAYS_MS,
      sleep: async () => {},
    };
    for (const code of ["EPERM", "EACCES", "EBUSY"]) {
      expect(isRetryableReplacementError(codeError(code), policy)).toBe(true);
    }
    for (const code of ["ENOENT", "EINVAL", "EISDIR"]) {
      expect(isRetryableReplacementError(codeError(code), policy)).toBe(false);
    }
    expect(isRetryableReplacementError(codeError("EPERM"), { ...policy, platform: "linux" })).toBe(
      false,
    );
  });

  it("cleans a partially written temp and keeps the write error", async () => {
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const failure = new Error("disk full mid-write");
    const writeTextFile = vi.fn(async (target: string, contents: string) => {
      await inner.writeTextFile(target, contents.slice(0, 5));
      throw failure;
    });
    const rename = vi.fn(inner.rename);
    const remove = vi.fn(inner.remove);
    const fs: FsPort = { ...inner, writeTextFile, rename, remove };

    await expect(writeSettingsDocument(fs, SETTINGS, { theme: "dark" })).rejects.toBe(failure);
    expect(rename).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(writeTextFile.mock.calls[0]?.[0]);
    expect(await inner.readTextFile(SETTINGS)).toBe(ORIGINAL);
    expect([...inner.files.keys()].some((key) => key.includes(".tmp"))).toBe(false);
  });

  it("keeps the write error when temp cleanup fails", async () => {
    const inner = createMemoryFsPort({ files: { [SETTINGS]: ORIGINAL } });
    const failure = new Error("write failed");
    const writeTextFile = vi.fn(async () => {
      throw failure;
    });
    const remove = vi.fn(async () => {
      throw new Error("cleanup failed");
    });
    const fs: FsPort = { ...inner, writeTextFile, remove };

    await expect(writeSettingsDocument(fs, SETTINGS, { theme: "dark" })).rejects.toBe(failure);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await inner.readTextFile(SETTINGS)).toBe(ORIGINAL);
  });
});

describe("addPackageToSettings", () => {
  it("creates settings.json and preserves unrelated keys", async () => {
    const fs = createMemoryFsPort({
      files: {
        [SETTINGS]: JSON.stringify({ theme: "dark", compaction: { enabled: true } }, null, 2),
      },
    });

    const result = await addPackageToSettings(fs, SETTINGS, "npm:@dieulc/pi-office-bridge@^0.4.1");
    expect(result.changed).toBe(true);
    expect(result.action).toBe("added");

    const written = await fs.readTextFile(SETTINGS);
    expect(written).not.toBeNull();
    const parsed = JSON.parse(written ?? "{}") as Record<string, unknown>;
    expect(parsed.theme).toBe("dark");
    expect(parsed.compaction).toEqual({ enabled: true });
    expect(parsed.packages).toEqual(["npm:@dieulc/pi-office-bridge@^0.4.1"]);
    expect(written?.endsWith("\n")).toBe(true);
    // Atomic write leaves no temp file behind.
    expect([...fs.files.keys()].some((key) => key.includes(".tmp"))).toBe(false);
  });

  it("is a no-op on the second call", async () => {
    const fs = createMemoryFsPort();
    await addPackageToSettings(fs, SETTINGS, "npm:@dieulc/pi-office-bridge@^0.4.1");
    const second = await addPackageToSettings(fs, SETTINGS, "npm:@dieulc/pi-office-bridge@^0.4.1");
    expect(second.changed).toBe(false);
    expect(second.action).toBe("unchanged");
    expect(readPackageEntries(JSON.parse((await fs.readTextFile(SETTINGS)) ?? "{}"))).toHaveLength(
      1,
    );
  });

  it("does not modify the file when settings.json is invalid", async () => {
    const broken = "{ broken";
    const fs = createMemoryFsPort({ files: { [SETTINGS]: broken } });
    await expect(
      addPackageToSettings(fs, SETTINGS, "npm:@dieulc/pi-office-bridge@^0.4.1"),
    ).rejects.toBeInstanceOf(SettingsParseError);
    expect(await fs.readTextFile(SETTINGS)).toBe(broken);
  });
});

describe("removePackageFromSettings", () => {
  it("removes the package and reports it", async () => {
    const fs = createMemoryFsPort({
      files: {
        [SETTINGS]: JSON.stringify({
          packages: ["npm:pi-lens", "npm:@dieulc/pi-office-bridge@^0.4.1"],
        }),
      },
    });
    const result = await removePackageFromSettings(fs, SETTINGS, "@dieulc/pi-office-bridge");
    expect(result.changed).toBe(true);
    expect(result.removed).toEqual(["npm:@dieulc/pi-office-bridge@^0.4.1"]);
    expect(readPackageEntries(JSON.parse((await fs.readTextFile(SETTINGS)) ?? "{}"))).toEqual([
      "npm:pi-lens",
    ]);
  });
});

describe("backupFile", () => {
  it("copies the file into the backup directory", async () => {
    const backupDir = path.join(AGENT_DIR, "backups");
    const fs = createMemoryFsPort({ files: { [SETTINGS]: "{}" } });
    const target = await backupFile(fs, SETTINGS, backupDir, "2026-09-18T00-00-00-000Z");
    expect(target).toBe(path.join(backupDir, "settings.json.2026-09-18T00-00-00-000Z.bak"));
    expect(await fs.readTextFile(target ?? "")).toBe("{}");
  });

  it("returns null when the file does not exist", async () => {
    const fs = createMemoryFsPort();
    expect(await backupFile(fs, SETTINGS, path.join(AGENT_DIR, "backups"), "x")).toBeNull();
  });
});
