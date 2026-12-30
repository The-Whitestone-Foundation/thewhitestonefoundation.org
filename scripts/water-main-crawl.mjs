// Collects every post and page from the Whitestone family of sites into src/_data/watermain.json,
// which feeds /feed/water-main.xml and the social queue. Node standard library plus `pdftotext`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const DATA_FILE = new URL("../src/_data/watermain.json", import.meta.url);
const AGENT = "Mozilla/5.0 (compatible; WaterMain/1.0; +https://thewhitestonefoundation.org)";
const MIN_WORDS = 200;
const RECHECK_DAYS = 30;
// Folder of sites built from GitHub (see water-main-build.sh); hosts without one are read live.
const BUILDS = process.env.WATER_MAIN_BUILDS;
// JCRT's PDFs are also kept in a public repository with the same paths.
const PDF_MIRRORS = { "files.jcrt.org": "https://raw.githubusercontent.com/The-Whitestone-Foundation/jcrt-files/main" };

// `articles` are path patterns for posts; `pages` are the standalone pages to include.
// About, mission, author, bio, team and table-of-contents pages are deliberately left out.
const SITES = [
	{
		host: "thewhitestonefoundation.org",
		sources: ["/sitemap.xml", "/feed/feed.xml"],
		articles: [/^\/(?!(team|authors|categories|tags|feed|publications|metadata)\/)[^/]+\/[^/]+\/$/],
		pages: ["/ai/", "/symposia/"],
	},
	{
		host: "thenewpolis.com",
		sources: ["/sitemap.xml", "/feed/feed.xml"],
		articles: [/^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/$/],
		pages: ["/conferences/decoloniality/", "/conferences/environmental/", "/style-sheet/"],
	},
	{
		host: "journal.thenewpolis.com",
		sources: ["/sitemap.xml", "/feed/feed.xml"],
		articles: [/^\/archives\/[^/]+\/(?!([a-z]+-)?bios\/)[^/]+\/$/],
		pages: ["/submissions/"],
	},
	{
		host: "jcrt.org",
		sources: ["/sitemap.xml"],
		articles: [
			/^\/archives\/(?!keywords\/)[^/]+\/(?!([a-z]+-)?bios\/|index\d*\/|abstracts\/)[^/]+\/$/,
			/^\/religioustheory\/(posts|live)\/(?!\d+\/$)[^/]+\/$/,
			/^\/blog\/(?!\d+\/$)[^/]+\/$/,
		],
		pages: ["/archiving/", "/copyright/", "/ethics/", "/open-access/", "/peer-review/", "/submissions/", "/support/"],
	},
	{
		host: "esthesis.org",
		sources: ["/sitemap.xml"],
		// Posts sit at the root, beside a handful of index pages.
		articles: [/^\/(?!(about|archive|categories|contact|contributors|search|submissions|tags)\/$)[^/]+\/$/],
		pages: ["/about/", "/submissions/"],
	},
	// Substack feeds only carry the latest posts, so the sitemap is read as well.
	{ host: "explore.wildglobalization.com", sources: ["/feed", "/sitemap.xml"], articles: [/^\/p\/(?!about(-|$))[^/]+$/], pages: [], slow: true },
	{ host: "www.thegloboscope.com", sources: ["/feed", "/sitemap.xml"], articles: [/^\/p\/(?!about(-|$))[^/]+$/], pages: [], slow: true },
];

const ENTITIES = {
	amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘",
	rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…",
};

function decode(value) {
	return String(value).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, name) => {
		if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? match;
		const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
		return code <= 0x10ffff ? String.fromCodePoint(code) : match;
	});
}

const clean = (value) => decode(value ?? "").replace(/\s+/g, " ").trim();
const countWords = (text) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

// Which layer refused: the headers and the start of the page identify Cloudflare, Netlify or a Worker.
async function blockDetails(response) {
	const headers = ["server", "cf-mitigated", "cf-ray", "x-block-reason", "x-nf-request-id"]
		.filter((name) => response.headers.has(name))
		.map((name) => `${name}=${response.headers.get(name)}`);
	const text = (await response.text().catch(() => ""))
		.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 160);
	return ` [${headers.join(" ")}] ${text}`;
}

