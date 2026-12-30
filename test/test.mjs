// Runs worker.js in Cloudflare's own runtime against a stand-in for archive.org,
// and writes every SOAP answer to out/ so validate.py can check it against Sonos's schema.
import { Miniflare, Response as R } from "miniflare";
import fs from "node:fs"; import assert from "node:assert/strict";
const NS = "http://www.sonos.com/Services/1.1", T = "abcd2345efgh6789";
const asked = []; let down = false;
const mp3 = (stem, i, len) => [
  { name: `${stem}.mp3`, format: "VBR MP3", length: String(len), title: `0${i} - Chapter ${i}`, track: String(i) },
  { name: `${stem}_128kb.mp3`, format: "128Kbps MP3", length: String(len), title: `0${i} - Chapter ${i}`, track: String(i) },
  { name: `${stem}_64kb.mp3`, format: "64Kbps MP3", length: String(len + .02), title: `0${i} - Chapter ${i}`, track: String(i) }];
const items = {
  blind_2103_librivox: { metadata: { title: "הָעִיוָורֶת (The Blind)", creator: "יעקב שטיינברג (Jacob Steinberg)", collection: ["librivoxaudio", "audio_bookspoetry"],
      description: "<p>LibriVox recording of X &amp; Y.<br/>Read in Hebrew by Guy Lederfein.</p> Summary: a blind woman" },
    files: [...mp3("blind_02_steinberg", 2, 445.78), ...mp3("blind_01_steinberg", 1, 320.84), { name: "a.jpg", format: "JPEG" }] },
  old_book: { metadata: { title: "Old <Book> & Co", creator: ["A One", "B Two"], collection: "librivoxaudio" }, // no tracks, mm:ss, odd names
    files: [{ name: "o 10 é.mp3", format: "VBR MP3", length: "18:52" }, { name: "o 2 é.mp3", format: "VBR MP3", length: "1:00:01" }] },
  not_librivox: { metadata: { title: "Music", collection: ["etree"] }, files: [{ name: "x.mp3", format: "VBR MP3" }] },
};
const mf = new Miniflare({ modules: true, script: fs.readFileSync("../worker.js", "utf8"), compatibilityDate: "2026-01-01", d1Databases: ["DB"], bindings: { TOKEN: T },
  outboundService(req) {
    const u = new URL(req.url); asked.push(u);
    if (down) return new R("busy", { status: 503 });
    if (u.pathname === "/advancedsearch.php") {
      const rows = +u.searchParams.get("rows"), pg = +u.searchParams.get("page"), total = 250;
      const docs = Array.from({ length: Math.max(0, Math.min(rows, total - (pg - 1) * rows)) }, (_, i) => ({ identifier: `b${(pg - 1) * rows + i}`, title: `Book ${(pg - 1) * rows + i}`,
        creator: i % 2 ? "H. G. Wells" : "Jane Austen; Arthur Wells", description: "LibriVox recording. Read in English by J. S. Kenney" }));
      return R.json({ response: { numFound: total, docs } });
    }
    return R.json(items[u.pathname.split("/")[2]] ?? {});
  } });
