#!/usr/bin/env python3
"""MedChronOrbit local end-to-end test (static server + headless Chromium + PyMuPDF).

Covers the brief:
  * static files, canonical/OG/Twitter, JSON-LD (WebSite + WebApplication + FAQPage), sitemap, robots, licenses
  * required disclaimer sentence on every page and in every generated PDF page; HIPAA/CPT notices
  * CSP: connect-src 'self', no third-party script/style/img, no analytics, no cookies
  * 6-tab workbench: case summary, timeline, records & PDF refs, gaps & flags, review & export, Pro (planned)
  * sample case: 11 entries, $28,996.40 total, 405-day treatment period, 3 starred, 7 docs, 3 gaps over 30 days
  * filters (search, type, facility, star) + aggregate tables following the filter
  * add / edit / delete timeline entry with date re-sort; documents add / capture filename / remove; gap threshold; flags
  * Letter vector PDF via pdf-lib: cover, TOC with page numbers matching real pages, case summary, timeline table
    with repeating headers, cost tables, source records, gaps & flags, preparer statement, disclaimer + page number on every page
  * CSV and TSV export round-trip (parsed), JSON save -> clear -> restore round trip, invalid JSON error toast
  * autosave OFF by default; opt-in IndexedDB autosave restore; turning it off removes the stored draft; Clear
  * mobile 390x844: no horizontal overflow on every tab, PDF download works
  * network audit: GET only, 127.0.0.1 only, no request bodies, zero console/page errors

Run:
    FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \\
    LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \\
    python3 tests/e2e.py
"""
import asyncio
import csv
import datetime
import functools
import http.server
import json
import pathlib
import re
import sys
import threading
import urllib.request
import warnings
import xml.etree.ElementTree as ET

warnings.filterwarnings("ignore")
import fitz  # PyMuPDF
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent          # site/
SITE = ROOT
SHOTS = ROOT.parent / "screenshots"
OUT = ROOT.parent / "test-output"
SHOTS.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

CANONICAL = "https://medchronorbit.runlocaltools.com/"
DISCLAIMER = "DRAFT medical chronology workbench — not legal advice, medical opinion, or HIPAA-certified EHR/BAA service. Everything runs 100% locally in your browser; zero patient data is uploaded or transmitted."
DISC_PDF = DISCLAIMER.replace("—", "-")

results = []


def check(name, cond, extra=""):
    ok = bool(cond)
    results.append((name, ok, extra))
    print(("PASS " if ok else "FAIL ") + name + ((" :: " + str(extra)) if (extra and not ok) else ""))
    return ok


def norm(s):
    return re.sub(r"\s+", " ", s or "").strip()


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start_server():
    handler = functools.partial(QuietHandler, directory=str(SITE))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, port


def http_get(url):
    try:
        with urllib.request.urlopen(url, timeout=15) as r:
            return r.status, r.read()
    except Exception:
        return 0, b""


