#!/usr/bin/env python3
"""MedChronOrbit Pro E2E test (local static server + headless Chromium)."""
import asyncio
import csv
import functools
import http.server
import io
import json
import pathlib
import re
import sys
import threading
import warnings
import zipfile
import xml.etree.ElementTree as ET
from urllib.parse import parse_qs, unquote

warnings.filterwarnings("ignore")
import fitz
from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT.parent / "test-output"
OUT.mkdir(parents=True, exist_ok=True)

PRODUCT_URL = "https://2chil.gumroad.com/l/medchronorbit-pro"
PRODUCT_ID = "X955LTQYZO6wK6AeFpqM3A=="

results = []
BUCKET = {"page_errors": [], "console_errors": [], "verify_requests": []}


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)


def attach(page):
    page.on("pageerror", lambda e: BUCKET["page_errors"].append(str(e)))
    page.on("console", lambda m: BUCKET["console_errors"].append(m.text) if m.type == "error" else None)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def start_server():
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def make_logo(path):
    img = Image.new("RGB", (240, 80), (40, 28, 88))
    d = ImageDraw.Draw(img)
    d.rectangle((8, 8, 231, 71), outline=(180, 160, 250), width=4)
    d.text((24, 30), "HARBOR WEST", fill=(255, 255, 255))
    img.save(path)
    return path


async def make_verify_response(route, request, valid_key):
    body = request.post_data or ""
    BUCKET["verify_requests"].append(body)
    q = parse_qs(body)
    key = (q.get("license_key") or [""])[0]
    pid = (q.get("product_id") or [""])[0]
    if key == valid_key and pid == PRODUCT_ID:
        await route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "success": True,
            "purchase": {"email": "buyer@example.com", "product_id": PRODUCT_ID, "refunded": False,
                         "chargebacked": False, "disputed": False, "license_key": key}
        }))
    else:
        await route.fulfill(status=404, content_type="application/json", body=json.dumps({
            "success": False, "message": "That license does not exist for the provided product."
        }))


async def download_via(page, selector, dest_name):
    async with page.expect_download(timeout=60000) as dl:
        await page.click(selector)
    d = await dl.value
    path = OUT / dest_name
    await d.save_as(str(path))
    return d.suggested_filename, path


async def text(page, sel):
    return (await page.text_content(sel)) or ""


def pdf_text(path):
    d = fitz.open(str(path))
    pages = [" ".join(p.get_text("text").split()) for p in d]
    imgs = [len(p.get_images()) for p in d]
    d.close()
    return pages, imgs


