// Queues posts for @whitestone@beep.town from src/_data/watermain.json using Mastodon's
// scheduled statuses. The account itself is the record of what has gone out, so there is no
// state file. Usage: node scripts/water-main-post.mjs [--dry-run | --test]
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

const SERVER = "https://beep.town";
const ACCOUNT = "whitestone";
const ZONE = "America/Chicago";
const START = "2027-01-01";
const FIRST_HOUR = 6;
const LAST_HOUR = 22;
const DAYS_AHEAD = 7;
const DAILY_MAX = 25; // Mastodon's limit on scheduled statuses per day.
const NEW_DAYS = 30;
const DATA_FILE = new URL("../src/_data/watermain.json", import.meta.url);
// Hand-written posts ({ at, url, text }), scheduled once they fall inside the week ahead.
const QUEUE_FILE = new URL("./social-queue.json", import.meta.url);

const DAY = 86_400_000;
const MINUTE = 60_000;
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");

const wallClock = new Intl.DateTimeFormat("en-US", {
	timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
	hour: "2-digit", minute: "2-digit", second: "2-digit",
});
function central(date) {
	const p = Object.fromEntries(wallClock.formatToParts(date).map(({ type, value }) => [type, value]));
	return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second) };
}

// UTC instant for a Central wall-clock time; correct on both sides of daylight saving.
function fromCentral(day, minutesAfterMidnight) {
	const wanted = Date.parse(`${day}T00:00:00Z`) + minutesAfterMidnight * MINUTE;
	const offsetAt = (instant) => {
		const c = central(new Date(instant));
		return Date.parse(`${c.day}T00:00:00Z`) + ((c.hour * 60 + c.minute) * 60 + c.second) * 1000 - instant;
	};
	return new Date(wanted - offsetAt(wanted - offsetAt(wanted)));
}

