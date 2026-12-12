import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPO_ROOT,
  DocsSyncError,
  buildFrontmatter,
  extractTitleAndDescription,
  routeForSource,
  rewriteLink,
  syncDocs,
} from "../scripts/sync-docs.mjs";

const source = "docs/guide/getting-started.md";
const packageJson = JSON.parse(readFileSync(join(DEFAULT_REPO_ROOT, "package.json"), "utf8")) as {
  version: string;
};
const currentVersion = packageJson.version;

/** Every Markdown source under docs/, repo-relative with forward slashes. */
function docsSources(dir = join(DEFAULT_REPO_ROOT, "docs"), prefix = ""): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return docsSources(dir, relative);
      return entry.name.endsWith(".md") ? [`docs/${relative}`] : [];
    })
    .sort((left, right) => left.localeCompare(right));
}

describe("docs sync", () => {
  it("maps every docs source and keeps the release routes dotted", () => {
    const manifest = syncDocs({ validate: true });
    const sources = docsSources();
    const releaseVersions = sources
      .map((source) => /^docs\/releases\/v(.+)\.md$/.exec(source)?.[1])
      .filter((version): version is string => version !== undefined)
      .sort((left, right) => {
        const [aMajor = 0, aMinor = 0, aPatch = 0] = left.split(".").map(Number);
        const [bMajor = 0, bMinor = 0, bPatch = 0] = right.split(".").map(Number);
        return bMajor - aMajor || bMinor - aMinor || bPatch - aPatch;
      });
    // Every source is mapped exactly once, so a new doc cannot hide behind a
    // stale count.
    expect(manifest.docs.map((doc: { source: string }) => doc.source)).toEqual(sources);
    expect(manifest.version).toBe(currentVersion);
    expect(manifest.docs.map((doc: { route: string }) => doc.route)).toEqual(
      expect.arrayContaining([
        "/docs/",
        "/guide/getting-started/",
        "/architecture/app-shell/",
        `/releases/v${currentVersion}/`,
      ]),
    );
    // Releases are the v*.md subset, newest first, each on its dotted route.
    expect(manifest.releases.map((release: { version: string | null }) => release.version)).toEqual(
      releaseVersions,
    );
    for (const release of manifest.releases as Array<{ version: string; route: string }>) {
      expect(release.route).toBe(`/releases/v${release.version}/`);
    }
  });

  it("routes docs README to /docs/ and keeps the source for edit links", () => {
    expect(routeForSource("docs/README.md")).toBe("/docs/");
    expect(routeForSource("docs/guide/getting-started.md")).toBe("/guide/getting-started/");
  });

  it("rewrites doc-to-doc links, anchors, repo files and external links", () => {
    expect(rewriteLink("../architecture/app-shell.md#ipc", source, DEFAULT_REPO_ROOT)).toBe(
      "/architecture/app-shell/#ipc",
    );
    expect(rewriteLink("projects.md", source, DEFAULT_REPO_ROOT)).toBe("/guide/projects/");
    expect(rewriteLink("../README.md", source, DEFAULT_REPO_ROOT)).toBe("/docs/");
    expect(
      rewriteLink("../../LICENSE", `docs/releases/v${currentVersion}.md`, DEFAULT_REPO_ROOT),
    ).toBe("https://github.com/dieuluucanh/pi-desktop/blob/main/LICENSE");
    expect(rewriteLink("https://pi.dev", source, DEFAULT_REPO_ROOT)).toBe("https://pi.dev");
    expect(rewriteLink("#updates", source, DEFAULT_REPO_ROOT)).toBe("#updates");
  });

  it("fails on an unknown local target instead of leaving a broken link", () => {
    expect(() => rewriteLink("../missing.md", source, DEFAULT_REPO_ROOT)).toThrow(DocsSyncError);
  });

  it("builds frontmatter with escaped values and removes the H1 from the body", () => {
    const tree = unified()
      .use(remarkParse)
      .parse("# Hello: one\n\nThe first paragraph with `code`.\n\n## Next\n");
    const { title, description } = extractTitleAndDescription(tree, source);
    expect(title).toBe("Hello: one");
    expect(description).toBe("The first paragraph with code.");
    expect(tree.children.some((node: { type: string }) => node.type === "heading")).toBe(true);

    const frontmatter = buildFrontmatter({ title, description, sourceRel: source });
    expect(frontmatter).toContain('title: "Hello: one"');
    expect(frontmatter).toContain("editUrl:");
  });

  it("removes the H1 and leaves no source-relative Markdown links in generated pages", () => {
    syncDocs();
    const generated = readFileSync(
      join(DEFAULT_REPO_ROOT, "site", "src", "content", "docs", "guide", "getting-started.md"),
      "utf8",
    );
    expect(generated.startsWith("---\ntitle:")).toBe(true);
    expect(generated).not.toContain("](getting-started.md");
    expect(generated).not.toContain("](../");
  });

  it("fails a source with frontmatter, keeping docs/ as the plain source", () => {
    const tree = unified().use(remarkParse).parse("No heading here.\n");
    expect(() => extractTitleAndDescription(tree, "docs/bad.md")).toThrow(DocsSyncError);
  });
});
