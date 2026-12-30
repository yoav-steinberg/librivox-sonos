/**
 * LibriVox Books for Sonos: a personal Sonos content service (SMAPI 1.1).
 * Runs on Cloudflare Workers. The catalog and audio come from the Internet Archive,
 * which hosts every LibriVox recording.
 *
 * Needs two settings in Cloudflare:
 *   TOKEN  a secret text (letters and digits, about 16) that keeps strangers out
 *   DB     a D1 database binding, used to remember where you stopped
 *
 * Ids sent to Sonos
 *   root, continue, popular, new, genres, languages, authors   menus
 *   genre:<key>  lang:<code>  author:<name>                    lists of books
 *   book:<archive id>                                          an audiobook
 *   ch:<archive id>/<n>                                        chapter n, from 1
 */

const NAME = "LibriVox Books";
const NS = "http://www.sonos.com/Services/1.1";
const SOAP = "http://schemas.xmlsoap.org/soap/envelope/";
const ARCHIVE = "https://archive.org";
const REPORT_PATH = "v2.3";
const MAX_BODY = 64 * 1024;
const LIST_TTL = 60 * 60 * 1000; // search results, in memory
const BOOK_TTL = 30 * 24 * 60 * 60 * 1000; // chapter lists, in the database
const REWIND_MS = 5000; // step back a little when resuming
const END_MS = 8000; // this close to the end counts as finished

// ------------------------------------------------------------------ menus

const ROOT = [
  ["continue", "Continue Listening", "Pick up where you stopped"],
  ["popular", "Popular", "The most downloaded LibriVox books"],
  ["new", "New Releases", "Recently added recordings"],
  ["genres", "Genres", "Mystery, science fiction, history and more"],
  ["authors", "Authors", "Classic authors, A to Z"],
  ["languages", "Languages", "Books in English, Hebrew, French and more"],
];

const GENRES = [
  ["adventure", "Adventure", ["adventure"]],
  ["biography", "Biography & Memoir", ["biography", "autobiography", "memoir", "memoirs"]],
  ["children", "Children's Books", ["children", "children's literature", "juvenile"]],
  ["drama", "Drama", ["drama", "play", "plays"]],
  ["essays", "Essays", ["essays", "essay"]],
  ["fairytales", "Fairy Tales & Folklore", ["fairy tales", "folklore", "fables", "folk tales"]],
  ["fantasy", "Fantasy", ["fantasy"]],
  ["history", "History", ["history"]],
  ["horror", "Horror & Ghost Stories", ["horror", "ghost", "ghosts", "ghost stories", "gothic"]],
  ["humor", "Humor", ["humor", "humour", "comedy", "satire"]],
  ["mystery", "Mystery & Detective", ["mystery", "detective", "crime"]],
  ["mythology", "Mythology", ["mythology", "myths", "legends"]],
  ["nature", "Nature", ["nature", "animals", "natural history"]],
  ["philosophy", "Philosophy", ["philosophy"]],
  ["poetry", "Poetry", ["poetry", "poems"]],
  ["religion", "Religion", ["religion", "bible", "theology"]],
  ["romance", "Romance", ["romance", "love"]],
  ["science", "Science", ["science", "physics", "astronomy", "biology"]],
  ["scifi", "Science Fiction", ["science fiction", "sci-fi"]],
  ["short", "Short Stories", ["short stories", "short story"]],
  ["travel", "Travel", ["travel", "exploration"]],
  ["war", "War", ["war", "military"]],
  ["western", "Westerns", ["western", "westerns"]],
];

