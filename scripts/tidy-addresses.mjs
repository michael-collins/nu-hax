// Tidy page addresses: a page in a section whose address isn't under the
// section's (/modeling-a-pawn in Exercises) moves under it
// (/exercises/modeling-a-pawn), and the pages under it follow. An archived
// version whose page was deleted (HAX's old delete left them at the top
// level) moves under its type's section, at <section>/<its page's name>/<version>.
// Each page keeps its old addresses in metadata.oerFormerSlugs, and
// learning-materials/scripts/build-pages.mjs makes them redirect.
// Addresses with a slash in a title (Pass/fail) are left as they are.
//   node --env-file=.env.local scripts/tidy-addresses.mjs [--dry-run]
// HAX_BASE and SITE_DIR point it at another copy. Safe to run again.
import { readFileSync } from "node:fs";
import path from "node:path";
import { connect } from "./lib/hax-api.mjs";

const SITE_DIR = process.env.SITE_DIR || new URL("../learning-materials/", import.meta.url).pathname;
const SITE = process.env.HAX_SITE || "learning-materials";
const DRY = process.argv.includes("--dry-run");

const items = JSON.parse(readFileSync(path.join(SITE_DIR, "site.json"), "utf8")).items;
const byId = new Map(items.map((i) => [i.id, i]));
const ids = new Set(items.map((i) => i.id));
const top = (slug) => items.find((i) => !i.parent && i.slug === slug);
const slugify = (s) =>
  String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// where an orphaned version of each type goes
const SECTION_OF_TYPE = { "oer:rubric": "rubrics", "oer:pathway": "pathways" };

const moves = new Map(); // id -> new slug
const moveTree = (page, slug) => {
  moves.set(page.id, slug);
  for (const c of items.filter((i) => i.parent === page.id)) {
    const rest = c.slug.startsWith(page.slug + "/") ? c.slug.slice(page.slug.length + 1) : c.slug.split("/").at(-1);
    moveTree(c, `${slug}/${rest}`);
  }
};

// pages in a top-level section, outside its address
for (const p of items) {
  const parent = byId.get(p.parent);
  if (!parent || parent.parent || p.metadata?.oerSnapshotOf) continue;
  if (p.slug.startsWith(parent.slug + "/")) continue;
  moveTree(p, `${parent.slug}/${p.slug}`);
}
// orphaned versions at the top level
for (const p of items) {
  const of = p.metadata?.oerSnapshotOf;
  if (p.parent || !of || ids.has(of)) continue;
  const section = top(SECTION_OF_TYPE[p.metadata?.pageType]);
  if (!section) {
    console.warn(`left: ${p.slug} (no section for ${p.metadata?.pageType})`);
    continue;
  }
  moves.set(p.id, `${section.slug}/${slugify(p.metadata.oerSnapshotTitle || "archived")}/${p.slug}`);
}

const taken = new Set(items.filter((i) => !moves.has(i.id)).map((i) => i.slug));
const out = [];
for (const [id, slug] of moves) {
  const p = byId.get(id);
  if (taken.has(slug)) throw new Error(`${slug} is already taken (moving ${p.slug})`);
  const orphan = p.metadata?.oerSnapshotOf && !p.parent;
  console.log(`${p.slug}  ->  ${slug}${orphan ? "  (under " + slug.split("/")[0] + ")" : ""}`);
  const former = [...new Set([...(p.metadata?.oerFormerSlugs || []), p.slug])].filter((s) => s !== slug);
  out.push({
    ...p,
    slug,
    parent: orphan ? top(slug.split("/")[0]).id : p.parent,
    contents: readFileSync(path.join(SITE_DIR, p.location), "utf8"),
    metadata: { ...p.metadata, overridePathauto: true, oerFormerSlugs: former },
    modified: true,
  });
}
console.log(`${out.length} page(s) to move${DRY ? " (dry run)" : ""}`);
if (DRY || !out.length) process.exit(0);
const api = await connect();
const res = await api.call("PATCH", "/x/api/v1/site/outline", { headers: api.headers, body: { site: { name: SITE }, items: out } });
if (!res.ok) throw new Error(`outline save failed (${res.status}): ${JSON.stringify(res.json).slice(0, 300)}`);
console.log("saved");
