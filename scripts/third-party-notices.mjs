import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const read = (file) => readFileSync(file, "utf8");
const inventory = [];
const notices = new Map();

function include(directory, name, license, source) {
  if (!license) throw new Error(`Missing license metadata for ${name}`);
  inventory.push(`${name}  |  ${license}  |  ${source}`);
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    if (!file.isFile() || !/^(licen[cs]e|copying|notice)([._-]|$)/i.test(file.name)) continue;
    const body = read(join(directory, file.name)).replaceAll("\r\n", "\n").trim();
    if (!body) continue;
    if (!notices.has(body)) notices.set(body, new Set());
    notices.get(body).add(name);
  }
}

const { packages } = JSON.parse(read("package-lock.json"));
for (const [directory, pkg] of Object.entries(packages)) {
  if (!directory || pkg.dev) continue;
  const name = directory.split("node_modules/").at(-1);
  include(directory, `${name}@${pkg.version}`, pkg.license, pkg.resolved);
}

const metadata = execFileSync(
  "cargo",
  ["metadata", "--locked", "--format-version", "1", "--manifest-path", "src-tauri/Cargo.toml"],
  { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
);
for (const pkg of JSON.parse(metadata).packages) {
  if (!pkg.source) continue;
  include(
    dirname(pkg.manifest_path),
    `${pkg.name} ${pkg.version}`,
    pkg.license,
    `https://crates.io/api/v1/crates/${pkg.name}/${pkg.version}/download`,
  );
}

const sections = [
  "Third-party packages and source archives (including build and platform dependencies)",
  inventory.sort().join("\n"),
  "See the adjacent files for additional terms and font notices.",
];
for (const [body, owners] of notices) {
  sections.push([...owners].sort().join(", ") + "\n\n" + body);
}
writeFileSync("licenses/THIRD-PARTY.txt", sections.join("\n\n---\n\n") + "\n");
console.log(`Collected ${notices.size} distinct notices for ${inventory.length} packages.`);