const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);
const daysLeftInYear = (day) => (Date.parse(`${day.slice(0, 4)}-12-31T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY + 1;

// `count` odd-minute times spread over the posting window, identical on every run for a given day.
function slotTimes(day, count) {
	const segment = ((LAST_HOUR - FIRST_HOUR) * 60) / count;
	return Array.from({ length: count }, (_, i) => {
		const jitter = parseInt(hash(`${day}/${i}`).slice(0, 8), 16) % Math.max(1, Math.floor(segment / 2));
		const offset = Math.floor(i * segment + segment / 4 + jitter) | 1;
		return fromCentral(day, FIRST_HOUR * 60 + offset);
	});
}

const eligible = (entries) => Object.keys(entries).filter((url) => entries[url].words > 200 && !entries[url].paid);

// New means first seen after the initial crawl and recently published.
function isNew(entry, now) {
	if (!entry.added) return false;
	if (entry.date.length === 10) return now - Date.parse(entry.date) <= NEW_DAYS * DAY;
	return entry.date === central(now).day.slice(0, 4);
}

// `queued` holds what is already published or scheduled: { url, at: Date, icymi }.
function plan(entries, queued, now) {
	// Each item's Central date is worked out once; formatting it repeatedly is slow.
	const dayOf = (item) => (item.day ??= central(item.at).day);
	const all = [...queued];
	const added = [];
	const earliest = now.getTime() + 10 * MINUTE; // A past time would publish immediately.
	const today = central(now).day;
	const days = Array.from({ length: DAYS_AHEAD + 1 }, (_, i) => addDays(today, i)).filter((day) => day >= START);
	const onDay = (day) => all.filter((item) => dayOf(item) === day);
	const clear = (time, minutes) => all.every((item) => Math.abs(item.at - time) >= minutes * MINUTE);
	const add = (url, at, icymi) => {
		const item = { url, at, icymi };
		all.push(item);
		added.push(item);
	};

	const urls = eligible(entries);
	const seen = new Set(all.map((item) => item.url));
	const fresh = urls
		.filter((url) => !seen.has(url) && isNew(entries[url], now))
		.sort((a, b) => entries[b].date.localeCompare(entries[a].date) || a.localeCompare(b));

	// New writing takes the next open times, about an hour apart, on top of the day's #ICYMI posts.
	for (const url of fresh) {
		search: for (const day of days) {
			if (onDay(day).length >= DAILY_MAX) continue;
			for (let offset = 1; offset < (LAST_HOUR - FIRST_HOUR) * 60; offset += 62) {
				const at = fromCentral(day, FIRST_HOUR * 60 + offset);
				if (at < earliest || !clear(at, 15)) continue;
				add(url, at, false);
				break search;
			}
		}
	}

	const held = new Set(fresh);
	for (const day of days) {
		const year = day.slice(0, 4);
		const done = new Set(all.filter((item) => dayOf(item).startsWith(year)).map((item) => item.url));
		const pool = urls
			.filter((url) => !done.has(url) && !held.has(url))
			.map((url) => [hash(`${year} ${url}`), url])
			.sort(([a], [b]) => a.localeCompare(b));
		const already = onDay(day).filter((item) => item.icymi).length;
		const target = Math.ceil((pool.length + already) / daysLeftInYear(day));
		if (target > DAILY_MAX) throw new Error(`${day} needs ${target} posts, more than Mastodon allows (${DAILY_MAX}).`);
		let need = Math.min(target - already, DAILY_MAX - onDay(day).length, pool.length);
		for (const at of target ? slotTimes(day, target) : []) {
			if (need <= 0) break;
			if (at < earliest || !clear(at, 15)) continue;
			add(pool.pop()[1], at, true);
			need -= 1;
		}
	}
	return added.sort((a, b) => a.at - b.at);
}

// Posts about JCRT end by pointing to JCRT's own Mastodon account; beep.town bots may not @-mention, so it is a link.
// After the article link, so the article still gets the preview card. omglol-post.mjs swaps it for Bluesky.
const JCRT_MASTODON_LINE = "Follow JCRT: https://mastodon.social/@jcrt";
const isJcrt = (url) => /(^|\.)jcrt\.org$/.test(new URL(url).hostname);

const GENERIC = new Set(["icymi", "posts", "post", "uncategorized", "blog", "general", "article", "articles", "news"]);
const STOPWORDS = new Set(
	("about after again against also among another because been before being between both could does from have here into more most " +
		"much must need only other over part same should some still such than that their them then there these they this those through " +
		"under very was were what when where which while whose will with within without would your upon toward towards review interview").split(" "),
);

function hashtag(term) {
	const words = String(term).normalize("NFC").replace(/['’]s?(?=\s|-|$)/g, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
	const tag = words.map((word) => word[0].toUpperCase() + word.slice(1)).join("");
	if (words.length > 4 || tag.length < 3 || tag.length > 30 || !/\p{L}/u.test(tag) || GENERIC.has(tag.toLowerCase())) return "";
	return tag;
}

const titleWords = (text) => (String(text).match(/[\p{L}\p{M}'’-]{4,}/gu) ?? []).filter((word) => !STOPWORDS.has(word.toLowerCase()));

// How many entries use each tag, so a post gets the three that set it apart.
function tagCounts(entries) {
	const counts = new Map();
	for (const url of eligible(entries)) {
		const entry = entries[url];
		for (const tag of new Set([...entry.tags, ...titleWords(entry.title)].map((term) => hashtag(term).toLowerCase()))) {
			counts.set(tag, (counts.get(tag) ?? 0) + 1);
		}
	}
	return counts;
}

function hashtags(entry, counts) {
	const picked = new Map();
	// The article's own keywords first, then words from its title, then from its summary.
	for (const terms of [entry.tags, titleWords(entry.title), titleWords(entry.summary)]) {
		const ranked = terms
			.map(hashtag)
			.filter(Boolean)
			.sort((a, b) => (counts.get(a.toLowerCase()) ?? 0) - (counts.get(b.toLowerCase()) ?? 0));
		for (const tag of ranked) if (picked.size < 3 && !picked.has(tag.toLowerCase())) picked.set(tag.toLowerCase(), `#${tag}`);
	}
	return [...picked.values()];
}

