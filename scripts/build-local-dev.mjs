// Local-only build step for scripts/local-dev-server.mjs.
//
// Transpiles api/**/*.ts into .local-dev/api/**/*.js without type-checking.
// Production still uses Vercel's normal TypeScript function build.

import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const apiRoot = path.join(projectRoot, "api");
const outputRoot = path.join(projectRoot, ".local-dev");
const outputApiRoot = path.join(outputRoot, "api");

async function* typescriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      yield* typescriptFiles(fullPath);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      yield fullPath;
    }
  }
}

await rm(outputRoot, { recursive: true, force: true });
await mkdir(outputApiRoot, { recursive: true });
await writeFile(
  path.join(outputRoot, "package.json"),
  JSON.stringify({ type: "module" }, null, 2) + "\n",
);

let count = 0;

for await (const sourcePath of typescriptFiles(apiRoot)) {
  const relativePath = path.relative(apiRoot, sourcePath);
  const outputPath = path.join(
    outputApiRoot,
    relativePath.replace(/\.ts$/, ".js"),
  );
  const source = await readFile(sourcePath, "utf8");

  // TypeScript 7 no longer exposes the old JavaScript compiler API
  // (ts.transpileModule / ts.ModuleKind). Node 24 can strip erasable
  // TypeScript syntax itself, which is all these API handlers use.
  const outputText = stripTypeScriptTypes(source, {
    mode: "transform",
    sourceUrl: sourcePath,
  });

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, outputText);
  count += 1;
}

console.log(`Transpiled ${count} API file(s) into .local-dev/api.`);
