"""Build a per-site harvest index from the public metadata in an xmit candidate."""
import datetime as dt
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

OAI = "http://www.openarchives.org/OAI/2.0/"
DC = "http://purl.org/dc/elements/1.1/"
FOUNDATION = "thewhitestonefoundation.org"


class Citation(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.data = {}
        self.feed(source.read_text())

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            data = dict(attrs)
            self.data[data.get("name", "")] = data.get("content", "")


def foundation(site):
    catalog = json.loads((site / "publications/metadata.json").read_text())["@graph"]
    people = {p["@id"]: p["name"] for p in catalog if p["@type"] == "Person"}
    for obj in catalog:
        if obj["@type"] != "ScholarlyArticle":
            continue
        authors = obj["author"] if isinstance(obj["author"], list) else [obj["author"]]
        names = [a.get("name") or people[a["@id"]] for a in authors]
        yield obj["url"], obj["datePublished"], "publications", {
            "title": obj["name"], "creator": names, "identifier": obj["url"]}
    for html in sorted((site / "publications").glob("*/index.html")):
        tags = Citation(html).data
        url = f"https://{FOUNDATION}/publications/{html.parent.name}/"
        yield url, tags["citation_publication_date"], "publications", {
            "title": tags["citation_title"], "creator": tags["citation_author"],
            "description": tags.get("description"), "relation": tags.get("citation_pdf_url"),
            "identifier": [url] + (["https://doi.org/" + tags["citation_doi"]] if tags.get("citation_doi") else [])}
    for post in json.loads((site / "feed/feed.json").read_text())["items"]:
        url = post["url"]
        tags = Citation(site / url.removeprefix(f"https://{FOUNDATION}/") / "index.html").data
        yield url, post["date_published"], "posts", {
            "title": post["title"], "creator": tags.get("citation_author"),
            "description": post.get("content_text"), "identifier": url}


def build_foundation(site, feed):
    records = []
    for key, date, group, fields in foundation(site):
        fields.update(publisher="The Whitestone Foundation", date=date[:10], type="Text", language="en")
        dc = "".join(f"<dc:{k}>{escape(v)}</dc:{k}>" for k, values in fields.items()
                     for v in (values if isinstance(values, list) else [values]) if v)
        records.append(f'<record><header><identifier>{escape(key)}</identifier><datestamp>{date[:10]}</datestamp>'
                       f'<setSpec>{group}</setSpec></header><metadata><oai_dc:dc xmlns:oai_dc="{OAI}oai_dc/" '
                       f'xmlns:dc="{DC}" xsi:schemaLocation="{OAI}oai_dc/ {OAI}oai_dc.xsd">{dc}</oai_dc:dc></metadata></record>')
    stamp = dt.datetime.now(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    feed.write_text(f'<?xml version="1.0" encoding="UTF-8"?><OAI-PMH xmlns="{OAI}" '
                    f'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="{OAI} {OAI}OAI-PMH.xsd">'
                    f'<responseDate>{stamp}</responseDate><request verb="ListRecords" metadataPrefix="oai_dc">'
                    f'https://{FOUNDATION}/oai</request><ListRecords>{"".join(records)}</ListRecords></OAI-PMH>')


def prepare(site):
    feed = site / "sitemaps/oai_dc.xml"
    if site.name == FOUNDATION:
        feed.parent.mkdir(exist_ok=True)
        build_foundation(site, feed)
    rows = []
    for item in ET.parse(feed).findall("./{*}ListRecords/{*}record"):
        header = item.find("{*}header")
        key = header.findtext("{*}identifier").strip()
        date = dt.date.fromisoformat(header.findtext("{*}datestamp")[:10]).isoformat()
        sets = [s.text for s in header.findall("{*}setSpec")]
        if not sets and site.name != "jcrt.org":
            sets = ["articles"]
            if site.name == "journal.thenewpolis.com" and key.rstrip("/").count("/") == 4:
                sets = ["issues"]
        values = []
        for element in item.find("{*}metadata/{*}dc"):
            name = element.tag.removeprefix("{" + DC + "}")
            if not name.isalpha():
                raise ValueError(element.tag)
            value = "".join(element.itertext()).strip()
            if value:
                values.append(f"<dc:{name}>{escape(value)}</dc:{name}>")
        if not key or not values:
            raise ValueError("Empty OAI record")
        rows.append([key, date, sets, "".join(values)])
    rows.sort(key=lambda row: (row[1], row[0]))
    if not rows or len({row[0] for row in rows}) != len(rows):
        raise ValueError("Empty or duplicate repository identifiers")
    content = json.dumps(rows, ensure_ascii=False, separators=(",", ":"))
    version = sha256(content.encode()).hexdigest()[:20]
    index = feed.with_name("oai-index.json")
    index.write_text('{"version":"' + version + '","records":' + content + '}')
    if index.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("Harvest index exceeds the Worker read limit")
    print(site.name, len(rows), version, index.stat().st_size)


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        prepare(Path(arg))
