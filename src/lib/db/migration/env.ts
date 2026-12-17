import fs from "node:fs";
import path from "node:path";

/** Reads .env.local and .env without overriding values already in the process. */
export function loadEnvFiles(...names: string[]): void {
  for (const name of names) {
    const file = path.join(process.cwd(), name);
    if (!fs.existsSync(file)) continue;

    const text = fs.readFileSync(file, "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim().replace(/^export\s+/, "");
      if (!line || line.startsWith("#")) continue;

      const equal = line.indexOf("=");
      if (equal < 0) continue;

      const key = line.slice(0, equal).trim();
      let value = line.slice(equal + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}