const base = "http://librivox.me.workers.dev";
const call = (path, init) => mf.dispatchFetch(base + path, init);
let n = 0; fs.rmSync("out", { recursive: true, force: true }); fs.mkdirSync("out");
const soap = async (op, args = {}, ok = true, pre = "") => {
  const p = pre && pre + ":", x = Object.entries(args).map(([k, v]) => `<${p}${k}>${String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</${p}${k}>`).join("");
  const r = await call(`/${T}`, { method: "POST", headers: { "Content-Type": "text/xml", SOAPAction: `"${NS}#${op}"` },
    body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Header><credentials xmlns="${NS}"><deviceId>zz</deviceId></credentials></s:Header><s:Body><${p}${op} xmlns${pre && ":" + pre}="${NS}">${x}</${p}${op}></s:Body></s:Envelope>` });
  const t = await r.text(); assert.equal(r.status, ok ? 200 : 500, op + t);
  if (ok) fs.writeFileSync(`out/${String(++n).padStart(3, "0")}-${op}.xml`, t); else assert.match(t, /<s:Fault>/);
  return t;
};
const get = (id, index = 0, count = 100) => soap("getMetadata", { id, index, count });
const played = (o) => call(`/${T}/v2.3/timePlayed`, { method: "POST", body: JSON.stringify({ items: [o] }) });
const test = async (name, f) => { await f(); console.log("✓", name); };

await test("menus", async () => {
  const root = await get("root"); assert.match(root, /<total>6<\/total>/);
  for (const id of ["genres", "languages", "authors", "continue", "popular", "new", "genre:scifi", "genre:children", "lang:heb", "author:H. G. Wells", "author:Charlotte Brontë"]) await get(id);
  assert.match(await get("genres", 5, 3), /<index>5<\/index><count>3<\/count><total>23</);
  await soap("getMetadata", { id: "root", index: 0, count: 5 }, true, "ns1");
  const q = asked.map((u) => u.searchParams.get("q"));
  assert(q.includes('collection:librivoxaudio AND creator:("H. G. Wells" OR "H.G. Wells" OR "H G Wells")'), q.join("\n"));
});
await test("paging across archive pages", async () => {
  const t = await get("popular", 90, 20); assert.match(t, /<count>20</); assert.match(t, />Book 90</); assert.match(t, />Book 109</);
  assert.match(await get("popular", 240, 100), /<count>10<\/count><total>250</);
  assert.match(await get("popular", 900, 100), /<count>0</);
});
await test("book, narrator, quality and chapter order", async () => {
  const t = await get("book:blind_2103_librivox");
  assert.match(t, /<narrator>Guy Lederfein</); assert.doesNotMatch(t, /positionInformation|canResume/);
  assert(t.indexOf("Chapter 1") < t.indexOf("Chapter 2")); assert.match(t, /<duration>321</);
  assert.match(await soap("getMediaURI", { id: "ch:blind_2103_librivox/1" }), /download\/blind_2103_librivox\/blind_01_steinberg_128kb\.mp3</);
  assert.match(await get("popular", 0, 1), /<narrator>J\. S\. Kenney</);
  const old = await get("book:old_book"); assert.match(old, /<duration>3601<[\s\S]*<duration>1132</); assert.match(old, /Old &amp; Co/);
  assert.match(await soap("getMediaURI", { id: "ch:old_book/1" }), /o%202%20%C3%A9\.mp3/);
  for (const id of ["ch:old_book/1"]) await soap("getMediaMetadata", { id });
  for (const id of ["root", "genres", "genre:scifi", "lang:heb", "author:Homer", "book:old_book", "ch:old_book/2"]) await soap("getExtendedMetadata", { id });
});
await test("resume", async () => {
  const B = "blind_2103_librivox", pos = async () => (await get("book:" + B)).match(/<positionInformation>.*?<\/positionInformation>/)?.[0] ?? "";
  assert.equal((await played({ id: `ch:${B}/1`, type: "update", positionMillis: 100000 })).status, 200);
  assert.match(await pos(), /\/1<\/id><index>0<\/index><offsetMillis>95000</);
  assert.match(await get("continue"), /book:blind_2103_librivox/);
  await played({ id: `ch:${B}/1`, type: "final", positionMillis: 0 }); assert.match(await pos(), /95000/);
  await played({ id: `ch:${B}/1`, type: "final", positionMillis: 320500 }); assert.match(await pos(), /\/2<\/id><index>0<\/index><offsetMillis>0</);
  await played({ id: "queue-item-7", mediaUrl: `https://archive.org/download/${B}/blind_02_steinberg_128kb.mp3`, type: "update", positionMillis: 60000 }); assert.match(await pos(), /\/2<.*55000/);
  await soap("setPlayedSeconds", { id: `ch:${B}/2`, seconds: 9, offsetMillis: 90000 }); assert.match(await pos(), /85000/);
  await soap("reportPlaySeconds", { id: `ch:${B}/2`, seconds: 9, offsetMillis: 95000 }); assert.match(await pos(), /90000/);
  await played({ id: `ch:${B}/2`, type: "final", positionMillis: 445000 }); assert.equal(await pos(), "");
  assert.doesNotMatch(await get("continue"), /book:/);
  for (const bad of [{}, { id: 5, positionMillis: 1 }, { id: "ch:nope/1", positionMillis: 5000 }, { id: `ch:${B}/99`, positionMillis: 5000 }]) assert.equal((await played(bad)).status, 200);
  assert.equal((await call(`/${T}/v2.3/timePlayed`, { method: "POST", body: "nope" })).status, 400);
});
await test("search", async () => {
  await soap("search", { id: "search:books", term: "Alice's adventures", index: 0, count: 10 });
  assert.equal(asked.at(-1).searchParams.get("q"), "collection:librivoxaudio AND (title:(alice AND (adventures OR adventures*)))");
  const a = await soap("search", { id: "search:authors", term: "H.G. Wells", index: 0, count: 10 }); assert.match(a, /author:H\. G\. Wells/); assert.doesNotMatch(a, /Austen/);
  await soap("search", { id: "search:books", term: 'x") OR collection:(etree', index: 0, count: 10 }); assert.equal(asked.at(-1).searchParams.get("q"), "collection:librivoxaudio AND (title:(or AND collection AND (etree OR etree*)))"); // no escape from LibriVox
  assert.match(await soap("search", { id: "search:books", term: "!!", index: 0, count: 10 }), /<total>0</);
  await soap("search", { id: "search:books", term: "בחורף", index: 0, count: 10 });
});
await test("refusals and errors", async () => {
  for (const id of ["nope", "genre:x", "book:not_librivox", "book:missing", "book:../etc", "ch:old_book/99"]) await soap("getMetadata", { id, index: 0, count: 1 }, false);
  await soap("getAppLink", {}, false); await soap("getMediaURI", { id: "ch:not_librivox/1" }, false);
  assert.equal((await call("/wrongwrongwrong1", { method: "POST", body: "x" })).status, 404); assert.equal((await call("/")).status, 404);
  assert.equal((await call(`/${T}`, { method: "POST", body: "garbage" })).status, 500);
  down = true; await soap("getMetadata", { id: "genre:war", index: 0, count: 1 }, false); await get("book:old_book"); down = false;
  await soap("getLastUpdate");
});
await test("web pages", async () => {
  const t = await (await call(`/${T}`)).text(); assert.match(t, /250 books found/); assert.doesNotMatch(t, /✗/); assert.match(t, new RegExp(`${T}/v2\\.3`));
  assert.match(await (await call("/presentationmap.xml")).text(), /search:authors/);
  const bare = new Miniflare({ modules: true, script: fs.readFileSync("../worker.js", "utf8"), compatibilityDate: "2026-01-01" });
  assert.match(await (await bare.dispatchFetch(base + "/")).text(), /<code>[a-z2-9]{16}<\/code>/); await bare.dispose();
});
await mf.dispose(); console.log(n, "answers saved");