const LANGUAGES = [
  ["eng", "English", "English"], ["heb", "Hebrew", "עברית (Hebrew)"],
  ["ara", "Arabic", "العربية (Arabic)"], ["zho", "Chinese", "中文 (Chinese)", "chi"],
  ["nld", "Dutch", "Nederlands (Dutch)", "dut"], ["fra", "French", "Français (French)", "fre"],
  ["deu", "German", "Deutsch (German)", "ger"], ["ell", "Greek", "Ελληνικά (Greek)", "gre"],
  ["ita", "Italian", "Italiano (Italian)"], ["jpn", "Japanese", "日本語 (Japanese)"],
  ["lat", "Latin", "Latina (Latin)"], ["pol", "Polish", "Polski (Polish)"],
  ["por", "Portuguese", "Português (Portuguese)"], ["rus", "Russian", "Русский (Russian)"],
  ["spa", "Spanish", "Español (Spanish)"], ["yid", "Yiddish", "ייִדיש (Yiddish)"],
];

const AUTHORS = [
  "Aesop", "Louisa May Alcott", "Hans Christian Andersen", "Jane Austen", "L. Frank Baum",
  "Charlotte Brontë", "Emily Brontë", "Edgar Rice Burroughs", "Lewis Carroll", "Anton Chekhov",
  "G. K. Chesterton", "Agatha Christie", "Wilkie Collins", "Joseph Conrad", "Charles Dickens",
  "Fyodor Dostoyevsky", "Arthur Conan Doyle", "Alexandre Dumas", "George Eliot",
  "F. Scott Fitzgerald", "Kenneth Grahame", "Thomas Hardy", "Nathaniel Hawthorne", "Homer",
  "Victor Hugo", "Henry James", "Jerome K. Jerome", "James Joyce", "Franz Kafka",
  "Rudyard Kipling", "Jack London", "H. P. Lovecraft", "Herman Melville", "L. M. Montgomery",
  "E. Nesbit", "Plato", "Edgar Allan Poe", "Beatrix Potter", "William Shakespeare",
  "Mary Shelley", "Robert Louis Stevenson", "Bram Stoker", "Jonathan Swift", "Leo Tolstoy",
  "Mark Twain", "Jules Verne", "H. G. Wells", "Edith Wharton", "Oscar Wilde", "P. G. Wodehouse",
  "Virginia Woolf",
];

// ------------------------------------------------------------------ helpers

class Fault extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const notFound = (id) => new Fault("Client.ItemNotFound", `Unknown id ${id}`);

const esc = (v) =>
  String(v)
    // characters that XML 1.0 forbids, even escaped
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const unesc = (s) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(#x[\da-f]+|#\d+|\w+);/gi, (all, cdata, ent) => {
    if (cdata !== undefined) return cdata;
    if (ent[0] === "#") {
      const n = /^#x/i.test(ent) ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[ent] ?? all;
  });

/** An XML element, or nothing when the value is empty. */
const el = (name, value) =>
  value === undefined || value === null || value === "" ? "" : `<${name}>${esc(value)}</${name}>`;

/** Text of a child element of a (small, flat) SOAP request. */
function child(xml, name) {
  const m = new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>`).exec(xml);
  return m ? unesc(m[1]).trim() : "";
}

const first = (v) => (Array.isArray(v) ? v[0] : v) ?? "";
const joined = (v) => (Array.isArray(v) ? v.join(", ") : String(v ?? ""));
const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

const plain = (htmlText) =>
  unesc(joined(htmlText).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ")).replace(/\s+/g, " ").trim();

/** "18:52", "1:02:03" or "1133.07" to whole seconds. */
function seconds(v) {
  if (!v) return 0;
  const total = String(v).split(":").reduce((sum, part) => sum * 60 + (parseFloat(part) || 0), 0);
  return Math.round(total);
}

const authorOf = (creator) => clip(joined(creator).replace(/\s*;\s*/g, ", "), 120) || "Unknown author";

function narratorOf(description) {
  const m = /\bread\s+(?:in\s+[\p{L} ]{2,30}\s+)?by\s+(.{2,80}?)(?:\.(?=\s|$)(?<!\b\p{Lu}\.)|\s[-–(]|\s+Summary\b|$)/iu.exec(description);
  return m ? m[1].trim() : "";
}

const artOf = (id) => `${ARCHIVE}/services/img/${encodeURIComponent(id)}`;
const validBookId = (id) => /^[\w.-]{1,120}$/.test(id);

// ------------------------------------------------------------------ Internet Archive

const memory = new Map();

async function archiveJson(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": "librivox-sonos/1.0 (personal use)", Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) return await res.json();
  } catch (err) {
    console.log("archive.org request failed", String(err));
    throw new Fault("Server.ServiceUnavailable", "The Internet Archive is not answering right now");
  }
  console.log("archive.org status", res.status, url);
  throw new Fault("Server.ServiceUnavailable", "The Internet Archive is not answering right now");
}

const quoted = (s) => `"${s.replace(/["\\]/g, " ").trim()}"`;

