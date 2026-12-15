// Publish the site to oer.dmd.psu.edu: the same read-only copy as GitHub
// Pages (learning-materials/scripts/build-pages.mjs: published pages only,
// HAX's code included, no editing), copied to the server's folder with rsync.
//
//   node --env-file=.env.local scripts/deploy-oer.mjs          # preview
//   node --env-file=.env.local scripts/deploy-oer.mjs --go     # upload
//
// .env.local:
//   OER_DEPLOY_TARGET=user@host:/path/to/OER/   the folder Apache serves
//   OER_DOMAIN=https://oer.dmd.psu.edu/         optional, this is the default
//
// 1. Builds into a temporary folder with links for OER_DOMAIN, using the HAX
//    version installed here (node_modules/@haxtheweb/haxcms-nodejs).
// 2. Adds an .htaccess: no folder listings, and the right types for .mjs and
//    .webmanifest.
// 3. Compares the build's site.json with the live one and lists the pages it
//    adds and takes off, then shows what rsync would change.
// 4. With --go, uploads (rsync --delete: files gone from the build go from
//    the server folder too) and checks the home page answers. If Apache
//    refuses the .htaccess (500: the folder doesn't allow overrides), it's
//    taken off again so the site still works.
//
// Uses ssh's own keys and config (~/.ssh/config); it never asks for or stores
// a password. HAXcms commits locally but never pushes: this deploys what's on
// disk in learning-materials/, pushed or not.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const SITE = path.join(ROOT, "learning-materials");
const HAX_PUBLIC = path.join(ROOT, "node_modules/@haxtheweb/haxcms-nodejs/dist/public");
const GO = process.argv.includes("--go");
const DOMAIN = (process.env.OER_DOMAIN || "https://oer.dmd.psu.edu/").replace(/\/?$/, "/");
const TARGET = (process.env.OER_DEPLOY_TARGET || "").replace(/\/?$/, "/");

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: opts.capture ? "pipe" : "inherit", encoding: "utf8", ...opts });
  if (r.status !== 0) {
    if (opts.capture) process.stderr.write(r.stderr || "");
    console.error(`${cmd} failed (exit ${r.status})`);
    process.exit(1);
  }
  return r.stdout || "";
};

if (GO && !TARGET.includes(":")) {
  console.error("set OER_DEPLOY_TARGET=user@host:/path/to/OER/ in .env.local, and run with --env-file=.env.local");
  process.exit(1);
}
if (!existsSync(path.join(HAX_PUBLIC, "build"))) {
  console.error(`HAX's code isn't installed at ${HAX_PUBLIC}: run npm install in ${ROOT}`);
  process.exit(1);
}

/* ---------- 1. build ---------- */

const OUT = mkdtempSync(path.join(os.tmpdir(), "oer-deploy-"));
console.log(`building for ${DOMAIN} in ${OUT}`);
run("node", [path.join(SITE, "scripts/build-pages.mjs"), OUT, "--domain", DOMAIN, "--hax-build", HAX_PUBLIC]);
rmSync(path.join(OUT, ".nojekyll"), { force: true }); // GitHub Pages only

/* ---------- 2. Apache ---------- */

const HTACCESS = path.join(OUT, ".htaccess");
writeFileSync(
  HTACCESS,
  `# written by nu-hax/scripts/deploy-oer.mjs
Options -Indexes
DirectoryIndex index.html
AddType text/javascript .mjs
AddType application/manifest+json .webmanifest
`,
);

/* ---------- 3. what changes ---------- */

const built = JSON.parse(readFileSync(path.join(OUT, "site.json"), "utf8")).items;
let live = null;
try {
  const res = await fetch(new URL("site.json", DOMAIN), { signal: AbortSignal.timeout(20000) });
  if (res.ok) live = (await res.json()).items;
  else if (res.status !== 404) console.log(`couldn't read the live site.json (HTTP ${res.status})`);
} catch (e) {
  console.log(`couldn't read the live site.json (${e.message})`);
}
const list = (label, items) => {
  console.log(`${label}: ${items.length}`);
  for (const i of items.slice(0, 40)) console.log(`  ${i.title}  (${i.slug})`);
  if (items.length > 40) console.log(`  … and ${items.length - 40} more`);
};
console.log(`\nthe build has ${built.length} pages`);
if (!live) console.log("nothing live yet: this is the first deploy");
else {
  const liveIds = new Set(live.map((i) => i.id));
  const builtIds = new Set(built.map((i) => i.id));
  list("pages it adds", built.filter((i) => !liveIds.has(i.id)));
  list("pages it takes off", live.filter((i) => !builtIds.has(i.id)));
}

/* ---------- 4. upload ---------- */

// rsync 2.6.9 (macOS) and later: files world-readable, folders listable;
// --checksum, since every build is new and its file times say nothing
const rsync = (extra) => run("rsync", ["-rltzc", "--delete", "--chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r", ...extra, `${OUT}/`, TARGET]);

if (!TARGET.includes(":")) {
  console.log("\nno OER_DEPLOY_TARGET set, so no server comparison. The build is in", OUT);
  process.exit(0);
}
// --delete empties whatever folder it's pointed at of everything else, and
// this server also holds Curator Studio and the DMD site: upload only into a
// folder that's empty or that this script deployed to before (its marker).
const MARKER = ".oer-deploy";
writeFileSync(path.join(OUT, MARKER), `${DOMAIN}\n`);
const [host, dir] = [TARGET.slice(0, TARGET.indexOf(":")), TARGET.slice(TARGET.indexOf(":") + 1)];
const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const check = spawnSync("ssh", [host, `cd ${q(dir || ".")} && { test -e ${MARKER} && echo ours || { test -z "$(ls -A)" && echo empty; } || echo other; }`], { encoding: "utf8" });
const where = check.stdout.trim();
if (check.status !== 0 || !["ours", "empty"].includes(where)) {
  console.error(
    where === "other"
      ? `\n${TARGET} has files this script didn't put there, so it won't upload (rsync --delete would remove them). Check OER_DEPLOY_TARGET; if it's right, empty the folder first.`
      : `\ncouldn't look in ${TARGET} over ssh:\n${check.stderr}`,
  );
  rmSync(OUT, { recursive: true, force: true });
  process.exit(1);
}
console.log(`\n${TARGET} is ${where === "ours" ? "a folder this script deployed to before" : "empty"}`);

if (!GO) {
  console.log(`\nwhat rsync would change in ${TARGET}:`);
  rsync(["--dry-run", "--stats"]);
  rmSync(OUT, { recursive: true, force: true });
  console.log("\npreview only: run again with --go to upload");
  process.exit(0);
}

console.log(`\nuploading to ${TARGET}`);
rsync(["--stats"]);
const status = async () => {
  try {
    return (await fetch(DOMAIN, { signal: AbortSignal.timeout(20000) })).status;
  } catch (e) {
    return e.message;
  }
};
let home = await status();
if (home === 500) {
  console.log("the home page answers 500: Apache doesn't allow this .htaccess here, so it comes off");
  rmSync(HTACCESS);
  rsync([]);
  home = await status();
}
rmSync(OUT, { recursive: true, force: true });
console.log(home === 200 ? `\nlive at ${DOMAIN}` : `\nuploaded, but ${DOMAIN} answers ${home}: check the server`);
if (home !== 200) process.exit(1);
