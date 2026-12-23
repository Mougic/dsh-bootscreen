// verify-plugin.mjs — 产物与声明一致性检查（id 三处一致、版本、lib 存在）
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const patch = await readFile(path.join(root, "cordis.patch.yml"), "utf8");
const client = await readFile(path.join(root, "lib/client.js"), "utf8");
const host = await readFile(path.join(root, "lib/index.js"), "utf8");
const checks = [
  ["package name", pkg.name === "dsh-bootscreen"],
  ["cordis id/name", patch.includes("id: dsh-bootscreen") && patch.includes("name: dsh-bootscreen")],
  ["client load id", client.includes(`id: "dsh-bootscreen"`)],
  ["client version banner", client.includes(`v${pkg.version}`)],
  ["host version banner", host.includes(`v${pkg.version}`)],
  ["host exports apply", host.includes("apply")],
];
let failed = 0;
for (const [label, ok] of checks) { console.log(`${ok ? "ok" : "FAIL"} ${label}`); if (!ok) failed++; }
if (failed) process.exit(1);
console.log(`verify passed ${pkg.name}@${pkg.version}`);
