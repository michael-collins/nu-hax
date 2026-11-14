// Page status and one-line tables: Page details → General → Status saves
// Draft, Work in progress or Published (metadata.published + oerWip), and a
// work-in-progress page shows its badge in the Resources table and its page
// header; the table's cells keep to one line, and a row cut short opens its
// preview card (ui/row-peek.js) on focus, which Esc closes. Saves to the copy.
import { readFileSync } from "node:fs";
import path from "node:path";

const SLUG = "resources/3d-textures";

const deepFind = `(sel) => { const out = []; const walk = (n) => { n.querySelectorAll?.(sel).forEach((x) => out.push(x)); n.querySelectorAll?.("*").forEach((x) => x.shadowRoot && walk(x.shadowRoot)); }; walk(document); return out; }`;

export default async function (ctx) {
  const results = [];
  const stored = () => JSON.parse(readFileSync(path.join(ctx.siteDir, "site.json"), "utf8")).items.find((i) => i.slug === SLUG)?.metadata || {};

  async function setStatus(value) {
    await ctx.open(`/${SLUG}`);
    await ctx.page.evaluate(async (value, deepFind) => {
      const find = eval(deepFind);
      let pd = find("oer-page-details")[0];
      if (!pd) document.body.append((pd = document.createElement("oer-page-details")));
      pd.show(HAXCMS.requestAvailability().store.activeId, { section: "general" });
      await new Promise((r) => setTimeout(r, 500));
      const radios = [...pd.shadowRoot.querySelectorAll('.status-choices input[type="radio"]')];
      radios[["draft", "wip", "published"].indexOf(value)].click();
      pd.shadowRoot.querySelector(".btn.primary").click();
    }, value, deepFind);
    await ctx.waitFor(() => !document.querySelector("oer-page-details")?.open, { timeout: 30000, what: "Page details to save and close" });
    await new Promise((r) => setTimeout(r, 1500));
  }

  await setStatus("wip");
  let m = stored();
  results.push({ name: "Work in progress saves as published, marked unfinished", pass: m.published === true && m.oerWip === true, detail: JSON.stringify({ published: m.published, oerWip: m.oerWip }) });

  const header = await ctx.page.evaluate((deepFind) => eval(deepFind)("oer-page-header")[0]?.shadowRoot?.querySelector(".meta")?.textContent.replace(/\s+/g, " ").trim(), deepFind);
  results.push({ name: "the page header says Work in progress", pass: /Work in progress/.test(header || ""), detail: header });

  await ctx.open("/resources");
  const table = await ctx.page.evaluate(async (slug, deepFind) => {
    const sr = eval(deepFind)("oer-collection")[0].shadowRoot;
    const rows = [...sr.querySelectorAll("tbody tr")];
    const row = rows.find((r) => r.querySelector(".peek-title")?.getAttribute("href") === slug);
    const lineHeights = rows.map((r) => [...r.querySelectorAll(".clip, .peek-title, .peek-desc")].map((e) => e.getClientRects().length && e.offsetHeight)).flat();
    const clipped = rows.find((r) => [...r.querySelectorAll(".clip, .peek-title, .peek-desc")].some((e) => e.scrollWidth > e.clientWidth + 1));
    clipped?.querySelector(".peek-title")?.focus({ focusVisible: true });
    await new Promise((r) => setTimeout(r, 300));
    const card = sr.querySelector(".peek");
    return { badge: row?.querySelector(".title")?.textContent.replace(/\s+/g, " ").trim(), tallest: Math.max(...lineHeights), hasClipped: !!clipped, cardOpen: card.classList.contains("open"), cardText: card.textContent.slice(0, 80) };
  }, SLUG, deepFind);
  results.push({ name: "the table shows the Work in progress badge", pass: /Work in progress/.test(table.badge || ""), detail: table.badge });
  results.push({ name: "every table cell keeps to one line", pass: table.tallest < 30, detail: `tallest line box ${table.tallest}px` });
  results.push({ name: "focus on a row cut short opens its preview card", pass: !table.hasClipped || table.cardOpen, detail: table.cardText });
  await ctx.page.keyboard.press("Escape");
  const closed = await ctx.page.evaluate((deepFind) => !eval(deepFind)("oer-collection")[0].shadowRoot.querySelector(".peek").classList.contains("open"), deepFind);
  results.push({ name: "Esc closes the preview card", pass: closed });

  await setStatus("draft");
  m = stored();
  results.push({ name: "Draft saves as unpublished, no longer marked", pass: m.published === false && m.oerWip === false, detail: JSON.stringify({ published: m.published, oerWip: m.oerWip }) });
  return results;
}
