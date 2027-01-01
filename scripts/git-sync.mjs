import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Tarik update terbaru dari GitHub (mis. status sent_to_inbox dari GitHub Actions)
// dengan aman meski ada perubahan lokal yang belum di-commit.
const res = spawnSync("git", ["pull", "--rebase", "--autostash"], {
  cwd: ROOT_DIR,
  stdio: "inherit",
});

if (res.status !== 0) {
  console.error("\n❌ Gagal sinkronisasi git (mungkin sedang offline atau ada konflik).");
  process.exit(res.status ?? 1);
}
console.log("\n✅ Repo lokal sudah sinkron dengan GitHub.");
