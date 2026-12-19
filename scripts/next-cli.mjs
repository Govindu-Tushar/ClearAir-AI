import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const subcommand = process.argv[2] ?? "dev";
const extraArgs = process.argv.slice(3);

let needsWasmFallback = false;
if (process.platform === "win32") {
  try {
    require("@next/swc-win32-x64-msvc");
  } catch {
    needsWasmFallback = true;
  }
}

const env = { ...process.env };
const args = [require.resolve("next/dist/bin/next"), subcommand, ...extraArgs];

if (needsWasmFallback) {
  env.NEXT_TEST_WASM = "1";
  env.NEXT_TEST_WASM_DIR = path.resolve("node_modules/@next/swc-wasm-nodejs");
  if ((subcommand === "dev" || subcommand === "build") && !args.includes("--webpack")) {
    args.push("--webpack");
  }
}

const child = spawn(process.execPath, args, {
  stdio: "inherit",
  env,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});