async def main():
    srv, port = start_server()
    base = f"http://127.0.0.1:{port}/"
    valid_key = "VALID-KEY-1234-ABCD"
    logo_path = make_logo(OUT / "med-pro-logo-test.png")

    # ---------- static ----------
    idx = (ROOT / "index.html").read_text(encoding="utf-8")
    projs = (ROOT / "assets/pro.js").read_text(encoding="utf-8")
    check("static: index Pro section Gumroad URL", PRODUCT_URL in idx and "Buy MedChronOrbit Pro — $19" in idx)
    check("static: Activate license button + modal", 'id="proActivateBtn"' in idx and 'id="proModal"' in idx and "Already bought? Activate license" in idx and "Activate license</button>" in idx)
    check("static: pro.js PRODUCT_ID matches Gumroad", f"'{PRODUCT_ID}'" in projs)
    check("static: pro.js PRODUCT_URL matches", f"'{PRODUCT_URL}'" in projs)
    check("static: Gumroad verify endpoint", "https://api.gumroad.com/v2/licenses/verify" in projs)
    check("static: JSON-LD paid offer $19", '"price": "19"' in idx and PRODUCT_URL in idx)
    check("static: no 'not on sale' / 'Planned' left in index", "not on sale" not in idx and "Planned" not in idx)
    check("static: index loads pro.js before app.js", idx.index('src="assets/pro.js"') < idx.index('src="assets/app.js"'))
    csp = re.search(r'Content-Security-Policy" content="([^"]+)"', idx).group(1)
    check("static: CSP allows Gumroad API only", "connect-src 'self' https://api.gumroad.com" in csp and "script-src 'self'" in csp, csp)
    check("static: Pro tools present in panel", all(x in idx for x in ['id="proSaveCaseBtn"', 'id="proLogoBtn"', 'id="proHeaderSaveBtn"', 'id="proDocxBtn"', 'id="proXlsxBtn"', 'id="proBatchZipBtn"']))

    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
        page = await ctx.new_page()
        attach(page)
        await ctx.route("https://api.gumroad.com/v2/licenses/verify", lambda route, request: make_verify_response(route, request, valid_key))
        await page.goto(base + "index.html", wait_until="load")
        await page.wait_for_selector("#proStateText")

        # ---------- free state ----------
        check("free: Pro inactive", "not active" in (await text(page, "#proStateText")))
        await page.click('.tab[data-tab="pro"]')
        await page.wait_for_selector("#panel-pro:not([hidden])")
        hint = await text(page, "#proLibraryHint")
        check("free: library hint mentions 1 case slot", "1 case slot" in hint, hint)
        await page.click("#load-sample")
        await page.wait_for_timeout(400)
        check("free: sample case loaded", (await page.input_value("#case-name")) == "Doe v. Mercy General Hospital")
        await page.fill("#proCaseName", "First Free Case")
        await page.click("#proSaveCaseBtn")
        await page.wait_for_selector("#proCaseList .pro-item")
        check("free: 1 saved case allowed", await page.locator("#proCaseList .pro-item").count() == 1)
        await page.fill("#proCaseName", "Second Case Should Gate")
        await page.click("#proSaveCaseBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        check("free: second case opens license modal", await page.is_visible("#proModal") and "Pro" in (await text(page, "#proModalTitle")))
        check("free: second case not saved", await page.locator("#proCaseList .pro-item").count() == 1)
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        await page.click("#proLogoBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        check("free: logo button gated", await page.is_visible("#proModal"))
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        await page.click("#proHeaderSaveBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        check("free: firm header gated", await page.is_visible("#proModal"))
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        await page.click("#proDocxBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        check("free: DOCX gated", await page.is_visible("#proModal"))
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        await page.click("#proXlsxBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        check("free: XLSX gated", await page.is_visible("#proModal"))
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        await page.click("#proBatchZipBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        check("free: batch ZIP gated", await page.is_visible("#proModal"))
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        check("free: no license stored yet", await page.evaluate("localStorage.getItem('medchronorbit_pro_license')") is None)

        # ---------- license modal ----------
        await page.click("#proActivateBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        await page.click("#btnActivate")
        await page.wait_for_timeout(150)
        check("modal: empty key error", "Paste your Gumroad license key" in (await text(page, "#licenseStatus")))
        await page.fill("#licenseKeyInput", "abc")
        await page.click("#btnActivate")
        await page.wait_for_timeout(150)
        check("modal: short key error", "look like" in (await text(page, "#licenseStatus")) or "doesn" in (await text(page, "#licenseStatus")))
        await page.fill("#licenseKeyInput", "INVALID-KEY-0000-0000")
        await page.click("#btnActivate")
        await page.wait_for_timeout(600)
        st = await text(page, "#licenseStatus")
        check("modal: invalid key error shown", "recognized" in st, st)
        check("modal: verify called with product_id", any(PRODUCT_ID in unquote(r) for r in BUCKET["verify_requests"]))
        check("modal: still inactive after invalid key", await page.evaluate("localStorage.getItem('medchronorbit_pro_license')") is None)

        await page.fill("#licenseKeyInput", valid_key)
        await page.click("#btnActivate")
        await page.wait_for_timeout(700)
        check("modal: valid key unlocks Pro", "Pro unlocked" in (await text(page, "#licenseStatus")))
        stored = await page.evaluate("localStorage.getItem('medchronorbit_pro_license')")
        check("modal: license stored in localStorage", stored is not None and valid_key in stored and PRODUCT_ID in stored)
        check("modal: masked key shown", await page.locator("#modalActive").is_visible() and valid_key not in (await text(page, "#modalActiveKey")) and "…" in (await text(page, "#modalActiveKey")))
        check("modal: body pro-active class", await page.evaluate("document.body.classList.contains('pro-active')"))
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        check("pro: state text updated", "active" in (await text(page, "#proStateText")).lower() and (await text(page, "#proActivateBtn")) == "Manage license")
        hint = await text(page, "#proLibraryHint")
        check("pro: library hint shows unlimited", "unlimited" in hint.lower(), hint)

        # ---------- unlimited cases ----------
        await page.fill("#proCaseName", "Second Pro Case")
        await page.click("#proSaveCaseBtn")
        await page.wait_for_timeout(400)
        await page.fill("#proCaseName", "Third Pro Case")
        await page.click("#proSaveCaseBtn")
        await page.wait_for_timeout(400)
        check("pro: 3 saved cases", await page.locator("#proCaseList .pro-item").count() == 3)
        await page.click('.tab[data-tab="case"]')
        await page.fill("#case-name", "CHANGED CASE NAME")
        await page.click('.tab[data-tab="pro"]')
        await page.locator("#proCaseList .pro-item", has_text="First Free Case").locator("[data-pro-load]").click()
        await page.wait_for_timeout(500)
        await page.click('.tab[data-tab="case"]')
        check("pro: load case restores case name", (await page.input_value("#case-name")) == "Doe v. Mercy General Hospital", await page.input_value("#case-name"))
        check("pro: load case restores 11 events", await page.locator("#event-list .item-card").count() == 11)
        await page.click('.tab[data-tab="pro"]')
        await page.locator("#proCaseList .pro-item", has_text="Third Pro Case").locator("[data-pro-del]").click()
        await page.wait_for_timeout(400)
        check("pro: delete removes case", await page.locator("#proCaseList .pro-item").count() == 2)

        # ---------- logo + firm header ----------
        await page.set_input_files("#proLogoInput", str(logo_path))
        await page.wait_for_function("document.getElementById('proLogoPreview') && !document.getElementById('proLogoPreview').hidden")
        check("pro: logo preview visible", await page.locator("#proLogoPreview").is_visible())
        brand = await page.evaluate("localStorage.getItem('medchronorbit_brand_v1')")
        check("pro: logo stored in localStorage", brand is not None and "data:image/png" in brand)
        await page.fill("#proHeaderInput", "Harbor & West LLP - Medical Chronology Services")
        await page.click("#proHeaderSaveBtn")
        await page.wait_for_timeout(200)
        brand2 = json.loads(await page.evaluate("localStorage.getItem('medchronorbit_brand_v1')"))
        check("pro: firm header saved", brand2.get("header") == "Harbor & West LLP - Medical Chronology Services", str(brand2.get("header")))

        # PDF with logo + header
        await page.click('.tab[data-tab="export"]')
        fname, pdf_path = await download_via(page, "#download-pdf", "med-pro-chronology.pdf")
        pages, imgs = pdf_text(pdf_path)
        alltext = " ".join(pages)
        check("pro: PDF downloaded", fname.endswith("-DRAFT.pdf"), fname)
        check("pro: logo image embedded on cover page", imgs[0] >= 1, str(imgs[:4]))
        check("pro: firm header on cover page", "Harbor & West LLP - Medical Chronology Services" in pages[0])
        check("pro: firm header in content page header", "Harbor & West LLP - Medical Chronology Services" in pages[3] if len(pages) > 3 else False, pages[3][:120] if len(pages) > 3 else "")
        check("pro: PDF text intact (case / total cost)", "Doe v. Mercy General Hospital" in pages[0] and "$28,996.40" in alltext)

        # ---------- DOCX ----------
        await page.click('.tab[data-tab="pro"]')
        fname_d, docx_path = await download_via(page, "#proDocxBtn", "med-pro-chronology.docx")
        check("pro: DOCX filename", fname_d.endswith("-DRAFT.docx"), fname_d)
        z = zipfile.ZipFile(str(docx_path))
        names = z.namelist()
        check("pro: DOCX is OOXML zip", "[Content_Types].xml" in names and "_rels/.rels" in names and "word/document.xml" in names, str(names))
        xml = z.read("word/document.xml").decode("utf-8")
        check("pro: DOCX content (title / case / timeline)", "MEDICAL CHRONOLOGY" in xml and "Doe v. Mercy General Hospital" in xml and "Chronological Medical Timeline" in xml and "PI-2026-0417" in xml)
        check("pro: DOCX includes cost total", "$28,996.40" in xml)
        check("pro: DOCX zip integrity", z.testzip() is None)
        z.close()

        # ---------- XLSX ----------
        fname_x, xlsx_path = await download_via(page, "#proXlsxBtn", "med-pro-chronology.xlsx")
        check("pro: XLSX filename", fname_x.endswith("-DRAFT.xlsx"), fname_x)
        zx = zipfile.ZipFile(str(xlsx_path))
        xn = zx.namelist()
        check("pro: XLSX is OOXML workbook (3 sheets)", "xl/workbook.xml" in xn and "xl/worksheets/sheet1.xml" in xn and "xl/worksheets/sheet2.xml" in xn and "xl/worksheets/sheet3.xml" in xn, str(xn))
        check("pro: XLSX zip integrity", zx.testzip() is None)
        wb = zx.read("xl/workbook.xml").decode("utf-8")
        check("pro: XLSX sheet names", "Timeline" in wb and "Cost by Facility" in wb and "Cost by Provider" in wb)
        ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        sh1 = ET.fromstring(zx.read("xl/worksheets/sheet1.xml"))
        rows = sh1.findall(".//m:sheetData/m:row", ns)
        check("pro: XLSX timeline rows = 1 header + 11 events", len(rows) == 12, str(len(rows)))
        cells = ["".join(c.itertext()) for c in rows[0].findall("m:c", ns)]
        check("pro: XLSX header cells", cells[:5] == ["Date", "Time", "Type", "Provider", "Facility"], str(cells[:5]))
        text1 = " ".join("".join(c.itertext()) for c in rows[1].findall("m:c", ns))
        check("pro: XLSX first event row date 2025-01-03", "2025-01-03" in text1, text1[:80])
        sh2 = ET.fromstring(zx.read("xl/worksheets/sheet2.xml"))
        rows2 = sh2.findall(".//m:sheetData/m:row", ns)
        check("pro: XLSX cost by facility sheet has rows", len(rows2) >= 3, str(len(rows2)))
        zx.close()

        # ---------- batch ZIP ----------
        fname_z, zip_path = await download_via(page, "#proBatchZipBtn", "med-pro-case.zip")
        check("pro: case ZIP filename", fname_z.startswith("medchronorbit-") and fname_z.endswith("-exports.zip"), fname_z)
        zz = zipfile.ZipFile(str(zip_path))
        zn = zz.namelist()
        check("pro: ZIP has PDF+DOCX+XLSX+CSV+JSON", len([n for n in zn if n.endswith(".pdf")]) == 1 and len([n for n in zn if n.endswith(".docx")]) == 1 and len([n for n in zn if n.endswith(".xlsx")]) == 1 and len([n for n in zn if n.endswith(".csv")]) == 1 and len([n for n in zn if n.endswith(".json")]) == 1, str(zn))
        check("pro: ZIP integrity", zz.testzip() is None)
        zpdf = [n for n in zn if n.endswith(".pdf")][0]
        zdoc = fitz.open(stream=zz.read(zpdf), filetype="pdf")
        ztext = " ".join(zdoc[0].get_text("text").split())
        zdoc.close()
        check("pro: ZIP PDF parses (cover case name)", "Doe v. Mercy General Hospital" in ztext)
        zjson = json.loads(zz.read([n for n in zn if n.endswith(".json")][0]).decode("utf-8"))
        check("pro: ZIP JSON state (case/events)", zjson["state"]["caseInfo"]["caseName"] == "Doe v. Mercy General Hospital" and len(zjson["state"]["events"]) == 11)
        csv_rows = list(csv.reader(io.StringIO(zz.read([n for n in zn if n.endswith(".csv")][0]).decode("utf-8"))))
        check("pro: ZIP CSV has header + 11 rows", len(csv_rows) == 12 and csv_rows[0][0].lstrip("\ufeff") == "Date" and csv_rows[1][0] == "2025-01-03", str(csv_rows[0][:3]))
        zz.close()

        # ---------- deactivate ----------
        await page.click("#proActivateBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        await page.click("#btnDeactivate")
        await page.wait_for_timeout(200)
        check("deactivate: license removed", await page.evaluate("localStorage.getItem('medchronorbit_pro_license')") is None)
        check("deactivate: state text inactive", "not active" in (await text(page, "#proStateText")))
        await page.click("#btnProClose")
        await page.wait_for_selector("#proModal", state="hidden")
        await page.click('.tab[data-tab="export"]')
        _, pdf2 = await download_via(page, "#download-pdf", "med-pro-chronology-nologo.pdf")
        pages2, imgs2 = pdf_text(pdf2)
        check("deactivate: logo not drawn on cover", imgs2[0] == 0, str(imgs2[:3]))
        check("deactivate: header not drawn", "Harbor & West LLP - Medical Chronology Services" not in " ".join(pages2))
        await page.click('.tab[data-tab="pro"]')
        await page.click("#proDocxBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        check("deactivate: DOCX gated again", await page.is_visible("#proModal"))
        await page.click("#btnProClose")

        # reactivate → reload persists
        await page.click("#proActivateBtn")
        await page.wait_for_selector("#proModal:not([hidden])")
        await page.fill("#licenseKeyInput", valid_key)
        await page.click("#btnActivate")
        await page.wait_for_timeout(600)
        await page.reload(wait_until="load")
        await page.wait_for_selector("#proStateText")
        check("reload: Pro stays active from localStorage", "active" in (await text(page, "#proStateText")).lower())
        check("reload: cases still listed", await page.locator("#proCaseList .pro-item").count() == 2)

        # ---------- free core regression ----------
        await page.click('.tab[data-tab="export"]')
        await page.click("#load-sample")
        await page.wait_for_timeout(300)
        _, csvp = await download_via(page, "#download-csv", "med-pro-regression.csv")
        rows_r = list(csv.reader(open(str(csvp), encoding="utf-8")))
        check("regression: sample CSV export works", len(rows_r) == 12 and rows_r[0][0].lstrip("\ufeff") == "Date", str(len(rows_r)))
        _, pdf3 = await download_via(page, "#download-pdf", "med-pro-regression.pdf")
        d3 = fitz.open(str(pdf3))
        check("regression: sample PDF 6+ pages with timeline", d3.page_count >= 6 and "Chronological Medical Timeline" in "".join(p.get_text() for p in d3))
        d3.close()

        check("errors: zero page errors", len(BUCKET["page_errors"]) == 0, str(BUCKET["page_errors"][:3]))
        console_left = [m for m in BUCKET["console_errors"] if "404" not in m]
        check("errors: zero console errors (expected 404 stub filtered)", len(console_left) == 0, str(console_left[:3]))
        await browser.close()

    srv.shutdown()
    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n==== {passed}/{len(results)} checks passed ====", flush=True)
    fails = [n for n, ok, _ in results if not ok]
    if fails:
        print("FAILED:", flush=True)
        for n in fails:
            print("  -", n, flush=True)
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    asyncio.run(main())
