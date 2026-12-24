#!/usr/bin/env python3
"""MedChronOrbit live end-to-end test against the deployed GitHub Pages URL.

Run:
    FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \\
    LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \\
    python3 tests/test_live.py
"""
import asyncio
import json
import pathlib
import re
import sys
import urllib.parse
import urllib.request
import warnings

warnings.filterwarnings("ignore")
import fitz  # PyMuPDF
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = ROOT.parent / "screenshots"
OUT = ROOT.parent / "test-output"
SHOTS.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

LIVE = "https://medchronorbit.runlocaltools.com/"
LEGACY = "http://2chil.github.io/MedChronOrbit/"
CANON = "https://medchronorbit.runlocaltools.com/"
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


def http_get(url, follow=True):
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None
    opener = urllib.request.build_opener() if follow else urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(url, timeout=30) as r:
            return r.status, r.read(), r.geturl()
    except urllib.error.HTTPError as e:
        return e.code, b"", url
    except Exception:
        return 0, b"", url



def legacy_chain(url, max_hops=5):
    """Follow redirects hop by hop (no auto-follow); return (final status, final URL)."""
    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    loc = url
    st = 0
    for _ in range(max_hops):
        opener = urllib.request.build_opener(_NoRedirect)
        try:
            with opener.open(loc, timeout=30) as r:
                return r.status, r.geturl()
        except urllib.error.HTTPError as e:
            st = e.code
            nxt = e.headers.get("Location", "")
            if st in (301, 302, 303, 307, 308) and nxt:
                loc = urllib.parse.urljoin(loc, nxt)
                continue
            return st, loc
        except Exception:
            return 0, loc
    return st, loc


def static_checks():
    st, body, final = http_get(LIVE)
    check("live URL 200", st == 200 and len(body) > 5000, st)
    check("live final URL is medchronorbit.runlocaltools.com/", final.rstrip("/") == LIVE.rstrip("/"), final)
    idx = body.decode("utf-8", "ignore")
    check("live canonical", '<link rel="canonical" href="' + CANON + '"' in idx)
    check("live JSON-LD WebApplication + FAQPage", '"WebApplication"' in idx and '"FAQPage"' in idx)
    check("live disclaimer", DISCLAIMER in norm(idx))

    st0, _, _ = http_get(LIVE, follow=False)
    check("live direct 200 (no redirect)", st0 == 200, st0)

    stl, finall = legacy_chain(LEGACY)
    check("legacy github.io URL chain ends at medchronorbit.runlocaltools.com", stl == 200 and finall.rstrip("/") == LIVE.rstrip("/"), (stl, finall))
    stop, finallp = legacy_chain("https://runlocaltools.com/MedChronOrbit/")
    check("old runlocaltools.com/MedChronOrbit/ path redirects to medchronorbit subdomain", stop == 200 and finallp.rstrip("/") == LIVE.rstrip("/"), (stop, finallp))

    for p in ["about.html", "faq.html", "privacy.html", "404.html", "robots.txt", "sitemap.xml", "THIRD_PARTY_LICENSES.md", "README.md",
              "medical-chronology-template.html", "medical-chronology-example.html", "medical-chronology-software-free.html", "how-to-make-a-medical-chronology.html", "chronos-alternative.html",
              "assets/style.css", "assets/app.js", "assets/pro.js", "assets/consent.js", "assets/ga-init.js", "assets/vendor/pdf-lib.min.js", "assets/og-image.png", "assets/favicon.svg"]:
        st, b, _ = http_get(LIVE + p)
        check("live static 200: " + p, st == 200 and len(b) > 0, st)

    st, sm, _ = http_get(LIVE + "sitemap.xml")
    smt = sm.decode("utf-8", "ignore")
    check("live sitemap 9 URLs", smt.count("<loc>") == 9 and CANON in smt)
    for u in [CANON + "medical-chronology-template.html", CANON + "medical-chronology-example.html", CANON + "medical-chronology-software-free.html", CANON + "how-to-make-a-medical-chronology.html", CANON + "chronos-alternative.html"]:
        check("live sitemap url: " + u, "<loc>" + u + "</loc>" in smt)
    check("live: GA4 init + consent loader on index", "assets/ga-init.js" in idx and "assets/consent.js" in idx)
    st, rb, _ = http_get(LIVE + "robots.txt")
    check("live robots sitemap", b"Sitemap: https://medchronorbit.runlocaltools.com/sitemap.xml" in rb)
    st, og, _ = http_get(LIVE + "assets/og-image.png")
    check("live og-image 1200x630", og[:8] == b"\x89PNG\r\n\x1a\n" and int.from_bytes(og[16:20], "big") == 1200 and int.from_bytes(og[20:24], "big") == 630)
    st, ab, _ = http_get(LIVE + "about.html")
    check("live about has HIPAA/CPT notice", "HIPAA" in ab.decode("utf-8", "ignore") and "CPT" in ab.decode("utf-8", "ignore"))


