// Bundles the editor page into ../build/web for the app to load.
import { cp, mkdir, rm } from "node:fs/promises";

const out = new URL("../build/web/", import.meta.url).pathname;
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const result = await Bun.build({
  entrypoints: ["./src/main.ts"],
  outdir: out,
  minify: true,
  target: "browser",
  naming: "[name].[ext]",
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
await cp("./src/index.html", out + "index.html");
console.log(result.outputs.map((o) => `${o.path.replace(out, "")} ${(o.size / 1024).toFixed(0)}K`).join("\n"));
