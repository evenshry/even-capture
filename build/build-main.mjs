// ============================================================
// Electron 主进程 / preload 构建脚本（esbuild）
// 产物：dist-electron/main.cjs、dist-electron/preload.cjs
// --watch 进入监听模式（配合 yarn dev 的 concurrently）
// ============================================================
import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");

/** @type {import("esbuild").BuildOptions} */
const options = {
  entryPoints: ["electron/main.ts", "electron/preload.ts"],
  outdir: "dist-electron",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["electron"],
  sourcemap: true,
  logLevel: "info",
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log("[build-main] watching for changes...");
} else {
  await esbuild.build(options);
  console.log("[build-main] done");
}