async def dl(page, selector, timeout=60000):
    async with page.expect_download(timeout=timeout) as info:
        await page.click(selector)
    return await info.value


async def main():
    static_checks()

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--disable-dev-shm-usage"])
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
        page = await ctx.new_page()
        errs, reqs = [], []
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errs.append(str(e)))

        async def on_route(route):
            r = route.request
            reqs.append({"url": r.url, "method": r.method, "post": r.post_data})
            await route.continue_()

        await ctx.route("**/*", on_route)
        await page.goto(LIVE, wait_until="networkidle")
        check("live: no console/page errors on load", len(errs) == 0, errs[:3])
        check("live: 6 tabs", await page.eval_on_selector_all(".tab", "els => els.length") == 6)
        check("live: progress 0 of 9", "0 of 9 checks" in (await page.inner_text("#progress-text")), await page.inner_text("#progress-text"))
        check("live: autosave unchecked by default", not (await page.is_checked("#autosave")))
        check("live: CSP connect-src 'self' in DOM", "connect-src 'self'" in (await page.evaluate("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content")))

        await page.click("#load-sample")
        await page.wait_for_timeout(400)
        check("live: sample progress 8 of 9", "8 of 9 checks" in (await page.inner_text("#progress-text")), await page.inner_text("#progress-text"))
        check("live: sample stats $28,996.40 / 11 / 405 days / 3",
              (await page.inner_text("#stat-cost")) == "$28,996.40" and (await page.inner_text("#stat-visits")) == "11" and (await page.inner_text("#stat-period")) == "405 days" and (await page.inner_text("#stat-star")) == "3",
              (await page.inner_text("#stat-cost"), await page.inner_text("#stat-visits"), await page.inner_text("#stat-period")))
        await page.click("#tab-timeline")
        await page.wait_for_timeout(150)
        check("live: 11 event cards", await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11)
        check("live: facility table Mercy 80.1%", "Mercy General Hospital" in (await page.inner_text("#facility-cost")) and "80.1%" in (await page.inner_text("#facility-cost")) and "$23,230.00" in (await page.inner_text("#facility-cost")))
        await page.fill("#filter-search", "clavicle")
        await page.wait_for_timeout(150)
        check("live: filter 'clavicle' -> 10 of 11", "Showing 10 of 11" in norm(await page.inner_text("#filter-summary")), await page.inner_text("#filter-summary"))
        await page.click("#filter-clear")
        await page.wait_for_timeout(150)
        await page.screenshot(path=str(SHOTS / "live-timeline.png"))

        await page.click("#tab-flags")
        await page.wait_for_timeout(150)
        check("live: 3 gaps over 30 days", await page.eval_on_selector_all("#gap-table tbody tr", "els => els.length") == 3 and "154" in (await page.inner_text("#gap-table")))
        check("live: 2 flags", await page.eval_on_selector_all("#flag-list .item-card", "els => els.length") == 2)

        await page.click("#tab-export")
        await page.wait_for_timeout(150)
        d = await dl(page, "#download-pdf")
        pdf_path = OUT / "live-chronology.pdf"
        await d.save_as(str(pdf_path))
        doc = fitz.open(str(pdf_path))
        n = doc.page_count
        pages = [norm(pg.get_text()) for pg in doc]
        alltext = " ".join(pages)
        check("live PDF: pages >= 6", n >= 6, n)
        check("live PDF: cover + case + claim", "MEDICAL CHRONOLOGY" in pages[0] and "Doe v. Mercy General Hospital" in pages[0] and "PI-2026-0417" in pages[0])
        check("live PDF: table of contents with page numbers", pages[1].startswith("Table of Contents") and re.search(r"1\. Case Summary\s+\d+\s+\.{4,}", pages[1]) is not None)
        m = re.search(r"2\. Chronological Medical Timeline\s+(\d+)\s+\.{4,}", pages[1])
        actual = next((i + 1 for i in range(2, n) if "2. Chronological Medical Timeline" in pages[i]), None)
        check("live PDF: TOC number matches real page", m is not None and actual == int(m.group(1)), (m.group(1) if m else None, actual))
        check("live PDF: disclaimer on every page", all(DISC_PDF in t for t in pages))
        check("live PDF: Page i of N on every page", all(("Page " + str(i + 1) + " of " + str(n)) in t for i, t in enumerate(pages)))
        check("live PDF: timeline content", "ORIF of left clavicle with a 6-hole plate" in alltext and "$18,400.00 p. 64" in alltext and "2025-01-03 02:15 * ER" in alltext)
        check("live PDF: cost tables", "Mercy General Hospital 6 $23,230.00 80.1%" in alltext and "Dr. Marcus Webb, MD 5 $19,446.40 67.1%" in alltext)
        check("live PDF: records + gaps + flags", "Mercy_ED_Records.pdf" in alltext and "Bates 0001-0048" in alltext and "2025-04-11 2025-09-12 154" in alltext and "Contradiction 2025-01-03" in alltext)
        check("live PDF: preparer statement + signatures", "PREPARER STATEMENT (DRAFT)" in alltext and "SIGNATURES" in alltext)
        doc.close()

        d = await dl(page, "#download-csv")
        cpath = OUT / "live-chronology.csv"
        await d.save_as(str(cpath))
        ctext = cpath.read_text(encoding="utf-8-sig")
        check("live CSV: 12 lines, cost total present", len(ctext.strip().splitlines()) == 12 and "18400.00" in ctext and "2026-02-11" in ctext)

        d = await dl(page, "#save-json-2")
        jpath = OUT / "live-backup.json"
        await d.save_as(str(jpath))
        raw = json.loads(jpath.read_text(encoding="utf-8"))
        check("live JSON: app + case + 11 events", raw.get("app") == "MedChronOrbit" and raw["state"]["caseInfo"]["caseName"] == "Doe v. Mercy General Hospital" and len(raw["state"]["events"]) == 11)
        await page.click("#clear-all")
        await page.wait_for_timeout(300)
        check("live: cleared to 0 of 9", "0 of 9 checks" in (await page.inner_text("#progress-text")))
        await page.set_input_files("#load-json-file", str(jpath))
        await page.wait_for_timeout(600)
        check("live: JSON restored (case + 11 events + 8 of 9)", (await page.input_value("#case-name")) == "Doe v. Mercy General Hospital" and await page.eval_on_selector_all("#event-list .item-card", "els => els.length") == 11 and "8 of 9" in (await page.inner_text("#progress-text")))
        await page.screenshot(path=str(SHOTS / "live-export.png"))

        def _ga(u):
            return ("googletagmanager.com" in u) or ("google-analytics.com" in u) or ("analytics.google.com" in u)
        bad_host = [r for r in reqs if not (r["url"].startswith("https://medchronorbit.runlocaltools.com/") or _ga(r["url"]))]
        check("live network: only medchronorbit.runlocaltools.com + GA4 requests", len(bad_host) == 0, bad_host[:3])
        check("live network: GET only, no bodies (non-GA)", all(r["method"] == "GET" and r["post"] is None for r in reqs if not _ga(r["url"])))
        check("live: no console/page errors", len(errs) == 0, errs[:5])
        await ctx.close()

        mctx = await browser.new_context(viewport={"width": 390, "height": 844}, accept_downloads=True, is_mobile=True, has_touch=True)
        mp = await mctx.new_page()
        merrs = []
        mp.on("console", lambda m: merrs.append(m.text) if m.type == "error" else None)
        mp.on("pageerror", lambda e: merrs.append(str(e)))
        await mp.goto(LIVE, wait_until="networkidle")
        await mp.click("#load-sample")
        await mp.wait_for_timeout(300)
        ov = {}
        for name in ["case", "timeline", "docs", "flags", "export", "pro"]:
            await mp.click(f'.tab[data-tab="{name}"]')
            await mp.wait_for_timeout(80)
            ov[name] = await mp.evaluate("Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth")
        check("live mobile: no horizontal overflow on 6 tabs", all(v <= 1 for v in ov.values()), ov)
        await mp.click("#tab-export")
        d = await dl(mp, "#download-pdf")
        mpdf = OUT / "live-mobile.pdf"
        await d.save_as(str(mpdf))
        md = fitz.open(str(mpdf))
        check("live mobile: PDF downloads and includes disclaimer", md.page_count >= 6 and DISC_PDF in norm(" ".join(pg.get_text() for pg in md)), md.page_count)
        md.close()
        check("live mobile: console errors 0", len(merrs) == 0, merrs[:3])
        await mp.screenshot(path=str(SHOTS / "live-mobile.png"))
        await mctx.close()
        await browser.close()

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