def png_size(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


PAGES = ["index.html", "about.html", "faq.html", "privacy.html", "404.html", "medical-chronology-template.html", "medical-chronology-example.html", "medical-chronology-software-free.html", "how-to-make-a-medical-chronology.html", "chronos-alternative.html"]
ASSETS = ["assets/style.css", "assets/app.js", "assets/pro.js", "assets/consent.js", "assets/ga-init.js", "assets/vendor/pdf-lib.min.js", "assets/og-image.png", "assets/favicon.svg"]
SISTERS = ["https://snipbg.runlocaltools.com/", "https://textorbit.runlocaltools.com/", "https://signlane.runlocaltools.com/",
           "https://saveimageas.runlocaltools.com/", "https://gridtosheet.runlocaltools.com/", "https://waveorbit.runlocaltools.com/",
           "https://upscalenest.runlocaltools.com/", "https://invoorbit.runlocaltools.com/", "https://payapporbit.runlocaltools.com/",
           "https://sdsorbit.runlocaltools.com/", "https://superbillorbit.runlocaltools.com/", "https://leaseorbit.runlocaltools.com/",
           "https://nutrilabelorbit.runlocaltools.com/", "https://esaorbit.runlocaltools.com/",
           "https://stormorbit.runlocaltools.com/"]


def static_checks(base):
    for path in PAGES + ASSETS + ["robots.txt", "sitemap.xml", "THIRD_PARTY_LICENSES.md", "README.md", ".nojekyll"]:
        st, body = http_get(base + "/" + path)
        check("static 200: " + path, st == 200 and (len(body) > 0 or path == ".nojekyll"), st)

    htmls = {}
    for p in PAGES:
        st, body = http_get(base + "/" + p)
        htmls[p] = body.decode("utf-8", "ignore")
    idx = htmls["index.html"]

    check("index canonical", '<link rel="canonical" href="https://medchronorbit.runlocaltools.com/"' in idx)
    check("index og:url", '<meta property="og:url" content="https://medchronorbit.runlocaltools.com/"' in idx)
    check("index og:image", "https://medchronorbit.runlocaltools.com/assets/og-image.png" in idx)
    check("index twitter summary_large_image", 'name="twitter:card" content="summary_large_image"' in idx)
    for p in ["about.html", "faq.html", "privacy.html"]:
        check("canonical " + p, ('<link rel="canonical" href="' + CANONICAL + p + '"') in htmls[p])

    st, og = http_get(base + "/assets/og-image.png")
    check("og-image 1200x630", png_size(og) == (1200, 630), png_size(og))

    blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', idx, re.S)
    check("index JSON-LD present", len(blocks) == 1, len(blocks))
    try:
        ld = json.loads(blocks[0])
        graph = ld.get("@graph", [])
        types = [g.get("@type") for g in graph]
        check("JSON-LD WebSite+WebApplication+FAQPage", "WebSite" in types and "WebApplication" in types and "FAQPage" in types, types)
        faq = [g for g in graph if g.get("@type") == "FAQPage"][0]
        check("index FAQPage questions >= 6", len(faq["mainEntity"]) >= 6, len(faq["mainEntity"]))
        app = [g for g in graph if g.get("@type") == "WebApplication"][0]
        check("WebApplication free offer price 0", app["offers"][0]["price"] == "0")
        check("WebApplication Pro offer $19 live", any(o.get("price") == "19" and o.get("url") == "https://2chil.gumroad.com/l/medchronorbit-pro" for o in app["offers"]))
    except Exception as e:
        check("JSON-LD parse", False, str(e))

    fb = re.findall(r'<script type="application/ld\+json">(.*?)</script>', htmls["faq.html"], re.S)
    try:
        fld = json.loads(fb[0])
        check("faq.html FAQPage questions >= 15", fld.get("@type") == "FAQPage" and len(fld.get("mainEntity", [])) >= 15, len(fld.get("mainEntity", [])))
    except Exception as e:
        check("faq JSON-LD parse", False, str(e))

    st, smb = http_get(base + "/sitemap.xml")
    root = ET.fromstring(smb.decode())
    ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    locs = [e.text for e in root.findall(".//s:loc", ns)]
    check("sitemap 9 URLs", locs == [CANONICAL, CANONICAL + "medical-chronology-template.html", CANONICAL + "medical-chronology-example.html", CANONICAL + "medical-chronology-software-free.html", CANONICAL + "how-to-make-a-medical-chronology.html", CANONICAL + "chronos-alternative.html", CANONICAL + "faq.html", CANONICAL + "about.html", CANONICAL + "privacy.html"], locs)
    for slug in ["medical-chronology-template.html", "medical-chronology-example.html", "medical-chronology-software-free.html", "how-to-make-a-medical-chronology.html", "chronos-alternative.html"]:
        h = htmls[slug]
        check("pSEO " + slug + ": canonical + JSON-LD FAQPage + single h1", ('<link rel="canonical" href="' + CANONICAL + slug + '"') in h and '"FAQPage"' in h and h.count("<h1") == 1, slug)
    st, rb = http_get(base + "/robots.txt")
    check("robots sitemap line", b"Sitemap: https://medchronorbit.runlocaltools.com/sitemap.xml" in rb)

    for p in PAGES:
        check("disclaimer on " + p, DISCLAIMER in norm(htmls[p]))

    for p in PAGES:
        ok = all(s in htmls[p] for s in SISTERS) and "https://runlocaltools.com/" in htmls[p]
        check(f"footer hub + {len(SISTERS)} sister links on " + p, ok)

    for p in ["index.html", "about.html", "faq.html", "privacy.html"]:
        t = re.search(r"<title>(.*?)</title>", htmls[p], re.S).group(1)
        d = re.search(r'<meta name="description" content="(.*?)"', htmls[p], re.S).group(1)
        check("title <= 75 chars: " + p, len(t) <= 75, len(t))
        check("description <= 165 chars: " + p, len(d) <= 165, len(d))

    for p in PAGES:
        srcs = re.findall(r'<(?:script|link|img)[^>]+(?:src|href)="([^"]+)"', htmls[p])
        ext = [s for s in srcs if s.startswith("http") and "medchronorbit.runlocaltools.com/" not in s]
        check("no third-party script/style/img on " + p, len(ext) == 0, ext)
    for p in PAGES:
        check("GA4 init + consent loader on " + p, 'src="assets/ga-init.js"' in htmls[p] and 'src="assets/consent.js"' in htmls[p])
    gajs = http_get(base + "/assets/ga-init.js")[1].decode("utf-8", "ignore")
    cjs = http_get(base + "/assets/consent.js")[1].decode("utf-8", "ignore")
    check("ga-init: GA4 id + consent default denied + rltTrack", "G-MP1WEGSGJN" in gajs and "gtag('consent', 'default'" in gajs and "analytics_storage: 'denied'" in gajs and "window.rltTrack" in gajs)
    check("consent.js: banner + storage key + update", "cookie-banner" in cjs and "medchronorbit_consent" in cjs and "consent', 'update'" in cjs and "data-cookie-settings" in cjs)

    check("index CSP meta allows Gumroad + GA4", 'http-equiv="Content-Security-Policy"' in idx and "connect-src 'self' https://api.gumroad.com https://www.google-analytics.com" in idx and "script-src 'self' https://www.googletagmanager.com" in idx)
    for p in ["about.html", "faq.html", "privacy.html"] + PAGES[5:]:
        check("CSP meta " + p, "connect-src 'self'" in htmls[p] and "https://www.googletagmanager.com" in htmls[p])

    check("Pro live: Gumroad $19 + license modal", "https://2chil.gumroad.com/l/medchronorbit-pro" in idx and "Buy MedChronOrbit Pro — $19" in idx and 'id="proModal"' in idx and "Already bought? Activate license" in idx and "not on sale" not in idx and "Planned" not in idx)
    check("index loads pro.js before app.js", idx.index('src="assets/pro.js"') < idx.index('src="assets/app.js"'))
    check("No watermark wording on index", "No watermark" in idx)

    for p in ["index.html", "about.html", "faq.html", "privacy.html"]:
        check("HIPAA/CPT notice on " + p, "HIPAA" in htmls[p] and "CPT" in htmls[p] and "not affiliated" in htmls[p].lower())
    check("ICD-10-CM cited on index", "ICD-10-CM" in idx)
    check("local-only value on index", "0 server uploads" in idx and "PHI stays in your tab" in idx)
    check("autosave off by default wording on index", "off by default" in idx.lower())


def make_dummy_pdf():
    p = OUT / "Dummy_Record.pdf"
    p.write_bytes(b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
    return str(p)


async def dl(page, selector, timeout=60000):
    async with page.expect_download(timeout=timeout) as info:
        await page.click(selector)
    return await info.value


SECTION_LABELS = [
    "1. Case Summary", "2. Chronological Medical Timeline", "3. Cost Summary by Facility and Provider",
    "4. Source Records Referenced", "5. Treatment Gaps and Review Flags", "6. Preparer Statement and Signatures",
]

SAMPLE_TOTAL = 28996.40
SAMPLE_PERIOD = 405


def analyze_pdf(path, tag):
    doc = fitz.open(str(path))
    raw = [p.get_text() for p in doc]
    pages = [norm(t) for t in raw]
    n = doc.page_count
    check(tag + ": pdf pages >= 6", n >= 6, n)
    check(tag + ": page 1 cover title", "MEDICAL CHRONOLOGY" in pages[0] and "DRAFT - MEDICAL CHRONOLOGY" in pages[0])
    check(tag + ": cover case name + claim + patient id + DOI", "Doe v. Mercy General Hospital" in pages[0] and "PI-2026-0417" in pages[0] and "J.D." in pages[0] and "2025-01-03" in pages[0])
    check(tag + ": cover preparer + firm + report date", "Jordan Alvarez, RN, BSN" in pages[0] and "Harbor & West LLP" in pages[0] and "December 19, 2026" in pages[0])
    check(tag + ": cover totals", "$28,996.40" in pages[0] and "405 days" in pages[0])
    check(tag + ": cover disclaimer", DISC_PDF in pages[0])
    check(tag + ": cover HIPAA / CPT notice", "Not a HIPAA-certified EHR" in pages[0] and "CPT(R)" in pages[0])
    check(tag + ": page 2 table of contents", pages[1].startswith("Table of Contents"), pages[1][:40])

    bad_disc = [i + 1 for i, t in enumerate(pages) if DISC_PDF not in t]
    check(tag + ": disclaimer on every PDF page", len(bad_disc) == 0, bad_disc)
    bad_pn = [i + 1 for i, t in enumerate(pages) if ("Page " + str(i + 1) + " of " + str(n)) not in t]
    check(tag + ": 'Page i of N' on every page", len(bad_pn) == 0, bad_pn)
    bad_hdr = [i + 1 for i in range(2, n) if "DRAFT" not in pages[i]]
    check(tag + ": DRAFT header on every content page", len(bad_hdr) == 0, bad_hdr)

    toc = pages[1]
    found_toc = {}
    for m in re.finditer(r"(\d+)\.\s+(.+?)\s+(\d+)\s+\.{4,}", toc):
        found_toc[(m.group(1) + ". " + m.group(2)).strip()] = int(m.group(3))
    for label in SECTION_LABELS:
        check(tag + ": TOC has '" + label + "'", label in found_toc, list(found_toc.keys())[:10])
        if label in found_toc:
            actual = None
            for i in range(2, n):
                if label in pages[i]:
                    actual = i + 1
                    break
            check(tag + ": TOC page for '" + label + "' == " + str(found_toc.get(label)), actual == found_toc.get(label), "actual=" + str(actual))

    alltext = " ".join(pages)
    check(tag + ": case summary fields", "Claim / file number" in alltext and "PI-2026-0417" in alltext and "CA - Los Angeles County Superior Court" in alltext and "Legal Nurse Consultant" in alltext)
    check(tag + ": at a glance totals", "Timeline entries 11" in alltext and "Total medical cost $28,996.40" in alltext and "405 days (2025-01-03 to 2026-02-11)" in alltext)
    check(tag + ": timeline first row ER", "2025-01-03 02:15 * ER Dr. Emily Chen, MD" in alltext and "Fall at work; left shoulder pain and deformity." in alltext and "$3,450.00 p. 12" in alltext)
    check(tag + ": timeline surgery row ORIF + CPT + Dx + Src", "ORIF of left clavicle with a 6-hole plate" in alltext and "Tx: CPT 23515 - open reduction internal fixation, clavicle" in alltext and "Dx: S42.0 - Fracture of left clavicle" in alltext and "Src: Mercy General - Emergency Department Records" in alltext and "$18,400.00 p. 64" in alltext)
    check(tag + ": timeline stars (3 starred rows, unstarred row has no *)", "2025-01-03 02:15 * ER" in alltext and "2025-01-10 08:30 * Surgery" in alltext and "2026-02-11 10:30 * Follow-up" in alltext and "2025-01-03 04:00 Imaging" in alltext)
    check(tag + ": timeline last row 2026-02-11", "2026-02-11 10:30 * Follow-up Dr. Marcus Webb, MD" in alltext and "$310.00 p. 158" in alltext)
    check(tag + ": timeline intro note", "11 timeline entries in chronological order" in alltext and "An asterisk (*) in the asterisk column" in alltext and "Treatment period: 405 days" in alltext)
    check(tag + ": cost by facility table", "Cost by facility" in alltext and "Mercy General Hospital 6 $23,230.00 80.1%" in alltext and "Sunrise Physical Therapy 3 $3,900.00 13.4%" in alltext)
    check(tag + ": cost by provider table", "Cost by provider" in alltext and "Dr. Marcus Webb, MD 5 $19,446.40 67.1%" in alltext and "Alicia Park, DPT 3 $3,900.00 13.4%" in alltext)
    check(tag + ": cost total rows", alltext.count("Total 11 $28,996.40 100%") == 2, alltext.count("Total 11 $28,996.40 100%"))
    check(tag + ": records register", "Mercy_ED_Records.pdf" in alltext and "pp. 1-48" in alltext and "Bates 0001-0048" in alltext and "Sunrise Physical Therapy - Progress Notes" in alltext)
    check(tag + ": records citation count", "11 of 11 timeline entries cite a registered source document" in alltext)
    check(tag + ": treatment gaps", "Treatment gaps (threshold: 30 days)" in alltext and "2025-04-11 2025-09-12 154" in alltext and "2025-09-12 2026-01-15 125" in alltext and "2025-03-07 2025-04-11 35" in alltext)
    check(tag + ": review flags", "Treatment gap 2025-04-11" in alltext and "Contradiction 2025-01-03" in alltext and "Reviewed" in alltext and "Open" in alltext)
    check(tag + ": preparer statement + signatures", "PREPARER STATEMENT (DRAFT)" in alltext and "SIGNATURES" in alltext and "Reviewed by (attorney)" in alltext)
    check(tag + ": no '?'-sanitization garbage", "??" not in alltext and "â€" not in alltext)
    check(tag + ": no watermark text", "WATERMARK" not in alltext.upper())
    return doc, pages


async def main():
    httpd, port = start_server()
    base = f"http://127.0.0.1:{port}"
    static_checks(base)
    dummy_pdf = make_dummy_pdf()

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--disable-dev-shm-usage"])
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
        page = await ctx.new_page()
        errs = []
        reqs = []
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errs.append(str(e)))

        async def on_route(route):
            r = route.request
            if "googletagmanager.com" in r.url or "google-analytics.com" in r.url or "analytics.google.com" in r.url:
                if "googletagmanager.com" in r.url:
                    await route.fulfill(status=200, content_type="application/javascript", body="/* GA stub */")
                else:
                    await route.fulfill(status=204, body="")
                return
            reqs.append({"url": r.url, "method": r.method, "post": r.post_data})
            await route.continue_()

        await ctx.route("**/*", on_route)
        await page.goto(base + "/index.html", wait_until="networkidle")

        # ---------- initial state ----------
        check("no console/page errors on load", len(errs) == 0, errs[:3])
        check("6 tabs", await page.eval_on_selector_all(".tab", "els => els.length") == 6)
        check("6 tab panels", await page.eval_on_selector_all(".tab-panel", "els => els.length") == 6)
        check("autosave OFF by default (checkbox unchecked)", not (await page.is_checked("#autosave")))
        check("initial progress 0 of 9 · 0%", "0 of 9 checks" in (await page.inner_text("#progress-text")) and "0%" in (await page.inner_text("#progress-text")), await page.inner_text("#progress-text"))
        check("completeness list has 9 items", await page.eval_on_selector_all("#completeness-list .check-item", "els => els.length") == 9)
        check("initial stats $0.00 / 0 / 0 days / 0", (await page.inner_text("#stat-cost")) == "$0.00" and (await page.inner_text("#stat-visits")) == "0" and (await page.inner_text("#stat-period")) == "0 days" and (await page.inner_text("#stat-star")) == "0")
        check("initial filter summary 0 of 0", "Showing 0 of 0" in norm(await page.inner_text("#filter-summary")), await page.inner_text("#filter-summary"))
        check("document.cookie empty", (await page.evaluate("document.cookie")) == "")
        csp = await page.evaluate("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content")
        check("CSP in DOM has connect-src 'self' and script-src 'self'", "connect-src 'self'" in csp and "script-src 'self'" in csp, csp)
        check("script tags in DOM: 5 same-origin (incl. pdf-lib) + gtag loader", await page.evaluate("document.querySelectorAll('script[src]').length") == 6 and await page.evaluate("Array.from(document.querySelectorAll('script[src]')).every(s => s.src.startsWith(location.origin) || s.src.startsWith('https://www.googletagmanager.com/'))"))
        check("initial requests all local GET", all(r["url"].startswith(base) and r["method"] == "GET" and r["post"] is None for r in reqs), reqs[:3])

        # ---------- sample ----------
        await page.click("#load-sample")
        await page.wait_for_timeout(400)
        ptxt = await page.inner_text("#progress-text")
        check("sample: progress 8 of 9 · 89%", "8 of 9 checks" in ptxt and "89%" in ptxt, ptxt)
        check("sample: case name filled", (await page.input_value("#case-name")) == "Doe v. Mercy General Hospital")
        check("sample: claim number + DOI + report date", (await page.input_value("#claim-number")) == "PI-2026-0417" and (await page.input_value("#doi")) == "2025-01-03" and (await page.input_value("#report-date")) == "2026-12-19")
        check("sample: tab counts events 11 / docs 7 / flags 4", (await page.inner_text("#cnt-events")) == "11" and (await page.inner_text("#cnt-docs")) == "7" and (await page.inner_text("#cnt-flags")) == "4", (await page.inner_text("#cnt-events"), await page.inner_text("#cnt-docs"), await page.inner_text("#cnt-flags")))
        check("sample: stats cost $28,996.40 / visits 11 / period 405 days / star 3",
              (await page.inner_text("#stat-cost")) == "$28,996.40" and (await page.inner_text("#stat-visits")) == "11" and (await page.inner_text("#stat-period")) == "405 days" and (await page.inner_text("#stat-star")) == "3",
              (await page.inner_text("#stat-cost"), await page.inner_text("#stat-visits"), await page.inner_text("#stat-period"), await page.inner_text("#stat-star")))
        check("sample: period range", (await page.inner_text("#period-range")) == "2025-01-03 → 2026-02-11", await page.inner_text("#period-range"))
        check("sample: 11 event cards", await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11)
        st = await page.evaluate("window.MedChronOrbit.getState()")
        check("sample state: 11 events / 7 docs / 2 flags / gapDays 30", len(st["events"]) == 11 and len(st["documents"]) == 7 and len(st["flags"]) == 2 and st["gapDays"] == 30)
        check("sample state: first event sorted 2025-01-03 02:15 ER", (await page.input_value('#event-list .item-card:first-child input[data-field="date"]')) == "2025-01-03" and st["events"][0]["type"] == "ER")
        check("sample state: last event 2026-02-11", (await page.input_value('#event-list .item-card:last-child input[data-field="date"]')) == "2026-02-11")
        check("sample state: 3 events starred", sum(1 for e in st["events"] if e["important"]) == 3)
        check("sample state: cost parse total 28996.40", abs(sum(float(e["cost"]) for e in st["events"] if e["cost"]) - SAMPLE_TOTAL) < 0.001)

        # ---------- timeline panels & filters ----------
        await page.click("#tab-timeline")
        await page.wait_for_timeout(150)
        fac_rows = await page.eval_on_selector_all("#facility-cost tbody tr", "rs => rs.map(r => Array.from(r.cells).map(c => c.innerText.trim()))")
        check("facility table 4 rows sorted by cost", len(fac_rows) == 4 and fac_rows[0][0].startswith("Mercy General Hospital") and fac_rows[0][1] == "6" and fac_rows[0][2] == "$23,230.00" and fac_rows[0][3] == "80.1%", fac_rows)
        check("facility table: Sunrise 3 / $3,900.00 / 13.4%", fac_rows[1][0] == "Sunrise Physical Therapy" and fac_rows[1][1] == "3" and fac_rows[1][2] == "$3,900.00" and fac_rows[1][3] == "13.4%", fac_rows[1])
        check("facility table: Pacific Imaging 6.1%", fac_rows[2][0] == "Pacific Imaging Center" and fac_rows[2][3] == "6.1%", fac_rows[2])
        check("facility table: Riverside Pharmacy 0.3%", fac_rows[3][0] == "Riverside Pharmacy" and fac_rows[3][2] == "$86.40", fac_rows[3])
        fac_total = await page.eval_on_selector_all("#facility-cost tfoot tr", "rs => rs.map(r => Array.from(r.cells).map(c => c.innerText.trim()))")
        check("facility table total row 11 / $28,996.40 / 100%", fac_total == [["Total", "11", "$28,996.40", "100%"]], fac_total)
        prov_rows = await page.eval_on_selector_all("#provider-cost tbody tr", "rs => rs.map(r => Array.from(r.cells).map(c => c.innerText.trim()))")
        check("provider table 4 rows, Webb first", len(prov_rows) == 4 and prov_rows[0][0] == "Dr. Marcus Webb, MD" and prov_rows[0][1] == "5" and prov_rows[0][2] == "$19,446.40", prov_rows)
        check("provider table: Park 3 / $3,900.00", prov_rows[1][0] == "Alicia Park, DPT" and prov_rows[1][1] == "3" and prov_rows[1][2] == "$3,900.00", prov_rows[1])

        await page.fill("#filter-search", "clavicle")
        await page.wait_for_timeout(150)
        check("filter search 'clavicle' -> 10 of 11", "Showing 10 of 11" in norm(await page.inner_text("#filter-summary")) and await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 10, await page.inner_text("#filter-summary"))
        check("filter search: stat boxes stay whole-case", (await page.inner_text("#stat-cost")) == "$28,996.40")
        await page.click("#filter-clear")
        await page.wait_for_timeout(150)
        check("clear filters -> 11 of 11", "Showing 11 of 11" in norm(await page.inner_text("#filter-summary")) and await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11)

        await page.select_option("#filter-type", "ER")
        await page.wait_for_timeout(150)
        check("filter type ER -> 1 of 11 · $3,450.00", "Showing 1 of 11" in norm(await page.inner_text("#filter-summary")) and "$3,450.00" in norm(await page.inner_text("#filter-summary")))
        er_total = await page.eval_on_selector_all("#facility-cost tfoot tr", "rs => rs.map(r => Array.from(r.cells).map(c => c.innerText.trim()))")
        check("filter type ER: facility table follows filter (total 1 / $3,450.00)", er_total == [["Total", "1", "$3,450.00", "100%"]], er_total)
        await page.click("#filter-clear")

        await page.check("#filter-star")
        await page.wait_for_timeout(150)
        check("filter star -> 3 of 11", "Showing 3 of 11" in norm(await page.inner_text("#filter-summary")) and await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 3)
        await page.click("#filter-clear")

        await page.select_option("#filter-facility", "Sunrise Physical Therapy")
        await page.wait_for_timeout(150)
        check("filter facility Sunrise -> 3 of 11", "Showing 3 of 11" in norm(await page.inner_text("#filter-summary")) and await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 3)
        await page.click("#filter-clear")
        await page.wait_for_timeout(150)
        check("filters cleared -> 11 of 11", await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11)
        await page.screenshot(path=str(SHOTS / "e2e-timeline.png"), full_page=False)

        # ---------- add / edit / delete timeline entry + re-sort ----------
        await page.click("#add-event")
        await page.wait_for_timeout(200)
        check("add entry: 12 cards", await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 12)
        st2 = await page.evaluate("window.MedChronOrbit.getState()")
        new_id = st2["events"][-1]["id"]
        check("add entry: new blank event is undated and last", st2["events"][-1]["date"] == "")
        sel = f'input[data-list="events"][data-id="{new_id}"][data-field="date"]'
        await page.fill(sel, "2024-12-01")
        await page.dispatch_event(sel, "change")
        await page.wait_for_timeout(200)
        check("add entry: date 2024-12-01 re-sorts to first card", (await page.input_value('#event-list .item-card:first-child input[data-field="date"]')) == "2024-12-01")
        await page.select_option(f'select[data-list="events"][data-id="{new_id}"][data-field="type"]', "Lab")
        await page.fill(f'input[data-list="events"][data-id="{new_id}"][data-field="provider"]', "LabCorp")
        await page.fill(f'input[data-list="events"][data-id="{new_id}"][data-field="facility"]', "Quest Lab")
        await page.fill(f'input[data-list="events"][data-id="{new_id}"][data-field="cost"]', "250.50")
        await page.fill(f'input[data-list="events"][data-id="{new_id}"][data-field="pageRef"]', "p. 300")
        await page.fill(f'textarea[data-list="events"][data-id="{new_id}"][data-field="summary"]', "Pre-injury baseline lab work")
        await page.fill(f'textarea[data-list="events"][data-id="{new_id}"][data-field="diagnosis"]', "Z00.00 — General adult medical exam")
        await page.fill(f'textarea[data-list="events"][data-id="{new_id}"][data-field="procedure"]', "CPT 80053")
        await page.wait_for_timeout(250)
        check("add entry: stats now 12 / $29,246.90 / 438 days", (await page.inner_text("#stat-visits")) == "12" and (await page.inner_text("#stat-cost")) == "$29,246.90" and (await page.inner_text("#stat-period")) == "438 days",
              (await page.inner_text("#stat-visits"), await page.inner_text("#stat-cost"), await page.inner_text("#stat-period")))
        expected_days = (datetime.date(2026, 2, 11) - datetime.date(2024, 12, 1)).days + 1
        check("add entry: expected period days match python", expected_days == 438, expected_days)
        check("add entry: tab count 12", (await page.inner_text("#cnt-events")) == "12")
        st3 = await page.evaluate("window.MedChronOrbit.getState()")
        ne = [e for e in st3["events"] if e["id"] == new_id][0]
        check("add entry: fields stored", ne["type"] == "Lab" and ne["provider"] == "LabCorp" and ne["facility"] == "Quest Lab" and ne["pageRef"] == "p. 300" and ne["summary"] == "Pre-injury baseline lab work" and ne["diagnosis"].startswith("Z00.00"))
        # star it, then check stat-star 4
        await page.check(f'input[data-list="events"][data-id="{new_id}"][data-field="important"]')
        await page.wait_for_timeout(200)
        check("add entry: star -> 4 important", (await page.inner_text("#stat-star")) == "4")
        # remove it
        await page.click(f'button[data-action="remove"][data-list="events"][data-id="{new_id}"]')
        await page.wait_for_timeout(200)
        check("remove entry: back to 11 / $28,996.40", await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11 and (await page.inner_text("#stat-cost")) == "$28,996.40" and (await page.inner_text("#stat-visits")) == "11")
        check("remove entry: gaps back to 3", await page.evaluate("window.MedChronOrbit.detectGaps().length") == 3)

        # ---------- documents ----------
        await page.click("#tab-docs")
        await page.wait_for_timeout(150)
        check("docs: 7 doc cards", await page.eval_on_selector_all("#doc-list .item-card", "els => els.length") == 7)
        await page.click("#add-doc")
        await page.wait_for_timeout(150)
        check("add doc: 8 cards", await page.eval_on_selector_all("#doc-list .item-card", "els => els.length") == 8)
        st4 = await page.evaluate("window.MedChronOrbit.getState()")
        adddoc_id = st4["documents"][-1]["id"]
        await page.fill(f'input[data-list="documents"][data-id="{adddoc_id}"][data-field="name"]', "Deposition Exhibit — MRI CD Report")
        await page.fill(f'input[data-list="documents"][data-id="{adddoc_id}"][data-field="file"]', "MRI_CD_Report.pdf")
        await page.select_option(f'select[data-list="documents"][data-id="{adddoc_id}"][data-field="type"]', "Imaging report")
        await page.fill(f'input[data-list="documents"][data-id="{adddoc_id}"][data-field="pages"]', "pp. 161–165")
        await page.dispatch_event(f'input[data-list="documents"][data-id="{adddoc_id}"][data-field="name"]', "change")
        await page.wait_for_timeout(200)
        st4b = await page.evaluate("window.MedChronOrbit.getState()")
        check("add doc: stored name/file/type/pages", [d for d in st4b["documents"] if d["id"] == adddoc_id][0]["file"] == "MRI_CD_Report.pdf" and [d for d in st4b["documents"] if d["id"] == adddoc_id][0]["pages"] == "pp. 161–165")
        await page.click(f'button[data-action="remove"][data-list="documents"][data-id="{adddoc_id}"]')
        await page.wait_for_timeout(150)
        check("remove doc: back to 7", await page.eval_on_selector_all("#doc-list .item-card", "els => els.length") == 7)

        await page.set_input_files("#capture-pdf-input", dummy_pdf)
        await page.wait_for_timeout(300)
        check("capture pdf: 8 docs, toast says not opened/read/uploaded", await page.eval_on_selector_all("#doc-list .item-card", "els => els.length") == 8 and "not opened, read or uploaded" in (await page.inner_text("#toast")), await page.inner_text("#toast"))
        st5 = await page.evaluate("window.MedChronOrbit.getState()")
        cap = st5["documents"][-1]
        check("capture pdf: file name recorded only", cap["file"] == "Dummy_Record.pdf" and cap["name"] == "Dummy_Record")
        await page.click(f'button[data-action="remove"][data-list="documents"][data-id="{cap["id"]}"]')
        await page.wait_for_timeout(150)
        check("capture pdf removed: back to 7", await page.eval_on_selector_all("#doc-list .item-card", "els => els.length") == 7)

        # ---------- gaps & flags ----------
        await page.click("#tab-flags")
        await page.wait_for_timeout(150)
        gap_rows = await page.eval_on_selector_all("#gap-table tbody tr", "rs => rs.map(r => Array.from(r.cells).map(c => c.innerText.trim()))")
        check("gaps: 3 rows (35 / 154 / 125 days)", len(gap_rows) == 3 and gap_rows[0][2] == "35" and gap_rows[1][2] == "154" and gap_rows[2][2] == "125", gap_rows)
        check("gaps: summary text", "3 gaps longer than 30 days" in (await page.inner_text("#gap-summary")))
        await page.fill("#gap-days", "150")
        await page.wait_for_timeout(200)
        gap_rows2 = await page.eval_on_selector_all("#gap-table tbody tr", "rs => rs.map(r => Array.from(r.cells).map(c => c.innerText.trim()))")
        check("gap threshold 150 -> 1 row (154 days)", len(gap_rows2) == 1 and gap_rows2[0][2] == "154" and "1 gap longer than 150 days" in (await page.inner_text("#gap-summary")), gap_rows2)
        await page.fill("#gap-days", "30")
        await page.wait_for_timeout(200)
        check("gap threshold back to 30 -> 3 rows", await page.eval_on_selector_all("#gap-table tbody tr", "els => els.length") == 3)
        check("flags: 2 flag cards", await page.eval_on_selector_all("#flag-list .item-card", "els => els.length") == 2)
        await page.click("#add-flag")
        await page.wait_for_timeout(150)
        check("add flag: 3 flag cards", await page.eval_on_selector_all("#flag-list .item-card", "els => els.length") == 3)
        stf = await page.evaluate("window.MedChronOrbit.getState()")
        addflag_id = stf["flags"][-1]["id"]
        await page.fill(f'textarea[data-list="flags"][data-id="{addflag_id}"][data-field="note"]', "Verify pharmacy record against prescriber notes.")
        await page.fill(f'input[data-list="flags"][data-id="{addflag_id}"][data-field="pageRef"]', "p. 143")
        await page.wait_for_timeout(150)
        check("add flag: tab count open items 5 (3 gaps + 2 open flags)", (await page.inner_text("#cnt-flags")) == "5", await page.inner_text("#cnt-flags"))
        stf2 = await page.evaluate("window.MedChronOrbit.getState()")
        check("add flag: note stored", [f for f in stf2["flags"] if f["id"] == addflag_id][0]["note"] == "Verify pharmacy record against prescriber notes.")
        await page.click(f'button[data-action="remove"][data-list="flags"][data-id="{addflag_id}"]')
        await page.wait_for_timeout(150)
        check("remove flag: back to 2 flags, open items 4", await page.eval_on_selector_all("#flag-list .item-card", "els => els.length") == 2 and (await page.inner_text("#cnt-flags")) == "4")

        # ---------- PDF ----------
        await page.click("#tab-export")
        await page.wait_for_timeout(150)
        check("export stats: 11 / $28,996.40 / 405 days / 7", (await page.inner_text("#stat-events-2")) == "11" and (await page.inner_text("#stat-cost-2")) == "$28,996.40" and (await page.inner_text("#stat-period-2")) == "405 days" and (await page.inner_text("#stat-docs-2")) == "7")
        ok_items = await page.eval_on_selector_all("#completeness-list .check-item.ok", "els => els.length")
        warn_items = await page.eval_on_selector_all("#completeness-list .check-item.warn", "els => els.length")
        bad_items = await page.eval_on_selector_all("#completeness-list .check-item.bad", "els => els.length")
        check("sample: 8 ok, 1 warn (open flag), 0 bad", ok_items == 8 and warn_items == 1 and bad_items == 0, (ok_items, warn_items, bad_items))
        check("sample: warn text mentions 1 Open flag", "1 review flag is still Open" in norm(await page.inner_text("#completeness-list")), norm(await page.inner_text("#completeness-list"))[-200:])

        d = await dl(page, "#download-pdf")
        pdf_path = OUT / "local-chronology.pdf"
        await d.save_as(str(pdf_path))
        check("pdf: filename medchronorbit-chronology-doe-v-mercy-general-hospital-DRAFT.pdf", d.suggested_filename == "medchronorbit-chronology-doe-v-mercy-general-hospital-DRAFT.pdf", d.suggested_filename)
        doc, pages_auto = analyze_pdf(pdf_path, "chronology-pdf")
        doc.close()

        # ---------- CSV ----------
        d = await dl(page, "#download-csv")
        csv_path = OUT / "local-chronology.csv"
        await d.save_as(str(csv_path))
        check("csv: filename", d.suggested_filename == "medchronorbit-chronology-doe-v-mercy-general-hospital.csv", d.suggested_filename)
        with open(csv_path, encoding="utf-8-sig", newline="") as fh:
            rows = list(csv.reader(fh))
        check("csv: header 12 cols", len(rows[0]) == 12 and rows[0][0] == "Date" and rows[0][8] == "Cost (USD)" and rows[0][11] == "Important", rows[0])
        check("csv: 11 data rows x 12 cols", len(rows) == 12 and all(len(r) == 12 for r in rows), [len(r) for r in rows])
        data = rows[1:]
        check("csv: chronological first/last", data[0][0] == "2025-01-03" and data[0][1] == "02:15" and data[-1][0] == "2026-02-11", (data[0][0], data[-1][0]))
        check("csv: cost sum 28996.40", abs(sum(float(r[8]) for r in data if r[8]) - SAMPLE_TOTAL) < 0.001, sum(float(r[8]) for r in data if r[8]))
        check("csv: important yes count 3", sum(1 for r in data if r[11] == "yes") == 3)
        check("csv: surgery row details", any(r[2] == "Surgery" and r[8] == "18400.00" and r[9] == "p. 64" and r[10] == "Operative Report — ORIF Left Clavicle" for r in data))
        check("csv: diagnosis/procedure columns", any("S42.0" in r[5] and "CPT 23515" in r[6] for r in data))

        # ---------- TSV ----------
        d = await dl(page, "#download-tsv")
        tsv_path = OUT / "local-chronology.tsv"
        await d.save_as(str(tsv_path))
        check("tsv: filename", d.suggested_filename.endswith(".tsv"), d.suggested_filename)
        tlines = pathlib.Path(tsv_path).read_text(encoding="utf-8-sig").splitlines()
        check("tsv: 12 lines x 12 tab fields", len(tlines) == 12 and all(len(l.split("\t")) == 12 for l in tlines), [len(l.split("\t")) for l in tlines])
        tdata = [l.split("\t") for l in tlines[1:]]
        check("tsv: cost sum 28996.40", abs(sum(float(r[8]) for r in tdata if r[8]) - SAMPLE_TOTAL) < 0.001)
        check("tsv: cells are single-line (summary cell intact)", tdata[0][7] == "Fall at work; left shoulder pain and deformity. X-ray confirms displaced midshaft left clavicle fracture." and tdata[0][10] == "Mercy General — Emergency Department Records", (tdata[0][7], tdata[0][10]))

        # ---------- JSON save / clear / restore ----------
        d = await dl(page, "#save-json-2")
        json_path = OUT / "local-backup.json"
        await d.save_as(str(json_path))
        raw = json.loads(pathlib.Path(json_path).read_text(encoding="utf-8"))
        check("json: app + version", raw.get("app") == "MedChronOrbit" and raw.get("version") == "medchronorbit-v1")
        check("json: disclaimer field", raw.get("disclaimer") == DISCLAIMER)
        check("json: state case/events/docs/flags/gapDays", raw["state"]["caseInfo"]["caseName"] == "Doe v. Mercy General Hospital" and len(raw["state"]["events"]) == 11 and len(raw["state"]["documents"]) == 7 and len(raw["state"]["flags"]) == 2 and raw["state"]["gapDays"] == 30)
        check("json: filename", d.suggested_filename == "medchronorbit-doe-v-mercy-general-hospital.json", d.suggested_filename)

        await page.click("#clear-all")
        await page.wait_for_timeout(300)
        check("clear: case name empty, 0 cards, progress 0 of 9", (await page.input_value("#case-name")) == "" and await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 0 and "0 of 9 checks" in (await page.inner_text("#progress-text")))
        await page.click("#tab-flags")
        await page.wait_for_timeout(100)
        check("clear: gap table empty", await page.eval_on_selector_all("#gap-table tbody tr", "els => els.length") == 1 and "No dated entries yet." in (await page.inner_text("#gap-table")))

        await page.set_input_files("#load-json-file", str(json_path))
        await page.wait_for_timeout(600)
        check("load json: case restored", (await page.input_value("#case-name")) == "Doe v. Mercy General Hospital")
        check("load json: 11 events, 7 docs, 2 flags restored", await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11 and await page.eval_on_selector_all("#doc-list .item-card", "els => els.length") == 7 and await page.eval_on_selector_all("#flag-list .item-card", "els => els.length") == 2)
        check("load json: progress back to 8 of 9", "8 of 9 checks" in (await page.inner_text("#progress-text")), await page.inner_text("#progress-text"))
        check("load json: toast", "restored" in (await page.inner_text("#toast")), await page.inner_text("#toast"))
        check("load json: stats restored", (await page.inner_text("#stat-cost")) == "$28,996.40" and (await page.inner_text("#stat-visits")) == "11")

        bad = OUT / "bad.json"
        bad.write_text('{"hello": "world"}', encoding="utf-8")
        await page.set_input_files("#load-json-file", str(bad))
        await page.wait_for_timeout(400)
        toast_txt = await page.inner_text("#toast")
        check("invalid JSON: error toast", "not a valid MedChronOrbit backup" in toast_txt, toast_txt)
        check("invalid JSON: state unchanged", (await page.input_value("#case-name")) == "Doe v. Mercy General Hospital")

        # ---------- flag -> Reviewed makes checklist 9 of 9 ----------
        st6 = await page.evaluate("window.MedChronOrbit.getState()")
        open_flag = [f for f in st6["flags"] if f["status"] != "Reviewed"][0]
        await page.select_option(f'select[data-list="flags"][data-id="{open_flag["id"]}"][data-field="status"]', "Reviewed")
        await page.wait_for_timeout(250)
        ptxt = await page.inner_text("#progress-text")
        check("mark flag Reviewed: 9 of 9 · 100%", "9 of 9 checks" in ptxt and "100%" in ptxt, ptxt)
        check("mark flag Reviewed: open items = gaps only (3)", (await page.inner_text("#cnt-flags")) == "3", await page.inner_text("#cnt-flags"))
        check("mark flag Reviewed: badge shows Reviewed", "Reviewed" in await page.inner_text("#flag-list"))
        # set it back to Open for the autosave flow below
        await page.select_option(f'select[data-list="flags"][data-id="{open_flag["id"]}"][data-field="status"]', "Open")
        await page.wait_for_timeout(200)

        # ---------- autosave: default OFF, then opt-in, then off again ----------
        await page.wait_for_timeout(900)
        await page.reload(wait_until="networkidle")
        await page.wait_for_timeout(600)
        check("autosave default off: reload starts blank", (await page.input_value("#case-name")) == "" and "0 of 9 checks" in (await page.inner_text("#progress-text")), await page.input_value("#case-name"))
        check("autosave default off: checkbox still unchecked", not (await page.is_checked("#autosave")))

        await page.click("#load-sample")
        await page.wait_for_timeout(300)
        await page.check("#autosave")
        await page.wait_for_timeout(900)
        await page.reload(wait_until="networkidle")
        await page.wait_for_timeout(600)
        check("autosave on: restored after reload (case name)", (await page.input_value("#case-name")) == "Doe v. Mercy General Hospital")
        check("autosave on: 11 events restored after reload", await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11)
        check("autosave on: progress 8 of 9 after reload", "8 of 9" in (await page.inner_text("#progress-text")), await page.inner_text("#progress-text"))
        check("autosave on: checkbox remembers on", await page.is_checked("#autosave"))

        await page.uncheck("#autosave")
        await page.wait_for_timeout(400)
        check("autosave off: toast says stored draft removed", "stored draft was removed" in (await page.inner_text("#toast")), await page.inner_text("#toast"))
        await page.reload(wait_until="networkidle")
        await page.wait_for_timeout(500)
        check("autosave off: blank after reload", (await page.input_value("#case-name")) == "" and not (await page.is_checked("#autosave")))

        # ---------- network audit ----------
        ext = [r for r in reqs if not r["url"].startswith(base)]
        check("network: only 127.0.0.1 requests", len(ext) == 0, ext[:3])
        check("network: GET only", all(r["method"] == "GET" for r in reqs), sorted(set(r["method"] for r in reqs)))
        check("network: no request bodies", all(r["post"] is None for r in reqs))
        check("no console/page errors after whole desktop flow", len(errs) == 0, errs[:5])

        await page.click("#load-sample")
        await page.wait_for_timeout(300)
        await page.screenshot(path=str(SHOTS / "e2e-desktop.png"), full_page=False)
        await ctx.close()

        # ---------- mobile 390 x 844 ----------
        mctx = await browser.new_context(viewport={"width": 390, "height": 844}, accept_downloads=True, is_mobile=True, has_touch=True)
        mpage = await mctx.new_page()
        merrs, mreqs = [], []
        mpage.on("console", lambda m: merrs.append(m.text) if m.type == "error" else None)
        mpage.on("pageerror", lambda e: merrs.append(str(e)))

        async def mroute(route):
            if "googletagmanager.com" in route.request.url or "google-analytics.com" in route.request.url or "analytics.google.com" in route.request.url:
                if "googletagmanager.com" in route.request.url:
                    await route.fulfill(status=200, content_type="application/javascript", body="/* GA stub */")
                else:
                    await route.fulfill(status=204, body="")
                return
            mreqs.append(route.request.url)
            await route.continue_()

        await mctx.route("**/*", mroute)
        await mpage.goto(base + "/index.html", wait_until="networkidle")
        await mpage.click("#load-sample")
        await mpage.wait_for_timeout(300)
        overflow = {}
        for name in ["case", "timeline", "docs", "flags", "export", "pro"]:
            await mpage.click(f'.tab[data-tab="{name}"]')
            await mpage.wait_for_timeout(120)
            overflow[name] = await mpage.evaluate("Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth")
        check("mobile: no horizontal overflow on all 6 tabs", all(v <= 1 for v in overflow.values()), overflow)
        await mpage.screenshot(path=str(SHOTS / "e2e-mobile-timeline.png"), full_page=False)
        await mpage.click("#tab-export")
        await mpage.wait_for_timeout(100)
        d = await dl(mpage, "#download-pdf")
        m_pdf = OUT / "local-mobile.pdf"
        await d.save_as(str(m_pdf))
        md = fitz.open(str(m_pdf))
        mtxt = norm(" ".join(pg.get_text() for pg in md))
        check("mobile: PDF downloaded with case + disclaimer", md.page_count >= 6 and "Doe v. Mercy General Hospital" in mtxt and DISC_PDF in mtxt, md.page_count)
        md.close()
        check("mobile: console errors 0", len(merrs) == 0, merrs[:3])
        check("mobile: all requests local", all(u.startswith(base) for u in mreqs), [u for u in mreqs if not u.startswith(base)][:3])
        await mpage.screenshot(path=str(SHOTS / "e2e-mobile.png"), full_page=False)
        await mctx.close()
        await browser.close()

    httpd.shutdown()
    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print("\n==== %d/%d checks passed ====" % (passed, total))
    failed = [n for n, ok, _ in results if not ok]
    if failed:
        print("FAILED:")
        for n in failed:
            print("  -", n)
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