// The file standing in for a URL when that host was built locally, otherwise null.
function builtFile(url, builds = BUILDS) {
	const { host, pathname } = new URL(url);
	if (!builds || !fs.existsSync(path.join(builds, host))) return null;
	const root = path.resolve(builds, host);
	const file = path.join(root, decodeURIComponent(pathname), pathname.endsWith("/") ? "index.html" : "");
	if (!file.startsWith(root + path.sep)) throw new Error(`${url} points outside the built site`);
	return file;
}

async function get(url) {
	const file = builtFile(url);
	if (file) {
		const type = file.endsWith(".html") ? "text/html" : "application/octet-stream";
		return new Response(fs.readFileSync(file), { headers: { "content-type": type } });
	}
	for (let attempt = 0; ; attempt += 1) {
		let wait = 2000 * 2 ** attempt;
		try {
			const response = await fetch(url, { headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(60_000) });
			if (response.ok) return response;
			if (response.status === 429) wait = Math.min(Number(response.headers.get("retry-after")) || 30, 120) * 1000;
			const why = response.status === 403 ? await blockDetails(response) : "";
			throw Object.assign(new Error(`${url} returned ${response.status}${why}`), { status: response.status });
		} catch (error) {
			if (attempt >= (error.status === 429 ? 4 : 2) || (error.status && error.status < 500 && error.status !== 429)) throw error;
			await sleep(wait);
		}
	}
}

// URLs listed by a sitemap, sitemap index, RSS feed or Atom feed.
function links(xml) {
	const unwrap = (value) => clean(value.replace(/<!\[CDATA\[|\]\]>/g, ""));
	if (/<(urlset|sitemapindex)\b/.test(xml)) {
		return [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)].map((m) => unwrap(m[1]));
	}
	if (/<rss\b/.test(xml)) {
		return [...xml.matchAll(/<item\b[\s\S]*?<\/item>/g)].map((m) => unwrap(m[0].match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? ""));
	}
	if (/<feed\b/.test(xml)) {
		return [...xml.matchAll(/<entry\b[\s\S]*?<\/entry>/g)].map((m) => clean(m[0].match(/<link\b[^>]*href="([^"]+)"/)?.[1]));
	}
	throw new Error("not a sitemap or feed");
}

async function readSource(url, depth = 0) {
	const xml = await (await get(url)).text();
	const found = links(xml);
	if (!/<sitemapindex\b/.test(xml) || depth > 2) return found;
	const nested = [];
	// Other hosts in an index (the files CDN) hold no pages and may refuse the crawler.
	for (const child of found.filter((child) => new URL(child).host === new URL(url).host)) {
		nested.push(...(await readSource(child, depth + 1)));
	}
	return nested;
}

function wanted(site, url) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol !== "https:" || parsed.host !== site.host || parsed.search || parsed.hash) return false;
	return site.pages.includes(parsed.pathname) || site.articles.some((pattern) => pattern.test(parsed.pathname));
}

