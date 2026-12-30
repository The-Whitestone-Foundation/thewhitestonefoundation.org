// Posts due entries from scripts/omglol-queue.json (some.pics, status.lol, weblog.lol, WordWrap) and the Bluesky text of
// scripts/social-queue.json for Whitestone, then the newest piece of new writing found by water-main (one per run, so a new issue
// spreads over the day), then copies water-main's #ICYMI posts from beep.town to Bluesky and status.lol. scripts/omglol-posted.json records what went out, so nothing posts twice.
// Usage: node scripts/omglol-post.mjs [--dry-run | --test]
import assert from "node:assert/strict";
import fs from "node:fs";

const QUEUE_FILE = new URL("./omglol-queue.json", import.meta.url);
const STATE_FILE = new URL("./omglol-posted.json", import.meta.url);
const SOCIAL_QUEUE_FILE = new URL("./social-queue.json", import.meta.url); // shared with water-main's beep.town posts
const BLUESKY_HANDLE = "thewhitestonefoundation.org";
const WATERMAIN_FILE = new URL("../src/_data/watermain.json", import.meta.url);
const NEW_DAYS = 30; // Same rule as water-main-post.mjs: first seen after the initial crawl and recently published.
const MAX_LATE_HOURS = 48;
const MASTODON = "https://beep.town/api/v1";
// water-main-post.mjs ends JCRT posts with the Mastodon line; Bluesky gets JCRT's Bluesky account instead.
const JCRT_MASTODON_LINE = "Follow JCRT: https://mastodon.social/@jcrt";
const JCRT_BLUESKY_LINE = "Follow JCRT: @jcrt.org"; // facets() links @jcrt.org to the profile, no DID needed
const isJcrt = (url) => /(^|\.)jcrt\.org$/.test(new URL(url).hostname); // water-main schedules the #ICYMI posts there; this copies them on // ponytail: a long outage skips an entry rather than posting stale news.
const { OMGLOL_ADDRESS, OMGLOL_API_KEY, WORDWRAP_API_KEY, BLUESKY_APP_PASSWORD } = process.env;
const graphemes = (text) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)].length;

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);

function due(queue, now) {
	return queue.filter((entry) => {
		const late = (now - new Date(entry.at)) / 36e5;
		return late >= 0 && late < MAX_LATE_HOURS;
	});
}

function isNew(entry, now) {
	if (!entry.added || entry.words <= 200 || entry.paid) return false;
	if (entry.date.length === 10) return now - Date.parse(entry.date) <= NEW_DAYS * 86_400_000;
	return entry.date === String(now.getUTCFullYear());
}

// The newest new writing not yet posted, shaped like a queue entry keyed by its URL.
// `covered` is the text of every hand-written post, so writing announced by hand is not announced again.
function nextNew(entries, state, now, covered = "") {
	const url = Object.keys(entries)
		.filter((key) => isNew(entries[key], now) && !Object.keys(state[key] ?? {}).length && !covered.includes(key)) // a failed run retries it
		.sort((a, b) => entries[b].date.localeCompare(entries[a].date) || a.localeCompare(b))[0];
	if (!url) return undefined;
	const title = entries[url].title.replace(/\s+/g, " ").trim();
	const summary = (entries[url].summary || "").replace(/\s+/g, " ").trim();
	const follow = isJcrt(url) ? `\n\n${JCRT_BLUESKY_LINE}` : "";
	const room = 300 - graphemes(url) - graphemes(follow) - 2;
	const short = graphemes(title) <= room ? title : `${[...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(title)].slice(0, room - 1).map((g) => g.segment).join("")}…`;
	return {
		id: url,
		emoji: "📖",
		statuslog: `New: ${title} ${url}`,
		wordwrap: [title, summary, url].filter(Boolean).join("\n\n"),
		bluesky: `${short}\n\n${url}${follow}`,
	};
}

