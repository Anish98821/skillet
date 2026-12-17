import { build } from "esbuild";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// The starter files `skillet setup` puts in a new skills repo.
const templateDir = fileURLToPath(new URL("../../template/", import.meta.url));
const template = {};
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else template[relative(templateDir, p).split("\\").join("/")] = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  }
})(templateDir);
await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  outfile: "dist/skillet.cjs",
  banner: { js: "#!/usr/bin/env node" },
  define: { VERSION: JSON.stringify(version), TEMPLATE: JSON.stringify(template) },
  loader: { ".md": "text" },
  legalComments: "none",
});