function formatPost(url, entry, icymi, counts) {
	// beep.town forbids bots mentioning people, so an @ in a title must not become a mention.
	const title = entry.title.replace(/@(?=\w)/g, "@​").slice(0, 400);
	return [`${icymi ? "#ICYMI " : ""}${title}`, hashtags(entry, counts).join(" "), url, isJcrt(url) && JCRT_MASTODON_LINE]
		.filter(Boolean)
		.join("\n\n");
}

const normal = (url) => {
	try {
		return new URL(url).href;
	} catch {
		return "";
	}
};

// Every link in a status, whether read from its HTML or from the scheduled plain text.
function linksIn(content) {
	const hrefs = [...content.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
	const text = content.replace(/<\/p>|<br\s*\/?>/g, " ").replace(/<[^>]+>/g, "");
	const unescape = (url) => url.replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
	return [...hrefs, ...(text.match(/https:\/\/\S+/g) ?? [])].map((url) => normal(unescape(url)));
}

async function api(path, options = {}) {
	const response = await fetch(new URL(path, SERVER), { ...options, signal: AbortSignal.timeout(60_000) });
	if (!response.ok) {
		const hint = response.status === 401 || response.status === 403
			? " Check the MASTODON_ACCESS_TOKEN secret: it must be the access token (not the client key or secret) " +
				`from a ${SERVER} application with read:statuses and write:statuses.`
			: "";
		throw new Error(`${path} failed (${response.status}): ${(await response.text()).slice(0, 300)}${hint}`);
	}
	return { data: await response.json(), link: response.headers.get("link") ?? "" };
}

async function pages(first, headers, enough = () => false) {
	const items = [];
	for (let next = first; next; ) {
		const { data, link } = await api(next, { headers });
		items.push(...data);
		next = data.length && !enough(data.at(-1)) ? link.match(/<([^>]+)>;\s*rel="next"/)?.[1] : null;
		// Never send the token to another host.
		if (next && new URL(next).origin !== SERVER) throw new Error(`Unexpected pagination link: ${next}`);
	}
	return items;
}

async function readQueue(entries, token, now) {
	const known = new Map(Object.keys(entries).map((url) => [normal(url), url]));
	const links = new Set();
	const headers = token ? { authorization: `Bearer ${token}` } : {};
	const toItems = (content, date) => {
		const found = linksIn(content);
		for (const link of found) links.add(link);
		const url = found.map((link) => known.get(link)).find(Boolean);
		const icymi = content.replace(/<[^>]+>/g, "").startsWith("#ICYMI");
		return url ? [{ url, at: new Date(date), icymi }] : [];
	};

	const since = Math.min(fromCentral(`${central(now).day.slice(0, 4)}-01-01`, 0).getTime(), now.getTime() - 45 * DAY);
	// Scheduled first: a post that goes out between the two reads then shows up in both, not neither.
	const scheduled = token ? await pages("/api/v1/scheduled_statuses?limit=40", headers) : [];
	const { data: account } = await api(`/api/v1/accounts/lookup?acct=${ACCOUNT}`);
	const published = await pages(
		`/api/v1/accounts/${account.id}/statuses?limit=40&exclude_reblogs=true`,
		headers,
		(last) => Date.parse(last.created_at) < since,
	);
	const live = published.filter((s) => Date.parse(s.created_at) >= since);
	const items = [
		...live.flatMap((s) => toItems(s.content, s.created_at)),
		...scheduled.flatMap((s) => toItems(s.params.text, s.scheduled_at)),
	];
	return Object.assign(items, { links, live });
}

// Mastodon can hold posts for a week. Only hand off links after publication.
function publishedLinks(live, known) {
	return live.filter((s) => s.visibility === "public" && central(new Date(s.created_at)).day >= START)
		.flatMap((s) => linksIn(s.content).filter((url) => known.has(url)));
}

// Hand-written posts due within the week ahead whose link is not already posted or scheduled.
function dueHandwritten(queue, links, now) {
	const earliest = now.getTime() + 10 * MINUTE;
	return queue
		.map((item) => ({ ...item, at: new Date(item.at) }))
		.filter((item) => item.at >= earliest && item.at - now <= DAYS_AHEAD * DAY && !links.has(normal(item.url)));
}

async function main() {
	const dryRun = process.argv.includes("--dry-run");
	const token = process.env.MASTODON_ACCESS_TOKEN;
	if (!token && !dryRun) throw new Error("MASTODON_ACCESS_TOKEN is required.");
	const entries = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
	const total = eligible(entries).length;
	if (!total) throw new Error("No eligible content in watermain.json.");

	// Before the start date there is nothing to queue, so a dry run previews the first week instead.
	const preview = dryRun && central(new Date()).day < START;
	const now = preview ? fromCentral(addDays(START, -1), 5 * 60) : new Date();
	// Any failed read throws before anything is posted, which is what prevents repeats.
	const queued = await readQueue(entries, token, now);
	const additions = plan(entries, queued, now);
	const counts = tagCounts(entries);
	const queue = fs.existsSync(QUEUE_FILE) ? JSON.parse(fs.readFileSync(QUEUE_FILE, "utf8")) : [];
	if (!dryRun && central(now).day >= START) {
		const file = new URL("./later-place-water-main.json", import.meta.url);
		const known = new Set([...Object.keys(entries), ...queue.map((item) => item.url)].map(normal));
		const urls = new Set([...JSON.parse(fs.readFileSync(file, "utf8")), ...publishedLinks(queued.live, known)]);
		fs.writeFileSync(file, JSON.stringify([...urls], null, 2) + "\n");
	}
	const handwritten = dueHandwritten(queue, queued.links, now);
	console.log(`${handwritten.length} hand-written to schedule.`);
	console.log(`${total} eligible, ${queued.length} already posted or scheduled, ${additions.length} to schedule.`);

	const posts = [
		...handwritten,
		...additions.map(({ url, at, icymi }) => ({ url, at, text: formatPost(url, entries[url], icymi, counts) })),
	];
	for (const { url, at, text } of posts) {
		const when = at.toLocaleString("en-US", { timeZone: ZONE, dateStyle: "medium", timeStyle: "short" });
		console.log(`\n[${when} Central]\n${text}`);
		if (dryRun) continue;
		await api("/api/v1/statuses", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/x-www-form-urlencoded",
				"idempotency-key": hash(`${url} ${at.toISOString()}`),
			},
			body: new URLSearchParams({ status: text, visibility: "public", language: "en", scheduled_at: at.toISOString() }),
		});
	}

	const today = central(now).day;
	const upcoming = [...queued, ...posts].filter((item) => item.at > now).length;
	if (!upcoming && addDays(today, DAYS_AHEAD) >= START) throw new Error("Nothing is scheduled for the coming week.");
}