// Links and hashtags, so they are clickable on Bluesky.
function facets(text) {
	const byte = (index) => Buffer.byteLength(text.slice(0, index));
	const span = (m, feature) => ({ index: { byteStart: byte(m.index), byteEnd: byte(m.index + m[0].length) }, features: [feature] });
	return [
		...[...text.matchAll(/https?:\/\/[^\s]+[^\s.,;:!?)]/g)].map((m) => span(m, { $type: "app.bsky.richtext.facet#link", uri: m[0] })),
		...[...text.matchAll(/(?<=^|\s)#[\p{L}\p{N}_]+/gu)].map((m) => span(m, { $type: "app.bsky.richtext.facet#tag", tag: m[0].slice(1) })),
		...[...text.matchAll(/(?<=^|\s)@jcrt\.org\b/g)].map((m) => span(m, { $type: "app.bsky.richtext.facet#link", uri: "https://bsky.app/profile/jcrt.org" })),
	];
}

// A Mastodon status's HTML as the plain text it was posted from: hashtags keep their text, links become their URL.
function plain(html) {
	const entities = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
	return html
		.replace(/<\/p>\s*<p>/g, "\n\n")
		.replace(/<br\s*\/?>/g, "\n")
		.replace(/<a [^>]*class="[^"]*hashtag[^"]*"[^>]*>([\s\S]*?)<\/a>/g, "$1")
		.replace(/<a [^>]*href="([^"]+)"[^>]*>[\s\S]*?<\/a>/g, "$1")
		.replace(/<[^>]+>/g, "")
		.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name])
		.trim();
}

// "#ICYMI Title\n\n#Tags\n\nURL" from beep.town, cut to Bluesky's 300 by shortening the title, then dropping the tags.
function fromStatus(status) {
	const text = plain(status.content);
	if (!text.startsWith("#ICYMI")) return undefined;
	const blocks = text.split("\n\n");
	const [title, ...rest] = blocks.map((block) => (block === JCRT_MASTODON_LINE ? JCRT_BLUESKY_LINE : block));
	const fit = (tail) => {
		const room = 300 - graphemes(tail.join("\n\n")) - 2;
		if (room <= 20) return undefined;
		const segments = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(title)].map((g) => g.segment);
		return [segments.length <= room ? title : `${segments.slice(0, room - 1).join("")}…`, ...tail].join("\n\n");
	};
	const bluesky = fit(rest) ?? fit(rest.filter((block) => !block.startsWith("#")));
	const statuslog = blocks.filter((block) => block !== JCRT_MASTODON_LINE).join("\n\n");
	return { id: `beep.town ${status.id}`, emoji: "📚", statuslog, bluesky };
}

// #ICYMI posts that went out on beep.town in the last MAX_LATE_HOURS.
async function icymi(now) {
	const get = async (path) => {
		const response = await fetch(`${MASTODON}${path}`, { signal: AbortSignal.timeout(60_000) });
		if (!response.ok) throw new Error(`beep.town ${path} failed (${response.status})`);
		return response.json();
	};
	const { id } = await get("/accounts/lookup?acct=whitestone");
	const statuses = await get(`/accounts/${id}/statuses?limit=40&exclude_reblogs=true&exclude_replies=true`);
	return statuses.filter((s) => (now - new Date(s.created_at)) / 36e5 < MAX_LATE_HOURS).map(fromStatus).filter(Boolean).reverse();
}

// The some.pics upload, as Markdown after the entry's first heading (or at the top when it has none).
function withPicture(entry, text, posted) {
	if (!posted.somepics) return text;
	const picture = `![${entry.alt.replace(/[[\]]/g, "")}](${posted.somepics})`;
	return /^# .*$/m.test(text) ? text.replace(/^# .*$/m, (h1) => `${h1}\n\n${picture}`) : `${picture}\n\n${text}`;
}

// An entry with "bluesky_image": true attaches its card (1080x1350 JPEG) to the Bluesky post.
let session;
async function postBluesky({ bluesky: text, bluesky_image, image, alt }) {
	session ??= await post("https://bsky.social/xrpc/com.atproto.server.createSession", null,
		{ identifier: BLUESKY_HANDLE, password: BLUESKY_APP_PASSWORD }, "Bluesky sign-in");
	const record = { $type: "app.bsky.feed.post", text, facets: facets(text), langs: ["en"], createdAt: new Date().toISOString() };
	if (bluesky_image) {
		const { blob } = await post("https://bsky.social/xrpc/com.atproto.repo.uploadBlob", session.accessJwt,
			fs.readFileSync(new URL(`../${image}`, import.meta.url)), "Bluesky image upload");
		record.embed = { $type: "app.bsky.embed.images", images: [{ alt, image: blob, aspectRatio: { width: 4, height: 5 } }] };
	}
	const { uri } = await post("https://bsky.social/xrpc/com.atproto.repo.createRecord", session.accessJwt,
		{ repo: session.did, collection: "app.bsky.feed.post", record }, "Bluesky");
	return `https://bsky.app/profile/${BLUESKY_HANDLE}/post/${uri.split("/").pop()}`;
}