function metaTags(html) {
	const found = new Map();
	for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
		const name = tag.match(/\s(?:name|property)\s*=\s*(["'])(.*?)\1/i)?.[2]?.toLowerCase();
		const content = tag.match(/\scontent\s*=\s*(["'])([\s\S]*?)\1/i)?.[2];
		if (name && content) found.set(name, [...(found.get(name) ?? []), clean(content)]);
	}
	return found;
}

function jsonLd(html) {
	const nodes = [];
	const walk = (value) => {
		if (Array.isArray(value)) value.forEach(walk);
		else if (value && typeof value === "object") {
			nodes.push(value);
			Object.values(value).forEach(walk);
		}
	};
	for (const [, body] of html.matchAll(/<script\b[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
		try {
			walk(JSON.parse(body));
		} catch {
			// Malformed structured data is ignored; the meta tags still apply.
		}
	}
	return nodes;
}

function bodyText(html) {
	const region = ["article", "main", "body"]
		.map((tag) => html.match(new RegExp(`<${tag}\\b[\\s\\S]*</${tag}>`, "i"))?.[0])
		.find(Boolean) ?? html;
	return clean(region.replace(/<(script|style|nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "));
}

function parsePage(html) {
	const meta = metaTags(html);
	const nodes = jsonLd(html);
	const first = (...names) => names.map((name) => meta.get(name)?.[0]).find(Boolean);
	const ld = (key) => nodes.map((node) => node[key]).filter((value) => value !== undefined);

	const title = clean(
		// "title" before og:title: Esthesis sets og:title to the site name.
		first("citation_title", "title", "og:title") ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1],
	);
	const rawDate = String(first("citation_publication_date", "article:published_time", "dc:date") ?? ld("datePublished")[0] ?? "");
	const date = rawDate.match(/^\d{4}([-/]\d{2}[-/]\d{2})?/)?.[0].replaceAll("/", "-") ?? "";
	const keywords = [
		...(meta.get("citation_keywords") ?? []).flatMap((value) => value.split(";")),
		...(meta.get("article:tag") ?? []),
		...ld("keywords").flatMap((value) => (Array.isArray(value) ? value : String(value).split(/[,;]/))),
		...ld("articleSection").flat(),
	]
		.filter((value) => typeof value === "string")
		.map(clean)
		.filter(Boolean);
	const description = first("description", "og:description") ?? "";

	return {
		title,
		date,
		summary: description.length > 300 ? `${description.slice(0, 299)}…` : description,
		tags: [...new Set(keywords)].slice(0, 12),
		paid: ld("isAccessibleForFree").some((value) => String(value).toLowerCase() === "false"),
		words: countWords(bodyText(html)),
		pdf: first("citation_pdf_url"),
	};
}

async function pdfWords(url) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "water-main-"));
	try {
		const file = path.join(folder, "article.pdf");
		fs.writeFileSync(file, Buffer.from(await (await get(url)).arrayBuffer()));
		try {
			return countWords(execFileSync("pdftotext", ["-q", file, "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
		} catch (error) {
			console.log(`::warning::unreadable PDF ${url}: ${error.message.split("\n")[0]}`);
			return 0;
		}
	} finally {
		fs.rmSync(folder, { recursive: true, force: true });
	}
}

async function readPage(url) {
	const response = await get(url);
	if (!/text\/html/i.test(response.headers.get("content-type") ?? "")) return null;
	const { pdf, ...entry } = parsePage(await response.text());
	// Journal articles often publish only an abstract page plus the PDF.
	if (entry.words <= MIN_WORDS && pdf) {
		const link = new URL(pdf, url);
		const mirror = PDF_MIRRORS[link.host];
		entry.words = await pdfWords(mirror ? `${mirror}${link.pathname}` : link.href);
	}
	return entry;
}

async function main() {
	execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
	const previous = fs.existsSync(DATA_FILE) ? JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) : {};
	const today = new Date().toISOString().slice(0, 10);
	// Everything found before the bot starts is backlog; afterwards a first sighting can be new.
	const baseline = Object.keys(previous).length === 0 || today < "2027-01-01";
	const stale = new Date(Date.now() - RECHECK_DAYS * 86_400_000).toISOString().slice(0, 10);
	const next = {};
	const queue = [];
	const slowQueue = [];
	// Anything here fails the run, after the data is saved, so a lasting block cannot go unnoticed.
	const refused = [];

	for (const site of SITES) {
		const found = new Set(site.pages.map((page) => `https://${site.host}${page}`));
		let complete = true;
		for (const source of site.sources) {
			try {
				for (const url of await readSource(`https://${site.host}${source}`)) if (wanted(site, url)) found.add(url);
			} catch (error) {
				complete = false;
				refused.push(`${site.host}${source}`);
				console.log(`::warning::${site.host}${source} failed: ${error.message}`);
			}
		}
		// Filtered by `wanted`, so tightening a rule above also removes what it once collected.
		const known = Object.keys(previous).filter((url) => wanted(site, url));
		// A failed or suddenly shrunken source must not erase what is already collected.
		if (!complete || found.size < known.length / 2) known.forEach((url) => found.add(url));
		console.log(`${site.host}: ${found.size} URLs`);
		for (const url of found) {
			const entry = previous[url];
			if (entry) next[url] = entry;
			if (!entry || ((entry.words <= MIN_WORDS || entry.paid) && entry.checked < stale)) (site.slow ? slowQueue : queue).push(url);
		}
	}

	console.log(`Reading ${queue.length + slowQueue.length} pages`);
	let failed = 0;
	const worker = async (list, pause = 0) => {
		for (let url = list.shift(); url; url = list.shift()) {
			await sleep(pause);
			try {
				const entry = await readPage(url);
				if (!entry) continue;
				// Standalone pages carry the site's build date, so they are never announced as new.
				const backlog = baseline || SITES.some((site) => site.pages.some((page) => url === `https://${site.host}${page}`));
				next[url] = { ...entry, added: next[url]?.added ?? (backlog ? "" : today), checked: today };
			} catch (error) {
				failed += 1;
				if (error.status === 401 || error.status === 403) refused.push(url);
				console.log(`::warning::${url}: ${error.message}`);
			}
		}
	};
	// Substack rate-limits quickly, so its pages are read one at a time.
	await Promise.all([...Array.from({ length: 5 }, () => worker(queue)), worker(slowQueue, 2000)]);

	const eligible = Object.values(next).filter((entry) => entry.words > MIN_WORDS && !entry.paid).length;
	if (!eligible) throw new Error("No eligible content found; keeping the old data file.");
	// One entry per line, sorted, so an unchanged crawl produces an unchanged file.
	const lines = Object.keys(next).sort().map((url) => `${JSON.stringify(url)}: ${JSON.stringify(next[url])}`);
	fs.writeFileSync(DATA_FILE, `{\n${lines.join(",\n")}\n}\n`);
	console.log(`${eligible} eligible of ${lines.length} collected; ${failed} pages failed (retried next run).`);
	if (refused.length) {
		console.log(`::error::Could not read ${refused.length} address(es), starting with ${refused.slice(0, 3).join(", ")}. New content there is being missed.`);
		process.exitCode = 1;
	}
}

async function selfTest() {
	const jcrt = SITES.find((site) => site.host === "jcrt.org");
	for (const good of ["/archives/17.2/alvis/", "/religioustheory/posts/a/", "/blog/x/", "/peer-review/"]) {
		assert(wanted(jcrt, `https://jcrt.org${good}`), good);
	}
	for (const bad of ["/archives/17.2/", "/archives/18.1/bios/", "/archives/24.2/author-bios/", "/archives/04.1/index2/", "/archives/keywords/agape/", "/about/", "/editors/", "/blog/2/", "/archives/17.2/a.pdf"]) {
		assert(!wanted(jcrt, `https://jcrt.org${bad}`), bad);
	}
	const home = SITES[0];
	assert(wanted(home, "https://thewhitestonefoundation.org/higher-ed/x/"));
	for (const bad of ["/team/carl-raschke/", "/about/", "/mission/", "/feed/feed.xml", "/tags/a/"]) {
		assert(!wanted(home, `https://thewhitestonefoundation.org${bad}`), bad);
	}
	assert.deepEqual(links("<rss><channel><link>no</link><item><link>https://a.test/p/x</link></item></channel></rss>"), ["https://a.test/p/x"]);
	const page = parsePage(
		`<meta name="citation_title" content="A &amp; B"><meta name="citation_publication_date" content="2018">
		<meta name="citation_keywords" content="love; politics"><meta content="https://a.test/x.pdf" name="citation_pdf_url">
		<script type="application/ld+json">{"isAccessibleForFree":false}</script><article><nav>menu</nav><p>one two three</p></article>`,
	);
	assert.deepEqual(
		[page.title, page.date, page.tags, page.paid, page.words, page.pdf],
		["A & B", "2018", ["love", "politics"], true, 3, "https://a.test/x.pdf"],
	);
	const blocked = new Response("<style>x{}</style><h1>Sorry, you have been blocked</h1>", { headers: { "cf-ray": "abc" } });
	assert.equal(await blockDetails(blocked), " [cf-ray=abc] Sorry, you have been blocked");
	const builds = fs.mkdtempSync(path.join(os.tmpdir(), "water-main-"));
	try {
		fs.mkdirSync(path.join(builds, "a.test"));
		assert.equal(builtFile("https://a.test/x/", builds), path.join(builds, "a.test", "x", "index.html"));
		assert.equal(builtFile("https://a.test/sitemap.xml", builds), path.join(builds, "a.test", "sitemap.xml"));
		assert.equal(builtFile("https://b.test/x/", builds), null);
		assert.throws(() => builtFile("https://a.test/%2e%2e%2fsecret", builds), /outside/);
	} finally {
		fs.rmSync(builds, { recursive: true, force: true });
	}
	console.log("Crawler checks passed.");
}

if (process.argv.includes("--test")) await selfTest();
else await main();
