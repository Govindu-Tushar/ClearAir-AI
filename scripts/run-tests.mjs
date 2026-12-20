import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const rootDir = process.cwd();
const outDir = path.join(rootDir, ".tmp-tests");
fs.rmSync(outDir, { recursive: true, force: true });

const tsconfigPath = path.join(rootDir, ".tmp-tsconfig.test.json");
fs.writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2020",
        module: "commonjs",
        moduleResolution: "node",
        ignoreDeprecations: "6.0",
        esModuleInterop: true,
        strict: true,
        skipLibCheck: true,
        types: ["node"],
        outDir: ".tmp-tests",
        rootDir: ".",
        paths: {
          "@/*": ["./src/*"],
        },
      },
      include: [
        "tests/**/*.ts",
        "src/types/**/*.ts",
        "src/lib/**/*.ts",
        "src/data/**/*.ts",
        "src/services/**/*.ts",
        "infrastructure/functions/**/*.ts",
      ],
    },
    null,
    2
  )
);

try {
  const require = createRequire(import.meta.url);
  const tscBin = require.resolve("typescript/bin/tsc");
  execFileSync(process.execPath, [tscBin, "-p", tsconfigPath], {
    stdio: "inherit",
  });

  // Register @/ alias resolver for compiled CJS test output
  const loaderPath = path.join(outDir, "alias-loader.cjs");
  fs.writeFileSync(
    loaderPath,
    `const Module = require("node:module");
const path = require("node:path");
const origResolve = Module._resolveFilename;
const srcRoot = ${JSON.stringify(path.join(outDir, "src"))};
Module._resolveFilename = function(request, parent, isMain, options) {
  if (request.startsWith("@/")) {
    const mapped = path.join(srcRoot, request.slice(2));
    return origResolve.call(this, mapped, parent, isMain, options);
  }
  return origResolve.call(this, request, parent, isMain, options);
};
`
  );

  execFileSync(
    process.execPath,
    [
      "--require",
      loaderPath,
      "--test",
      path.join(outDir, "tests", "phase3.test.js"),
      path.join(outDir, "tests", "phase4-rate-limit.test.js"),
      path.join(outDir, "tests", "phase5-lambdas.test.js"),
      path.join(outDir, "tests", "phase5-4-frontend-integration.test.js"),
      path.join(outDir, "tests", "phase6-bedrock.test.js"),
      path.join(outDir, "tests", "phase6-grounding.test.js"),
      path.join(outDir, "tests", "phase6-4-frontend.test.js"),
      path.join(outDir, "tests", "phase6-5-audit.test.js"),
      path.join(outDir, "tests", "phase6-6-cost-abuse.test.js"),
      path.join(outDir, "tests", "phase6-7-analytics-provider.test.js"),
      path.join(outDir, "tests", "phase7-4-1-polish.test.js"),
      path.join(outDir, "tests", "phase9-1-telemetry-integrity.test.js"),
    ],
    { stdio: "inherit" }
  );
} finally {
  fs.rmSync(tsconfigPath, { force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
}
