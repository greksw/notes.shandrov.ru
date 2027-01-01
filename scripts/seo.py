"""Run after Astro. Check generated pages and keep both sitemap entry points."""
from datetime import date
from html.parser import HTMLParser
import json
import struct
import subprocess
from pathlib import Path
from urllib.parse import urljoin, urlsplit
import xml.etree.ElementTree as ET

ROOT = Path("dist")
ORIGIN = "https://" + json.loads(Path("package.json").read_text())["name"]
NS = "http://www.sitemaps.org/schemas/sitemap/0.9"
ET.register_namespace("", NS)


def require(condition, detail):
    if not condition:
        raise SystemExit(f"SEO check failed: {detail}")


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.canonical = []
        self.languages = {}
        self.links = []
        self.meta = {}
        self.titles = []
        self.ld = []
        self.heading = ""
        self.capture = None
        self.h1 = 0
        self.lang = ""
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        href = a.get("href", "")
        if tag == "title":
            self.titles.append("")
            self.capture = tag
        elif tag == "script" and a.get("type") == "application/ld+json":
            self.ld.append("")
            self.capture = tag
        elif tag == "html":
            self.lang = a.get("lang")
        elif tag == "h1":
            self.h1 += 1
            self.capture = tag
        elif tag == "a" and href:
            self.links.append(href)
        elif tag == "meta":
            self.meta[a.get("name") or a.get("property")] = a.get("content", "")
        elif tag == "link":
            if a.get("rel") == "canonical":
                self.canonical.append(href)
            if a.get("rel") == "alternate" and a.get("hreflang"):
                lang = a["hreflang"]
                require(lang not in self.languages, f"duplicate {lang}: {href}")
                self.languages[lang] = href


    def handle_data(self, data):
        if self.capture == "title":
            self.titles[-1] += data
        elif self.capture == "script":
            self.ld[-1] += data
        elif self.capture == "h1":
            self.heading += data

    def handle_endtag(self, tag):
        if tag == self.capture:
            self.capture = None


def validate_meta(page, url):
    m = page.meta
    require(len(page.titles) == 1 and page.titles[0].strip(), f"title {url}")
    title = page.titles[0]
    require(page.lang in {"en", "ru"} and set(page.languages) in ({page.lang}, {"ru", "en", "x-default"}),
            f"language alternates {url}")
    for prefix in ("og", "twitter"):
        require(m.get(prefix + ":title") == title and
                m.get(prefix + ":description") == m["description"], f"{prefix} text {url}")
        require(m.get(prefix + ":image:alt"), f"{prefix} alt {url}")
    image = m.get("og:image", "")
    require(image.startswith(ORIGIN + "/") and m.get("twitter:image") == image
            and m.get("twitter:card") == "summary_large_image", f"social image {url}")
    require(m.get("og:url") == url and m.get("og:image:type") == "image/png"
            and m.get("og:image:width") == "1200" and m.get("og:image:height") == "630",
            f"Open Graph {url}")
    require(len(page.ld) == 1, f"JSON-LD count {url}")
    schema = json.loads(page.ld[0])
    require(schema.get("@context") == "https://schema.org", f"schema context {url}")
    graph = schema["@graph"]
    matching = [n for n in graph if n.get("url") == url and n.get("inLanguage") == page.lang]
    require(len(matching) == 1, f"localized entity {url}")
    entity = matching[0]
    require(entity.get("image") == image and entity.get("description") == m["description"],
            f"schema metadata {url}")
    return entity, graph


def check_png(path):
    with path.open("rb") as stream:
        head = stream.read(24)
    require(head[:8] == b"\x89PNG\r\n\x1a\n" and head[16:24] == struct.pack(">II", 1200, 630),
            f"PNG dimensions {path}")


