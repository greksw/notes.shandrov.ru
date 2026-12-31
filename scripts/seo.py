"""Run after Astro. Check generated pages and keep both sitemap entry points."""
from datetime import date
from html.parser import HTMLParser
import json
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
        self.h1 = 0
        self.lang = ""
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        href = a.get("href", "")
        if tag == "html":
            self.lang = a.get("lang")
        elif tag == "h1":
            self.h1 += 1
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
    tree.write(ROOT / "sitemap-0.xml", encoding="utf-8", xml_declaration=True)
    (ROOT / "sitemap.xml").write_bytes((ROOT / "sitemap-0.xml").read_bytes())
    print(f"SEO OK: {len(pages)} URLs, {dated} lastmod, {len(broken)} links to review")


if __name__ == "__main__":
    main()