function selfTest() {
	const status = { visibility: "public", created_at: "2027-01-01T06:00Z", content: '<a href="https://a.test/">Read</a>' };
	assert.deepEqual(publishedLinks([status, { ...status, visibility: "private" },
		{ ...status, created_at: "2027-01-01T05:59Z" }], new Set(["https://a.test/"])), ["https://a.test/"]);
	const iso = (day, minutes) => fromCentral(day, minutes).toISOString();
	assert.equal(iso("2027-01-15", 361), "2027-01-15T12:01:00.000Z");
	assert.equal(iso("2027-07-15", 361), "2027-07-15T11:01:00.000Z");
	assert.equal(iso("2027-03-14", 361), "2027-03-14T11:01:00.000Z");
	assert.equal(iso("2027-11-07", 361), "2027-11-07T12:01:00.000Z");
	for (const count of [1, 5, 12, DAILY_MAX]) {
		const slots = slotTimes("2027-03-14", count);
		assert.equal(new Set(slots.map(Number)).size, count);
		for (const slot of slots) {
			const c = central(slot);
			assert(c.minute % 2 === 1 && c.hour >= FIRST_HOUR && c.hour < LAST_HOUR, slot.toISOString());
		}
	}

	const entry = (extra) => ({ title: "Political Theology", date: "2018", summary: "", tags: [], words: 900, added: "", ...extra });
	const entries = Object.fromEntries(Array.from({ length: 1700 }, (_, i) => [`https://a.test/${i}/`, entry()]));
	entries["https://a.test/short/"] = entry({ words: 200 });
	entries["https://a.test/paid/"] = entry({ paid: true });

	// A year of daily runs, including a new article and a ten-day outage.
	const queued = [];
	assert.equal(plan(entries, [], new Date("2026-12-07T12:00:00Z")).length, 0);
	for (let day = "2026-12-24"; day <= "2027-12-31"; day = addDays(day, 1)) {
		if (day === "2027-05-01") entries["https://a.test/new/"] = entry({ added: day, date: day });
		if (day >= "2027-08-01" && day <= "2027-08-10") continue;
		const now = fromCentral(day, 4 * 60);
		const added = plan(entries, queued, now);
		assert(added.every((item) => item.at > now && central(item.at).day >= START));
		queued.push(...added);
		assert.equal(plan(entries, queued, now).filter((i) => central(i.at).day === day).length, 0, `rerun added posts on ${day}`);
	}
	const in2027 = queued.filter((item) => central(item.at).day.startsWith("2027"));
	assert.equal(in2027.length, 1701);
	assert.equal(new Set(in2027.map((item) => item.url)).size, 1701);
	const fresh = in2027.find((item) => item.url === "https://a.test/new/");
	assert(!fresh.icymi && central(fresh.at).day === "2027-05-01");
	const perDay = new Map();
	for (const item of in2027) perDay.set(central(item.at).day, (perDay.get(central(item.at).day) ?? 0) + 1);
	assert.equal(perDay.size, 365 - 3, "days without posts beyond the outage");
	assert(Math.max(...perDay.values()) <= 8);

	const sample = entry({ title: "Ask @someone about Derrida's Politics", tags: ["love", "practical politics", "posts"] });
	const text = formatPost("https://a.test/x/", sample, true, new Map());
	assert(text.startsWith("#ICYMI Ask @​someone"));
	assert(text.endsWith("\n\n#Love #PracticalPolitics #Someone\n\nhttps://a.test/x/"), text);
	assert(formatPost("https://jcrt.org/archives/1.1/x/", sample, true, new Map()).endsWith(`https://jcrt.org/archives/1.1/x/\n\n${JCRT_MASTODON_LINE}`));
	const html = '<p>#ICYMI T</p><p><a href="https://a.test/x/"><span class="invisible">https://</span><span>a.test/x/</span></a></p>';
	assert(linksIn(html).includes("https://a.test/x/"));
	assert(linksIn('<a href="https://a.test/d&#39;amato/">x</a>').includes("https://a.test/d'amato/"));
	const issue = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`https://a.test/n${i}/`, entry({ added: "2027-02-01", date: "2027-02-01" })]));
	const times = plan(issue, [], fromCentral("2027-02-01", 4 * 60)).map((item) => item.at);
	assert(times.length === 15 && times.every((at, i) => !i || at - times[i - 1] >= 60 * MINUTE), "new issue posts in a burst");
	const queue = fs.existsSync(QUEUE_FILE) ? JSON.parse(fs.readFileSync(QUEUE_FILE, "utf8")) : [];
	for (const item of queue) {
		assert(!Number.isNaN(Date.parse(item.at)) && item.text.includes(item.url) && !/(^|[^/\w])@\w/.test(item.text), item.url); // a mention, but not /@name inside a link
		assert(item.text.length <= 500, `Hand-written post too long: ${item.url}`);
	}
	const hand = [{ at: "2027-01-05T10:03:00-06:00", url: "https://doi.org/10.1/x", text: "x https://doi.org/10.1/x" }];
	assert.equal(dueHandwritten(hand, new Set(), new Date("2027-01-01T12:00:00Z")).length, 1);
	assert.equal(dueHandwritten(hand, new Set(), new Date("2026-12-20T12:00:00Z")).length, 0, "more than a week ahead");
	assert.equal(dueHandwritten(hand, new Set(["https://doi.org/10.1/x"]), new Date("2027-01-01T12:00:00Z")).length, 0, "already scheduled");
	assert.equal(dueHandwritten(hand, new Set(), new Date("2027-01-06T12:00:00Z")).length, 0, "in the past");
	console.log("Posting checks passed.");
}

if (process.argv.includes("--test")) selfTest();
else await main();