def check_notes(pages):
    covers = []
    for url, page in pages.items():
        entity, graph = validate_meta(page, url)
        article = page.meta.get("og:type") == "article"
        if article:
            require(entity["@type"] == "TechArticle" and entity["author"]["name"]
                    and entity["headline"] == page.heading.strip()
                    and entity["mainEntityOfPage"] == url, f"article {url}")
            require(entity["datePublished"] == page.meta["article:published_time"]
                    and entity["dateModified"] == page.meta["article:modified_time"]
                    and entity["datePublished"] <= entity["dateModified"], f"dates {url}")
            crumbs = next(n for n in graph if n["@type"] == "BreadcrumbList")["itemListElement"]
            require(len(crumbs) >= 2 and crumbs[-1]["item"] == url, f"breadcrumbs {url}")
            for pos, crumb in enumerate(crumbs, 1):
                require(crumb["position"] == pos and crumb["item"] in pages and crumb["name"],
                        f"breadcrumb {url}")
        else:
            require(entity["@type"] in {"WebPage", "WebSite"}, f"page type {url}")
        image = "/social" + urlsplit(url).path + "cover.png"
        require(page.meta["og:image"] == ORIGIN + image and ".." not in image.split("/"),
                f"cover path {url}")
        covers.append(dict(file=str(ROOT / image[1:]), title=page.titles[0],
                           lang=page.lang, article=article))
    for lang, prefix in (("en", "/"), ("ru", "/ru/")):
        articles = {u for u, p in pages.items()
                    if p.lang == lang and p.meta["og:type"] == "article"}
        catalog = ORIGIN + prefix + "notes/"
        listed = {urljoin(catalog, href) for href in pages[catalog].links}
        require(articles and not articles - listed, f"catalog {lang}: {articles - listed}")
        items = ET.parse(ROOT / prefix[1:] / "rss.xml").findall("channel/item")
        feed = [item.findtext("link") for item in items]
        require(set(feed) == articles and len(feed) == len(articles), f"RSS {lang}: {set(feed) ^ articles}")
        print(f"{lang}: {len(articles)} articles in catalog, RSS and sitemap")
    subprocess.run(["node", "scripts/covers.mjs"], input=json.dumps(covers), text=True, check=True)
    for card in covers:
        check_png(Path(card["file"]))


def main():
    index = ET.parse(ROOT / "sitemap-index.xml")
    children = [e.text for e in index.findall("{*}sitemap/{*}loc")]
    require(children == [ORIGIN + "/sitemap-0.xml"], "review sitemap split before publishing")
    tree = ET.parse(ROOT / "sitemap-0.xml")
    pages = {}
    dated = 0
    for item in tree.findall("{*}url"):
        url = item.findtext("{*}loc")
        require(url and url.startswith(ORIGIN + "/") and url.endswith("/") and url not in pages, url)
        path = ROOT / url[len(ORIGIN)+1:] / "index.html"
        require(path.is_file(), f"missing {url}")
        page = pages[url] = Page(path)
        require(page.canonical == [url], f"canonical {url}: {page.canonical}")
        require(page.h1 == 1 and page.meta.get("description"), f"H1 or description {url}")
        for name in ("robots", "googlebot"):
            tokens = page.meta.get(name, "").lower().replace(",", " ").split()
            require(not {"noindex", "none"}.intersection(tokens), f"{name} {url}")
        stamp = page.meta.get("article:modified_time")
        if page.meta.get("og:type") == "article":
            require(stamp, f"missing update date {url}")
        if stamp:
            value = date.fromisoformat(stamp[:10]).isoformat()
            last = item.find("{*}lastmod")
            if last is None:
                last = ET.SubElement(item, f"{{{NS}}}lastmod")
            last.text = value
            dated += 1

    expected = {ORIGIN + "/" + p.relative_to(ROOT).as_posix()[:-len("index.html")]
                for p in ROOT.rglob("index.html") if p.parent != ROOT / "404"}
    require(pages and expected == set(pages), f"sitemap delta {expected ^ set(pages)}")
    require("noindex" in Page(ROOT / "404.html").meta.get("robots", ""), "404.html")
    broken = set()
    for url, page in pages.items():
        langs = page.languages
        require(langs.get(page.lang) == url, f"self hreflang {url}")
        if ORIGIN == "https://notes.shandrov.ru":
            path = urlsplit(url).path
            peer = ORIGIN + (path[3:] if path.startswith("/ru/") else "/ru" + path)
            if peer in pages:
                require(peer in langs.values(), f"missing translation {url} -> {peer}")
        for lang, target in langs.items():
            require(target in pages, f"{url} -> {target}")
            other = pages[target]
            require(lang == "x-default" or lang == other.lang, f"{lang}: {target}")
            require(langs == other.languages, f"asymmetric translations {url} / {target}")
        for href in page.links:
            dest = urlsplit(urljoin(url, href))
            if dest.netloc != urlsplit(ORIGIN).netloc:
                continue
            path = dest.path
            if path.endswith("/") and ORIGIN + path not in pages:
                broken.add((url, path))
    for source, path in sorted(broken):
        print(f"Review internal link: {source} -> {path}")
    require(not broken, "broken internal page links")
    for key, values in (("title", [p.titles[0] for p in pages.values()]),
                        ("description", [p.meta["description"] for p in pages.values()])):
        require(len(set(values)) == len(values), f"duplicate {key}")
    require("Sitemap: " + ORIGIN + "/sitemap.xml" in (ROOT / "robots.txt").read_text().splitlines(),
            "robots sitemap")
    check_notes(pages)
    tree.write(ROOT / "sitemap-0.xml", encoding="utf-8", xml_declaration=True)
    (ROOT / "sitemap.xml").write_bytes((ROOT / "sitemap-0.xml").read_bytes())
    print(f"SEO OK: {len(pages)} URLs, {dated} lastmod, {len(broken)} links to review")


if __name__ == "__main__":
    from publication_guard import check
    main()
    check(ROOT)
