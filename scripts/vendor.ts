import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const body = await fetch("https://html.spec.whatwg.org/entities.json");
const json = await body.json();

const base = "A".charCodeAt(0);
const buckets = Array.from({ length: "z".charCodeAt(0) - base + 1 }, (): string[] => []);

for (const [key, { characters }] of Object.entries<{ characters: string }>(json)) {
  if (!key.endsWith(";")) {
    continue;
  }
  const name = key.slice(1, -1);
  const index = name.charCodeAt(0) - base;
  if (index < 0 || index >= buckets.length || name.includes(" ") || characters.includes(" ")) {
    throw new Error(`Invalid named character reference: ${key}`);
  }
  buckets[index].push(name.slice(1), characters);
}

const path = join(import.meta.dirname, "../packages/satorigear/src/inline/entities.ts");
await writeFile(path, `export const buckets = ${JSON.stringify(buckets.map((bucket) => bucket.join(" ")))};\n`);