/** One Archive page of books. Archive pages are numbered from 1. */
async function searchPage(filter, sort, rows, page) {
  const params = new URLSearchParams({
    q: `collection:librivoxaudio${filter ? ` AND ${filter}` : ""}`,
    fl: "identifier,title,creator,description,runtime",
    sort, rows: String(rows), page: String(page), output: "json",
  });
  const url = `${ARCHIVE}/advancedsearch.php?${params}`;
  const hit = memory.get(url);
  if (hit && Date.now() - hit.at < LIST_TTL) return hit.value;

  const data = await archiveJson(url);
  if (!data.response) throw new Fault("Server.ServiceUnavailable", "Unexpected answer from the Internet Archive");
  const value = {
    total: data.response.numFound || 0,
    books: (data.response.docs || []).map((d) => {
      const about = plain(d.description);
      return {
        id: d.identifier, title: plain(first(d.title)) || d.identifier, author: authorOf(d.creator),
        narrator: narratorOf(about), about: clip(about, 400),
      };
    }),
  };
  if (memory.size > 200) memory.clear();
  memory.set(url, { at: Date.now(), value });
  return value;
}

/** Any index/count window, built from fixed-size Archive pages. */
async function searchBooks(filter, sort, index, count) {
  const SIZE = 100;
  const from = Math.floor(index / SIZE);
  const to = Math.floor((index + Math.max(count, 1) - 1) / SIZE);
  const books = [];
  let total = 0;
  for (let p = from; p <= to; p++) {
    const page = await searchPage(filter, sort, SIZE, p + 1);
    total = page.total;
    books.push(...page.books);
    if ((p + 1) * SIZE >= total) break;
  }
  const start = index - from * SIZE;
  return { total, books: books.slice(start, start + count) };
}

/** An author's name, allowing for "H. G. Wells", "H.G. Wells" and "H G Wells". */
function authorFilter(name) {
  const forms = new Set([name, name.replace(/\.\s+(?=\p{Lu}\.)/gu, "."), name.replace(/\./g, " ").replace(/\s+/g, " ")]);
  return `creator:(${[...forms].map(quoted).join(" OR ")})`;
}

const WORDS = /[\p{L}\p{N}\p{M}]+/gu;