async function post(url, key, payload, what) {
	const raw = typeof payload === "string"; // the weblog API takes the entry's Markdown source as is
	const jpeg = Buffer.isBuffer(payload);
	const type = jpeg ? "image/jpeg" : raw ? "text/plain; charset=utf-8" : "application/json";
	const response = await fetch(url, {
		method: "POST",
		headers: { ...(key && { authorization: `Bearer ${key}` }), "content-type": type },
		body: raw || jpeg ? payload : JSON.stringify(payload),
		signal: AbortSignal.timeout(60_000),
	});
	const body = await response.json().catch(() => null);
	if (!response.ok) throw new Error(`${what} failed (${response.status}): ${JSON.stringify(body)?.slice(0, 300)}`);
	return body.response ?? body;
}

// skip_mastodon_post / mastodon:false: @whitestone@beep.town gets its own posts from water-main.
const services = {
	bluesky: [BLUESKY_APP_PASSWORD, (entry) => postBluesky(entry)],
	// Before weblog and WordWrap, which embed the uploaded picture.
	somepics: [
		OMGLOL_API_KEY,
		async (entry) => (await post(`https://api.omg.lol/address/${OMGLOL_ADDRESS}/pics/upload`, OMGLOL_API_KEY,
			{ pic: fs.readFileSync(new URL(`../${entry.image}`, import.meta.url)).toString("base64"), description: entry.somepics, alt_text: entry.alt }, "some.pics")).url,
	],
	statuslog: [
		OMGLOL_API_KEY,
		async (entry) => (await post(`https://api.omg.lol/address/${OMGLOL_ADDRESS}/statuses/`, OMGLOL_API_KEY,
			{ emoji: entry.emoji || "📣", content: entry.statuslog, skip_mastodon_post: true }, "status.lol")).url,
	],
	weblog: [
		OMGLOL_API_KEY,
		async (entry, posted) => {
			const slug = entry.weblog.match(/^Slug:\s*(\S+)/m)?.[1] ?? entry.id;
			const response = await post(`https://api.omg.lol/address/${OMGLOL_ADDRESS}/weblog/entry/${slug}`, OMGLOL_API_KEY, withPicture(entry, entry.weblog, posted), "weblog");
			return response.entry?.location ? `https://${OMGLOL_ADDRESS}.weblog.lol${response.entry.location}` : slug;
		},
	],
	wordwrap: [
		WORDWRAP_API_KEY,
		async (entry, posted) => (await post(`https://wordwrap.lol/_/api/address/${OMGLOL_ADDRESS}/entries`, WORDWRAP_API_KEY,
			{ text: withPicture(entry, entry.wordwrap, posted), published: true, mastodon: false }, "WordWrap")).entry.url,
	],
};

// The private later.place workflow reads these URLs from the posted state.
function laterUrl(entry, now) {
	if (now < new Date("2027-01-01T00:00:00-06:00")) return;
	return entry.url || (entry.id.startsWith("https://") ? entry.id :
		[entry.statuslog, entry.wordwrap, entry.bluesky, entry.somepics].join(" ").match(/https?:\/\/[^\s]+[^\s.,;:!?)]/)?.[0]);
}

