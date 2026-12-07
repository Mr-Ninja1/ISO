#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const nextDir = path.join(root, ".next");
const appCacheDir = path.join(nextDir, "server", "app");
const staleTenantRouteFiles = [
  /(?:^|\/)[^/]+\/templates\/import-document\.(?:html|rsc|meta)$/i,
  /(?:^|\/)[^/]+\/audits\.(?:html|rsc|meta)$/i,
  /(?:^|\/)[^/]+\/settings\.(?:html|rsc|meta)$/i,
];

function removeStaleTenantRouteFiles(directory) {
  if (!fs.existsSync(directory)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      removed += removeStaleTenantRouteFiles(entryPath);
    } else {
      const relativePath = path.relative(appCacheDir, entryPath).replace(/\\/g, "/");
      if (staleTenantRouteFiles.some((pattern) => pattern.test(relativePath))) {
        fs.rmSync(entryPath, { force: true });
        removed += 1;
      }
    }
  }
  return removed;
}

const removedRoutes = removeStaleTenantRouteFiles(appCacheDir);
console.log(`[startup] Purged ${removedRoutes} stale tenant page cache file(s).`);

await import(pathToFileURL(path.join(root, "server.js")).href);