/** Every word must match, in the title or in the author. */
function wordsFilter(term, fields) {
  // Lower case also stops AND, OR and NOT from acting as search operators.
  let words = (term.replace(/['’]s\b/gi, "").match(WORDS) || []).slice(0, 8).map((w) => w.toLowerCase());
  // Initials are spelled too many ways ("H.G.", "H. G.") to be worth matching.
  if (words.some((w) => w.length > 1)) words = words.filter((w) => w.length > 1);
  if (!words.length) return "";
  // The last word may be half typed.
  const last = words.at(-1);
  if (last.length > 2) words[words.length - 1] = `(${last} OR ${last}*)`;
  return `(${fields.map((f) => `${f}:(${words.join(" AND ")})`).join(" OR ")})`;
}

const naturalOrder = new Intl.Collator("en", { numeric: true }).compare;

/** Picks one MP3 per chapter from an item's file list, in reading order. */
function chaptersFrom(files) {
  const quality = (f) =>
    ({ "128Kbps MP3": 4, "VBR MP3": 3, MP3: 2, "64Kbps MP3": 1 })[f.format] ?? 0;
  const chapters = new Map();
  for (const f of files || []) {
    if (!/\.mp3$/i.test(f.name || "")) continue;
    const stem = f.name.replace(/\.mp3$/i, "").replace(/_(?:64|128)kb$|_vbr$/i, "");
    const c = chapters.get(stem) || { stem, best: null, title: "", track: 0, secs: 0 };
    if (!c.best || quality(f) > quality(c.best)) c.best = f;
    c.title ||= plain(first(f.title));
    c.track ||= parseInt(first(f.track), 10) || 0;
    c.secs ||= seconds(first(f.length));
    chapters.set(stem, c);
  }
  const list = [...chapters.values()];
  // Track numbers are only trustworthy when every chapter has its own.
  const tracks = new Set(list.map((c) => c.track));
  const byTrack = tracks.size === list.length && !tracks.has(0);
  list.sort((a, b) => (byTrack ? a.track - b.track : naturalOrder(a.stem, b.stem)));
  return list.map((c, i) => ({ file: c.best.name, title: c.title || `Chapter ${i + 1}`, secs: c.secs }));
}

async function loadBook(env, id) {
  if (!validBookId(id)) throw notFound(id);
  const row = await env.DB.prepare("SELECT data, at FROM books WHERE id = ?").bind(id).first();
  if (row && Date.now() - row.at < BOOK_TTL) return JSON.parse(row.data);

  let data;
  try {
    data = await archiveJson(`${ARCHIVE}/metadata/${encodeURIComponent(id)}`);
  } catch (err) {
    if (row) return JSON.parse(row.data); // an old copy beats an error
    throw err;
  }
  const meta = data.metadata;
  const chapters = chaptersFrom(data.files);
  // Only LibriVox: this service must not become a proxy for the whole Archive.
  if (!meta || ![].concat(meta.collection || []).includes("librivoxaudio") || !chapters.length) throw notFound(id);
  const about = plain(meta.description);
  const book = {
    id, title: plain(first(meta.title)) || id, author: authorOf(meta.creator),
    narrator: narratorOf(about), about: clip(about, 400), chapters,
  };
  await env.DB.prepare("INSERT OR REPLACE INTO books (id, data, at) VALUES (?, ?, ?)")
    .bind(id, JSON.stringify(book), Date.now()).run();
  return book;
}

// ------------------------------------------------------------------ saved positions

let tablesReady = false;

async function prepareTables(env) {
  if (tablesReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)"),
    env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS positions (id TEXT PRIMARY KEY, chapter INTEGER NOT NULL, " +
      "ms INTEGER NOT NULL, done INTEGER NOT NULL, at INTEGER NOT NULL)"),
  ]);
  tablesReady = true;
}

async function savePosition(env, bookId, chapter, ms) {
  const book = await loadBook(env, bookId);
  const current = book.chapters[chapter - 1];
  if (!current || !Number.isFinite(ms) || ms < 0) return;
  let done = 0;
  if (current.secs && ms >= current.secs * 1000 - END_MS) {
    // Finished this chapter: the next one starts from its beginning.
    if (chapter < book.chapters.length) chapter += 1;
    else done = 1;
    ms = 0;
  }
  await env.DB.prepare("INSERT OR REPLACE INTO positions (id, chapter, ms, done, at) VALUES (?, ?, ?, ?, ?)")
    .bind(bookId, chapter, Math.round(ms), done, Date.now()).run();
}

async function resumePoint(env, book) {
  const p = await env.DB.prepare("SELECT chapter, ms, done FROM positions WHERE id = ?").bind(book.id).first();
  if (!p || p.done || p.chapter > book.chapters.length) return null;
  const ms = Math.max(0, p.ms - REWIND_MS);
  return p.chapter === 1 && ms === 0 ? null : { chapter: p.chapter, ms };
}

/** Which chapter a report is about: by our own id, or else by the audio file's address. */
async function chapterFromReport(env, item) {
  for (const raw of [item.id, item.objectId, item.mediaUrl]) {
    if (typeof raw !== "string") continue;
    let text = raw;
    try { text = decodeURIComponent(raw); } catch { /* not encoded */ }
    let m = /ch:([\w.-]+)\/(\d+)/.exec(text);
    if (m) return { bookId: m[1], chapter: Number(m[2]) };
    m = /archive\.org\/(?:download|.*?items)\/([\w.-]+)\/([^?#]+)/.exec(text);
    if (m && validBookId(m[1])) {
      const book = await loadBook(env, m[1]);
      const i = book.chapters.findIndex((c) => c.file === m[2]);
      if (i >= 0) return { bookId: m[1], chapter: i + 1 };
    }
  }
  return null;
}

async function timePlayed(request, env) {
  let body;
  try { body = JSON.parse(await readBody(request)); } catch { return new Response("Bad JSON", { status: 400 }); }
  for (const item of Array.isArray(body?.items) ? body.items.slice(0, 50) : []) {
    const ms = Number(item?.positionMillis);
    if (!item || !Number.isFinite(ms)) continue;
    // A closing report at 0 means "skipped away", not "go back to the start".
    if (item.type === "final" && ms === 0) continue;
    try {
      const where = await chapterFromReport(env, item);
      if (where) await savePosition(env, where.bookId, where.chapter, ms);
      else console.log("report for an unknown item", JSON.stringify(item).slice(0, 500));
    } catch (err) {
      console.log("could not save position", String(err));
    }
  }
  return Response.json({});
}

// ------------------------------------------------------------------ Sonos objects
// Element order matters: it follows the sequences in the official Sonos WSDL.

const menu = (id, title, summary) =>
  `<mediaCollection>${el("id", id)}<itemType>container</itemType>${el("title", title)}${el("summary", summary)}` +
  "<canPlay>false</canPlay><canEnumerate>true</canEnumerate><canAddToFavorites>false</canAddToFavorites></mediaCollection>";

const audiobook = (b) =>
  `<mediaCollection>${el("id", `book:${b.id}`)}<itemType>audiobook</itemType>${el("title", b.title)}` +
  `${el("summary", b.about)}${el("author", b.author)}${el("narrator", b.narrator)}` +
  "<canPlay>true</canPlay><canEnumerate>true</canEnumerate><canAddToFavorites>true</canAddToFavorites>" +
  `<canSkip>true</canSkip>${el("albumArtURI", artOf(b.id))}<canResume>true</canResume></mediaCollection>`;

// Sonos: canResume belongs on the audiobook and must not be set on its chapters.
const chapterBody = (b, n) => {
  const c = b.chapters[n - 1];
  return `${el("id", `ch:${b.id}/${n}`)}<itemType>track</itemType>${el("title", c.title)}<mimeType>audio/mpeg</mimeType>` +
    `<trackMetadata>${el("author", b.author)}${el("narrator", b.narrator)}${el("bookId", `book:${b.id}`)}` +
    `${el("book", b.title)}${el("duration", c.secs || "")}${el("albumArtURI", artOf(b.id))}${el("trackNumber", n)}` +
    "<canPlay>true</canPlay><canSkip>true</canSkip><canAddToFavorites>false</canAddToFavorites>" +
    "<canSeek>true</canSeek></trackMetadata>";
};

const position = (b, p) =>
  p ? `<positionInformation>${el("id", `ch:${b.id}/${p.chapter}`)}<index>0</index>` +
      `<offsetMillis>${p.ms}</offsetMillis></positionInformation>` : "";

const list = (op, index, total, items, before = "") =>
  `<${op}Result><index>${index}</index><count>${items.length}</count><total>${total}</total>` +
  `${before}${items.join("")}</${op}Result>`;

const split = (id) => {
  const i = id.indexOf(":");
  return i < 0 ? [id, ""] : [id.slice(0, i), id.slice(i + 1)];
};

async function chapterOf(env, id) {
  const m = /^ch:([\w.-]+)\/(\d+)$/.exec(id);
  if (!m) throw notFound(id);
  const book = await loadBook(env, m[1]);
  const n = Number(m[2]);
  if (!book.chapters[n - 1]) throw notFound(id);
  return { book, n };
}

/** The Archive query behind a browsable list of books, or null. */
function bookList(id) {
  const [kind, ref] = split(id);
  if (id === "popular") return ["", "downloads desc"];
  if (id === "new") return ["", "publicdate desc"];
  if (kind === "genre") {
    const g = GENRES.find((x) => x[0] === ref);
    return g && [`subject:(${g[2].map(quoted).join(" OR ")})`, "downloads desc"];
  }
  if (kind === "lang") {
    const l = LANGUAGES.find((x) => x[0] === ref);
    return l && [`language:(${[l[0], l[1], ...l.slice(3)].map(quoted).join(" OR ")})`, "downloads desc"];
  }
  if (kind === "author" && ref) return [authorFilter(ref), "downloads desc"];
  return null;
}

async function browse(env, id, index, count) {
  const op = "getMetadata";
  const window = (all) => list(op, index, all.length, all.slice(index, index + count));

  if (id === "root") return window(ROOT.map((r) => menu(...r)));
  if (id === "genres") return window(GENRES.map((g) => menu(`genre:${g[0]}`, g[1])));
  if (id === "languages") return window(LANGUAGES.map((l) => menu(`lang:${l[0]}`, l[2])));
  if (id === "authors") return window(AUTHORS.map((a) => menu(`author:${a}`, a)));
  if (id === "continue") {
    const { results } = await env.DB.prepare(
      "SELECT b.data FROM positions p JOIN books b ON b.id = p.id WHERE p.done = 0 ORDER BY p.at DESC LIMIT 50").all();
    return window(results.map((r) => audiobook(JSON.parse(r.data))));
  }
  if (id.startsWith("book:")) {
    const book = await loadBook(env, id.slice(5));
    const all = book.chapters.map((_, i) => `<mediaMetadata>${chapterBody(book, i + 1)}</mediaMetadata>`);
    return list(op, index, all.length, all.slice(index, index + count), position(book, await resumePoint(env, book)));
  }
  const query = bookList(id);
  if (!query) throw notFound(id);
  const { total, books } = await searchBooks(query[0], query[1], index, count);
  return list(op, index, total, books.map(audiobook));
}

async function search(category, term, index, count) {
  const kind = category.replace(/^search:/, "");
  const fields = { books: ["title"], authors: ["creator"] }[kind] || ["title", "creator"];
  const filter = wordsFilter(term, fields);
  if (!filter) return list("search", index, 0, []);
  if (kind !== "authors") {
    const { total, books } = await searchBooks(filter, "downloads desc", index, count);
    return list("search", index, total, books.map(audiobook));
  }
  // Authors: the distinct names among the matching books.
  const { books } = await searchPage(filter, "downloads desc", 100, 1);
  const wanted = term.toLowerCase().match(WORDS).filter((w) => w.length > 1);
  const names = [...new Set(books.flatMap((b) => b.author.split(", ")))]
    .filter((n) => wanted.every((w) => n.toLowerCase().includes(w)));
  return list("search", index, names.length, names.slice(index, index + count).map((n) => menu(`author:${n}`, n)));
}

async function extended(env, id) {
  if (id.startsWith("ch:")) {
    const { book, n } = await chapterOf(env, id);
    return `<mediaMetadata>${chapterBody(book, n)}</mediaMetadata>`;
  }
  if (id.startsWith("book:")) return audiobook(await loadBook(env, id.slice(5)));
  if (id === "root") return menu("root", NAME);
  const [kind, ref] = split(id);
  const known = ROOT.find((r) => r[0] === id) ||
    (kind === "genre" && GENRES.filter((g) => g[0] === ref).map((g) => [id, g[1]])[0]) ||
    (kind === "lang" && LANGUAGES.filter((l) => l[0] === ref).map((l) => [id, l[2]])[0]) ||
    (kind === "author" && ref && [id, ref]);
  if (!known) throw notFound(id);
  return menu(...known);
}

// ------------------------------------------------------------------ SOAP

const envelope = (body, status = 200) =>
  new Response(`<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="${SOAP}"><s:Body>${body}</s:Body></s:Envelope>`,
    { status, headers: { "Content-Type": "text/xml; charset=utf-8" } });

const fault = (code, message) =>
  envelope(`<s:Fault><faultcode>s:${esc(code)}</faultcode><faultstring>${esc(message)}</faultstring></s:Fault>`, 500);

async function readBody(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) throw new Fault("Client.InvalidRequest", "Request too large");
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Fault("Client.InvalidRequest", "Request too large");
  return text;
}

async function answer(env, op, xml) {
  const id = child(xml, "id");
  const number = (name, fallback) => {
    const n = parseInt(child(xml, name), 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const index = number("index", 0);
  const count = Math.min(number("count", 100), 200);

  switch (op) {
    case "getMetadata": return browse(env, id || "root", index, count);
    case "search": return search(id, child(xml, "term"), index, count);
    case "getMediaMetadata": {
      const { book, n } = await chapterOf(env, id);
      return `<getMediaMetadataResult>${chapterBody(book, n)}</getMediaMetadataResult>`;
    }
    case "getExtendedMetadata": return `<getExtendedMetadataResult>${await extended(env, id)}</getExtendedMetadataResult>`;
    case "getMediaURI": {
      const { book, n } = await chapterOf(env, id);
      const file = book.chapters[n - 1].file.split("/").map(encodeURIComponent).join("/");
      return el("getMediaURIResult", `${ARCHIVE}/download/${encodeURIComponent(book.id)}/${file}`);
    }
    case "getLastUpdate": {
      // A new value tells Sonos to reload lists, so "Continue Listening" stays fresh.
      const last = await env.DB.prepare("SELECT MAX(at) AS at FROM positions").first();
      const day = Math.floor(Date.now() / 86400000);
      return `<getLastUpdateResult><catalog>${day}-${last?.at || 0}</catalog><favorites>0</favorites></getLastUpdateResult>`;
    }
    // Older way of reporting progress; harmless if Sonos never uses it.
    case "setPlayedSeconds":
    case "reportPlaySeconds": {
      const m = /^ch:([\w.-]+)\/(\d+)$/.exec(id);
      const ms = number("offsetMillis", 0);
      if (m && ms > 0) await savePosition(env, m[1], Number(m[2]), ms);
      return op === "reportPlaySeconds" ? "<reportPlaySecondsResult><interval>60</interval></reportPlaySecondsResult>" : "";
    }
    default: throw new Fault("Client.UnsupportedOperation", `${op} is not supported`);
  }
}

async function soap(request, env) {
  try {
    const xml = await readBody(request);
    // The first element inside <Body> names the operation.
    const m = /<(?:[\w.-]+:)?Body(?:\s[^>]*)?>\s*<(?:[\w.-]+:)?([A-Za-z]+)([\s\S]*)$/.exec(xml);
    if (!m) return fault("Client.InvalidRequest", "Not a SOAP request");
    const inner = await answer(env, m[1], m[2]);
    return envelope(`<${m[1]}Response xmlns="${NS}">${inner}</${m[1]}Response>`);
  } catch (err) {
    if (err instanceof Fault) return fault(err.code, err.message);
    console.log("unexpected error", err?.stack || String(err));
    return fault("Server.ServiceUnknownError", "Something went wrong");
  }
}

// ------------------------------------------------------------------ web pages and routes

const PRESENTATION_MAP = `<?xml version="1.0" encoding="utf-8"?>
<Presentation>
  <PresentationMap type="Search">
    <Match>
      <SearchCategories>
        <Category id="audiobooks" mappedId="search:books"/>
        <Category id="authors" mappedId="search:authors"/>
      </SearchCategories>
    </Match>
  </PresentationMap>
</Presentation>
`;

const page = (title, body, status = 200) =>
  new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>body{font:1.05rem/1.55 system-ui,sans-serif;max-width:42rem;margin:3rem auto;padding:0 1.2rem;color:#1d2a35;background:#fbfaf7}
code{display:block;background:#eceae3;padding:.6rem .8rem;border-radius:.4rem;overflow-wrap:anywhere;margin:.3rem 0 1.1rem}
.ok{color:#17663a}.bad{color:#a32020}</style><h1>${esc(title)}</h1>${body}</html>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" } });

const goodToken = (t) => /^[A-Za-z0-9_-]{12,40}$/.test(t || "");

function setupPage() {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const suggestion = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => alphabet[b % 32]).join("");
  return page("Almost there", `<p>The code is running. In Cloudflare, open this Worker's <b>Settings</b> and add a
secret named <b>TOKEN</b>. You can use this value, made just for you:</p><code>${suggestion}</code>
<p>Then open this address with <b>/</b> and that value added at the end.</p>`);
}

async function statusPage(env, origin, token) {
  const checks = [];
  const check = async (label, work) => {
    try { checks.push(`<li class="ok">✓ ${label}: ${esc(await work())}</li>`); }
    catch (err) { checks.push(`<li class="bad">✗ ${label}: ${esc(err.message || err)}</li>`); }
  };
  await check("Saved positions", async () => {
    if (!env.DB) throw new Error("add a D1 database binding named DB in this Worker's settings");
    await prepareTables(env);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM positions").first();
    return `database works, ${n.n} book(s) remembered`;
  });
  await check("LibriVox catalog", async () => `${(await searchPage("", "downloads desc", 100, 1)).total} books found`);
  const endpoint = `${origin}/${token}`;
  await check("Address length", async () => {
    if (endpoint.length > 72) throw new Error(`${endpoint.length} characters, but Sonos allows 72. Use a shorter TOKEN or Worker name`);
    return `${endpoint.length} of 72 characters`;
  });
  return page(NAME, `<ul>${checks.join("")}</ul><h2>Copy these into the Sonos developer portal</h2>
SMAPI endpoint<code>${esc(endpoint)}</code>Reporting endpoint<code>${esc(`${endpoint}/${REPORT_PATH}`)}</code>
Presentation map<code>${esc(`${origin}/presentationmap.xml`)}</code>
<p>Keep the first two private: anyone who has them can use your service.</p>`);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    const reading = request.method === "GET" || request.method === "HEAD";

    if (path === "/presentationmap.xml" && reading) {
      return new Response(PRESENTATION_MAP, { headers: { "Content-Type": "text/xml; charset=utf-8" } });
    }
    const token = (env.TOKEN || "").trim();
    if (!goodToken(token)) {
      if (token) return page("Please change TOKEN", "<p>TOKEN must be 12 to 40 letters and digits.</p>", 500);
      return path === "" && reading ? setupPage() : new Response("Not found", { status: 404 });
    }
    const [, given, ...rest] = path.split("/");
    if (given !== token) return new Response("Not found", { status: 404 });
    if (reading && !rest.length) return statusPage(env, url.origin, token);
    if (request.method !== "POST") return new Response("Not found", { status: 404 });
    if (!env.DB) return fault("Server.ServiceUnavailable", "The DB binding is missing");
    try {
      await prepareTables(env);
    } catch (err) {
      console.log("database error", String(err));
      return fault("Server.ServiceUnavailable", "The database is not answering");
    }
    if (!rest.length) return soap(request, env);
    if (rest.at(-1) === "timePlayed") return timePlayed(request, env);
    return new Response("Not found", { status: 404 });
  },
};
