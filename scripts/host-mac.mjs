import { spawn } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
loadEnvFile(".env");
const site = new URL(process.argv[2] || process.env.PUBLIC_APP_URL || "");
if (
  site.protocol !== "https:" ||
  site.username ||
  site.password ||
  site.pathname !== "/"
)
  throw new Error(
    "Pass your canonical HTTPS Vercel URL, e.g. npm run host:mac -- https://your-site.vercel.app",
  );
await access(".next/BUILD_ID");
const children = [];
let stopping = false;
const childEnv = {
  ...process.env,
  NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS || "/etc/ssl/cert.pem",
  MAC_BACKEND_ORIGIN: "",
  NEXT_DIST_DIR: ".next",
};
function launch(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: childEnv,
    stdio: "inherit",
    ...options,
  });
  children.push(child);
  child.on("error", (e) => {
    console.error(`${command} failed: ${e.message}`);
    stop(1);
  });
  return child;
}
async function tunnel(port) {
  return new Promise((resolve, reject) => {
    const child = launch(
      "cloudflared",
      [
        "tunnel",
        "--url",
        `http://127.0.0.1:${port}`,
        "--protocol",
        "http2",
        "--no-autoupdate",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let settled = false;
    let logs = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Tunnel startup timed out"));
    }, 45000);
    const read = (chunk) => {
      logs = (logs + chunk.toString()).slice(-16000);
      const match = logs.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(match[0]);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("exit", (code) => {
      clearTimeout(timeout);
      if (!settled)
        reject(new Error("Tunnel exited before publishing its URL"));
      else if (!stopping) {
        console.error(`Tunnel stopped (${code}). Restart this host command.`);
        stop(1);
      }
    });
  });
}
function run(command, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env: childEnv,
      stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    });
    if (input !== undefined) child.stdin.end(input);
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)),
    );
  });
}
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 2500).unref();
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
try {
  const api = process.env.MAC_API_TUNNEL_URL || (await tunnel(3300));
  const battle = process.env.MAC_BATTLE_TUNNEL_URL || (await tunnel(3301));
  for (const origin of [api, battle])
    if (new URL(origin).protocol !== "https:")
      throw new Error("Tunnel endpoints must use HTTPS");
  const env = {
    ...childEnv,
    APP_URL: site.origin,
    NEXTAUTH_URL: site.origin,
    BATTLE_SERVICE_URL: battle.replace("https:", "wss:"),
    BATTLE_PORT: "3301",
    BATTLE_HOST: "127.0.0.1",
  };
  const web = launch(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "127.0.0.1",
      "-p",
      "3300",
    ],
    { env },
  );
  const worker = launch("node_modules/.bin/tsx", ["services/battle.ts"], {
    env,
  });
  for (const child of [web, worker])
    child.on("exit", (code) => {
      if (!stopping) {
        console.error(`Backend stopped (${code}).`);
        stop(1);
      }
    });
  launch("caffeinate", ["-i", "-w", String(process.pid)]);
  await mkdir(".hosting", { recursive: true });
  await writeFile(
    ".hosting/runtime.json",
    JSON.stringify(
      {
        site: site.origin,
        api,
        battle: env.BATTLE_SERVICE_URL,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log(
    `Frontend: ${site.origin}\nMac API: ${api}\nMac battles: ${env.BATTLE_SERVICE_URL}\nKeep this terminal running and the Mac awake with its lid open. Ctrl+C stops this hosting session.`,
  );
  if (process.argv.includes("--sync-vercel")) {
    await run(
      "vercel",
      ["env", "add", "MAC_BACKEND_ORIGIN", "production", "--force"],
      api + "\n",
    );
    await run("vercel", ["--prod", "--yes"]);
  } else
    console.log(
      `Vercel production MAC_BACKEND_ORIGIN must equal ${api}. Redeploy after changing it, or use --sync-vercel.`,
    );
} catch (e) {
  console.error(e.message);
  stop(1);
}
