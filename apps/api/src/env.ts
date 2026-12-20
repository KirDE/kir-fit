import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

// npm runs in apps/api, while the production server starts at the repo root.
// Keep explicit environment variables ahead of workspace and repo defaults.
for (const path of ["../.env", "../../../.env"]) {
  const file = new URL(path, import.meta.url);
  if (existsSync(file)) loadEnvFile(file);
}