async function main() {
	const dryRun = process.argv.includes("--dry-run");
	const state = readJson(STATE_FILE, {});
	const now = new Date();
	const covered = JSON.stringify([readJson(QUEUE_FILE, []), readJson(SOCIAL_QUEUE_FILE, [])]);
	const fresh = nextNew(readJson(WATERMAIN_FILE, {}), state, now, covered);
	const handwritten = readJson(SOCIAL_QUEUE_FILE, []).map(({ at, url, bluesky }) => ({ id: `bluesky ${url}`, at, url, bluesky }));
	let failed = 0;
	const mirrored = await icymi(now).catch((error) => {
		failed += 1;
		console.error(`Reading #ICYMI posts from beep.town: ${error.message}`);
		return [];
	});
	const entries = [...due([...readJson(QUEUE_FILE, []), ...handwritten], now), ...(fresh ? [fresh] : []), ...mirrored];
	console.log(`${dryRun ? "DRY RUN: " : ""}${entries.length} due.`);
	for (const entry of entries) {
		state[entry.id] ??= {};
		for (const [name, [key, send]] of Object.entries(services)) {
			if (!entry[name] || state[entry.id][name]) continue;
			if (name === "bluesky") assert(graphemes(entry.bluesky) <= 300, `${entry.id}: Bluesky text over 300`);
			if (dryRun) {
				console.log(`Would post ${entry.id} to ${name}:\n${entry[name]}\n`);
				continue;
			}
			if (!key || (name !== "bluesky" && !OMGLOL_ADDRESS)) {
				console.log(`::warning::${name}: OMGLOL_ADDRESS or its API key is not set, skipping.`);
				continue;
			}
			try {
				state[entry.id][name] = await send(entry, state[entry.id]);
				state[entry.id].laterPlace = laterUrl(entry, now);
				console.log(`Posted ${entry.id} to ${name}: ${state[entry.id][name]}`);
				fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
			} catch (error) {
				failed += 1;
				console.error(`${entry.id} on ${name}: ${error.message}`);
			}
		}
	}
	if (failed) process.exitCode = 1;
}

