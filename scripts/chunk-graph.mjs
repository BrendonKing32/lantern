// Builds the app into a scratch folder and reports its production chunk graph: the static
// dependency closures of the app shell (index.html's entry) and of the novel view, every
// dynamically imported chunk, and their raw and gzip sizes. Used to check that code split
// out of the initial load really left it (docs/design/split-novel-view.md).
//
//   node scripts/chunk-graph.mjs [--json out.json] [--out dir]

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "vite";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const outDir = flag("--out") ?? mkdtempSync(join(tmpdir(), "lantern-chunks-"));
const scratch = !flag("--out");
const root = process.cwd();

/** Source files whose chunk placement is checked. */
const WATCHED = {
  ProjectView: "src/components/ProjectView.tsx",
  SubmissionsView: "src/components/SubmissionsView.tsx",
  TimelineView: "src/components/TimelineView.tsx",
  AnalyticsView: "src/components/AnalyticsView.tsx",
  BookStructure: "src/components/BookStructure.tsx",
  ThemeDesigner: "src/components/ThemeDesigner.tsx",
  RelationshipMap: "src/components/RelationshipMap.tsx",
  SeriesGuideView: "src/components/SeriesGuideView.tsx",
  SeriesSearchView: "src/components/SeriesSearchView.tsx",
  SeriesTimelineView: "src/components/SeriesTimelineView.tsx",
};

let files;
await build({
  logLevel: "warn",
  build: { outDir, emptyOutDir: true },
  plugins: [{
    name: "chunk-graph",
    generateBundle(_, bundle) {
      files = Object.values(bundle).map((f) => ({
        fileName: f.fileName,
        type: f.type,
        isEntry: f.type === "chunk" && f.isEntry,
        imports: f.type === "chunk" ? f.imports : [],
        dynamicImports: f.type === "chunk" ? f.dynamicImports : [],
        css: f.type === "chunk" ? [...(f.viteMetadata?.importedCss ?? [])] : [],
        modules: f.type === "chunk" ? f.moduleIds.map((id) => relative(root, id.replace(/\?.*$/, ""))) : [],
        rendered: f.type === "chunk" ? Object.fromEntries(Object.entries(f.modules).map(([id, m]) => [relative(root, id.replace(/\?.*$/, "")), m.renderedLength])) : {},
        size: Buffer.byteLength(f.type === "chunk" ? f.code : f.source),
        gzip: gzipSync(f.type === "chunk" ? f.code : f.source).length,
      }));
    },
  }],
});

const byName = new Map(files.map((f) => [f.fileName, f]));
const chunkOf = (src) => files.find((f) => f.modules.includes(src))?.fileName;
const closure = (start) => {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const f = byName.get(name);
    for (const i of f.imports) visit(i);
    for (const c of f.css) seen.add(c);
  };
  visit(start);
  return [...seen];
};
const total = (names) => names.reduce((t, n) => ({ raw: t.raw + byName.get(n).size, gzip: t.gzip + byName.get(n).gzip }), { raw: 0, gzip: 0 });
const kb = (n) => `${(n / 1024).toFixed(1)} KiB`;

const entry = files.find((f) => f.isEntry).fileName;
const shell = closure(entry);
const projectChunk = chunkOf(WATCHED.ProjectView);
const project = closure(projectChunk).filter((n) => !shell.includes(n));

const report = {
  shell: { files: shell, ...total(shell) },
  projectView: { files: project, ...total(project) },
  watched: Object.fromEntries(Object.entries(WATCHED).map(([name, src]) => {
    const chunk = chunkOf(src);
    return [name, { chunk, renderedBytes: byName.get(chunk)?.rendered[src] ?? 0, inShell: shell.includes(chunk), inProjectViewClosure: project.includes(chunk) }];
  })),
  deferred: Object.fromEntries(
    [...new Set(files.flatMap((f) => f.dynamicImports))]
      .filter((n) => n !== projectChunk)
      .map((n) => {
        const own = closure(n).filter((x) => !shell.includes(x) && !project.includes(x));
        return [n, { modules: byName.get(n).modules.filter((m) => m.startsWith("src/")), own: own, ...total(own) }];
      }),
  ),
};

console.log(`Shell (${entry}) static closure: ${shell.length} files, ${kb(report.shell.raw)} raw, ${kb(report.shell.gzip)} gzip`);
for (const f of shell) console.log(`  ${f}  ${kb(byName.get(f).size)} / ${kb(byName.get(f).gzip)}`);
console.log(`ProjectView (${projectChunk}) static closure beyond the shell: ${project.length} files, ${kb(report.projectView.raw)} raw, ${kb(report.projectView.gzip)} gzip`);
for (const f of project) console.log(`  ${f}  ${kb(byName.get(f).size)} / ${kb(byName.get(f).gzip)}  ${byName.get(f).modules.length} modules, e.g. ${byName.get(f).modules.filter((m) => m.startsWith("src/")).slice(0, 3).join(", ")}`);
console.log("Watched modules:");
for (const [name, w] of Object.entries(report.watched)) console.log(`  ${name}: ${w.chunk} (${kb(w.renderedBytes)} rendered)${w.inShell ? " [IN SHELL]" : ""}${w.inProjectViewClosure ? " [IN PROJECTVIEW CLOSURE]" : ""}`);
console.log("Dynamic chunks (files beyond shell + ProjectView closures):");
for (const [name, d] of Object.entries(report.deferred)) console.log(`  ${name}: ${kb(d.raw)} raw, ${kb(d.gzip)} gzip  [${d.modules.slice(0, 4).join(", ")}${d.modules.length > 4 ? ", …" : ""}]`);
if (flag("--json")) writeFileSync(flag("--json"), JSON.stringify(report, null, 2));
if (scratch) rmSync(outDir, { recursive: true, force: true });