function selfTest() {
	const samplePost = { id: "post", statuslog: "Read https://jcrt.org/archives/25.3/." };
	assert.equal(laterUrl(samplePost, new Date("2027-01-01T05:59Z")), undefined);
	assert.equal(laterUrl(samplePost, new Date("2027-01-01T06:00Z")), "https://jcrt.org/archives/25.3/");
	for (const entry of readJson(QUEUE_FILE, [])) {
		assert(entry.id && !Number.isNaN(Date.parse(entry.at)), JSON.stringify(entry));
		assert(entry.statuslog || entry.wordwrap, `${entry.id} has no text`);
		if (entry.bluesky_image) assert(entry.bluesky && entry.alt && fs.statSync(new URL(`../${entry.image}`, import.meta.url)).size < 1_000_000, `${entry.id}: Bluesky image needs text, alt and a file under 1 MB`);
		if (entry.somepics) assert(entry.alt && fs.existsSync(new URL(`../${entry.image}`, import.meta.url)), `${entry.id}: some.pics needs image and alt`);
	}
	for (const { url, bluesky } of readJson(SOCIAL_QUEUE_FILE, [])) {
		if (bluesky) assert(graphemes(bluesky) <= 300 && bluesky.includes(url), url);
	}
	const sample = facets("é #Tag https://a.test/x/.");
	assert.deepEqual(sample.map((f) => [f.index.byteStart, f.index.byteEnd]), [[8, 25], [3, 7]]);
	const queue = [{ id: "a", at: "2027-01-05T08:17:00-06:00" }];
	assert.equal(due(queue, new Date("2027-01-05T14:00:00Z")).length, 0, "early");
	assert.equal(due(queue, new Date("2027-01-05T15:00:00Z")).length, 1, "on time");
	assert.equal(due(queue, new Date("2027-01-08T15:00:00Z")).length, 0, "too late");
	const now = new Date("2027-03-01T12:00:00Z");
	const entries = {
		"https://a.test/old/": { title: "Old", date: "2027-02-27", summary: "", words: 900, added: "", paid: false },
		"https://a.test/new/": { title: "New  one", date: "2027-02-27", summary: "Why.", words: 900, added: "2027-02-28", paid: false },
		"https://a.test/newer/": { title: "Newer", date: "2027-02-28", summary: "", words: 900, added: "2027-02-28", paid: false },
		"https://a.test/short/": { title: "Short", date: "2027-02-28", summary: "", words: 100, added: "2027-02-28", paid: false },
	};
	assert.equal(nextNew(entries, {}, now).id, "https://a.test/newer/");
	assert.equal(nextNew(entries, {}, now, "see https://a.test/newer/ ").id, "https://a.test/new/", "announced by hand");
	const long = nextNew({ "https://a.test/l/": { ...entries["https://a.test/newer/"], title: "é".repeat(400) } }, {}, now);
	assert.equal(graphemes(long.bluesky), 300);
	const next = nextNew(entries, { "https://a.test/newer/": { statuslog: "x" } }, now);
	assert.equal(next.statuslog, "New: New one https://a.test/new/");
	assert.equal(next.wordwrap, "New one\n\nWhy.\n\nhttps://a.test/new/");
	assert.equal(nextNew(entries, { "https://a.test/newer/": { statuslog: "x" }, "https://a.test/new/": { wordwrap: "y" } }, now), undefined);
	const pic = { alt: "A [card]", somepics: "x" };
	assert.equal(withPicture(pic, "Date: x\n\n# T\n\nBody", { somepics: "https://p.test/1.jpg" }), "Date: x\n\n# T\n\n![A card](https://p.test/1.jpg)\n\nBody");
	assert.equal(withPicture(pic, "Body", { somepics: "https://p.test/1.jpg" }), "![A card](https://p.test/1.jpg)\n\nBody");
	assert.equal(withPicture(pic, "Body", {}), "Body");
	const html = '<p>#ICYMI Ask @​someone &amp; D&#39;s</p><p><a href="https://beep.town/tags/Love" class="mention hashtag" rel="tag">#<span>Love</span></a> <a href="https://beep.town/tags/PracticalPolitics" class="mention hashtag" rel="tag">#<span>PracticalPolitics</span></a></p><p><a href="https://a.test/x/" target="_blank" rel="nofollow noopener" translate="no"><span class="invisible">https://</span><span class="">a.test/x/</span><span class="invisible"></span></a></p>';
	assert.equal(plain(html), "#ICYMI Ask @​someone & D's\n\n#Love #PracticalPolitics\n\nhttps://a.test/x/");
	assert.equal(fromStatus({ id: "1", content: "<p>New issue</p>" }), undefined, "only #ICYMI posts are copied");
	const longTitle = `<p>#ICYMI ${"word ".repeat(80)}</p><p>#A #B #C</p><p>https://a.test/${"y".repeat(60)}/</p>`;
	const cut = fromStatus({ id: "2", content: longTitle });
	assert(graphemes(cut.bluesky) <= 300 && cut.bluesky.endsWith(`#A #B #C\n\nhttps://a.test/${"y".repeat(60)}/`), cut.bluesky);
	assert.equal(cut.statuslog.length, plain(longTitle).length, "status.lol keeps the full text");
	const jcrt = fromStatus({ id: "3", content: `<p>#ICYMI ${"word ".repeat(80)}</p><p>#A</p><p>https://jcrt.org/x/</p><p>${JCRT_MASTODON_LINE}</p>` });
	assert(graphemes(jcrt.bluesky) <= 300 && jcrt.bluesky.endsWith(`https://jcrt.org/x/\n\n${JCRT_BLUESKY_LINE}`), jcrt.bluesky);
	assert(!jcrt.statuslog.includes("mastodon.social"), "status.lol drops the Mastodon line");
	assert(fs.readFileSync(new URL("./water-main-post.mjs", import.meta.url), "utf8").includes(`"${JCRT_MASTODON_LINE}"`), "same line as water-main");
	const handle = facets(`x ${JCRT_BLUESKY_LINE}`).find((f) => f.features[0].uri?.includes("/profile/jcrt.org"));
	assert.deepEqual([handle.index.byteStart, handle.index.byteEnd], [15, 24]);
	const newJcrt = nextNew({ "https://jcrt.org/archives/9.9/x/": entries["https://a.test/newer/"] }, {}, now);
	assert(newJcrt.bluesky.endsWith(`https://jcrt.org/archives/9.9/x/\n\n${JCRT_BLUESKY_LINE}`));
	console.log("omg.lol posting checks passed.");
}

if (process.argv.includes("--test")) selfTest();
else await main();
