#!/usr/bin/env python3
"""MedChronOrbit Pro — live E2E (https://medchronorbit.runlocaltools.com/ + Gumroad)."""
import asyncio
import json
import pathlib
import sys
import urllib.parse
import urllib.request
import warnings
import zipfile

warnings.filterwarnings("ignore")
import fitz
from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

BASE = "https://medchronorbit.runlocaltools.com/"
GUMROAD_URL = "https://2chil.gumroad.com/l/medchronorbit-pro"
PRODUCT_ID = "X955LTQYZO6wK6AeFpqM3A=="
SITE = pathlib.Path(__file__).resolve().parent.parent
SHOTS = SITE.parent / "screenshots"
OUT = SITE.parent / "test-output"
SHOTS.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

results = []
BUCKET = {"page_errors": [], "console_errors": []}


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)


def http_get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 MedChronOrbit-live-pro-test"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", errors="ignore")
    except Exception as e:  # noqa
        return 0, str(e)


def verify_dummy_key(product_id):
    data = urllib.parse.urlencode({"product_id": product_id, "license_key": "DUMMY-KEY-0000-0000", "increment_uses_count": "false"}).encode()
    req = urllib.request.Request("https://api.gumroad.com/v2/licenses/verify", data=data,
                                 headers={"Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode())


def attach(page):
    page.on("pageerror", lambda e: BUCKET["page_errors"].append(str(e)))
    page.on("console", lambda m: BUCKET["console_errors"].append(m.text) if m.type == "error" else None)


def make_logo(path):
    img = Image.new("RGB", (240, 80), (40, 28, 88))
    d = ImageDraw.Draw(img)
    d.rectangle((8, 8, 231, 71), outline=(180, 160, 250), width=4)
    d.text((24, 30), "HARBOR WEST", fill=(255, 255, 255))
    img.save(path)
    return path


async def text(page, sel):
    return (await page.text_content(sel)) or ""


async def download_via(page, selector, dest_name):
    async with page.expect_download(timeout=60000) as dl:
        await page.click(selector)
    d = await dl.value
    path = OUT / dest_name
    await d.save_as(str(path))
    return d.suggested_filename, path


def pdf_text(path):
    d = fitz.open(str(path))
    pages = [" ".join(p.get_text("text").split()) for p in d]
    imgs = [len(p.get_images()) for p in d]
    d.close()
    return pages, imgs


async def main():
    code, idx = http_get(BASE)
    check("live: index 200", code == 200, str(code))
    c2, projs = http_get(BASE + "assets/pro.js")
    check("live: pro.js 200", c2 == 200, str(c2))
    check("live: pro.js PRODUCT_ID == Gumroad product ID", f"'{PRODUCT_ID}'" in projs)
    check("live: pro.js PRODUCT_URL == Gumroad URL", f"'{GUMROAD_URL}'" in projs)
    check("live: index has Buy button + Activate license modal", "Buy MedChronOrbit Pro — $19" in idx and 'id="proModal"' in idx and "Already bought? Activate license" in idx)
    check("live: index JSON-LD paid offer", '"price": "19"' in idx and GUMROAD_URL in idx)
    c3, ghtml = http_get(GUMROAD_URL)
    check("gumroad: product page 200", c3 == 200, str(c3))
    check("gumroad: $19 + title", "$19" in ghtml and "MedChronOrbit Pro — Lifetime License" in ghtml)
    check("gumroad: description points to live subdomain + Activate license", "medchronorbit.runlocaltools.com" in ghtml and "Already bought? Activate license" in ghtml and "Activate license" in ghtml)
    check("gumroad: no old path URL / fake zip", "/MedChronOrbit/" not in ghtml and ".zip" not in ghtml)
    st, body = verify_dummy_key(PRODUCT_ID)
    check("gumroad: license API accepts product_id (dummy key 404)", st == 404 and body.get("success") is False and "license does not exist" in body.get("message", ""), str(body))

    valid_key = "VALID-KEY-1234-ABCD"
    logo_path = make_logo(OUT / "med-live-pro-logo.png")

    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
        page = await ctx.new_page()
        attach(page)
        page.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        await page.goto(BASE, wait_until="load")
        await page.wait_for_selector("#proStateText")

        check("live: pro inactive initially", await page.evaluate("window.MedChronPro.isActive()") is False)
        check("live: Buy link href", await page.get_attribute("#proBuyBtn", "href") == GUMROAD_URL)

        await page.click('.tab[data-tab="pro"]')
        await page.click("#load-sample")
        await page.wait_for_timeout(400)
        await page.fill("#proCaseName", "Live free case")
        await page.click("#proSaveCaseBtn")
        await page.wait_for_timeout(400)
        check("live free: first save ok", await page.locator("#proCaseList .pro-item").count() == 1)
        await page.fill("#proCaseName", "Live second case")
        await page.click("#proSaveCaseBtn")
        await page.wait_for_timeout(300)
        check("live free: second save opens modal", await page.is_visible("#proModal"))

        await page.fill("#licenseKeyInput", "DUMMY-KEY-0000-0000")
        await page.click("#btnActivate")
        await page.wait_for_timeout(1800)
        status = await text(page, "#licenseStatus")
        check("live: real dummy key rejected by Gumroad", "recognized" in status or "Couldn" in status, status)
        check("live: still inactive after dummy key", await page.evaluate("window.MedChronPro.isActive()") is False)

        async def handle(route, request):
            q = urllib.parse.parse_qs(request.post_data or "")
            key = (q.get("license_key") or [""])[0]
            pid = (q.get("product_id") or [""])[0]
            if key == valid_key and pid == PRODUCT_ID:
                await route.fulfill(status=200, content_type="application/json", body=json.dumps({
                    "success": True, "purchase": {"email": "buyer@example.com", "product_id": PRODUCT_ID, "refunded": False, "chargebacked": False, "disputed": False}}))
            else:
                await route.fulfill(status=404, content_type="application/json", body=json.dumps({"success": False, "message": "That license does not exist for the provided product."}))

        await ctx.route("https://api.gumroad.com/v2/licenses/verify", handle)
        await page.fill("#licenseKeyInput", valid_key)
        await page.click("#btnActivate")
        await page.wait_for_timeout(700)
        check("live: valid (stubbed) key activates Pro", await page.evaluate("window.MedChronPro.isActive()") is True)
        check("live: localStorage license saved", await page.evaluate("JSON.parse(localStorage.getItem('medchronorbit_pro_license')||'null')?.productId") == PRODUCT_ID)
        await page.screenshot(path=str(SHOTS / "live-pro-active.png"))
        await page.click("#btnProClose")
        await page.wait_for_timeout(150)

        await page.fill("#proCaseName", "Live second case")
        await page.click("#proSaveCaseBtn")
        await page.wait_for_timeout(400)
        check("live pro: second saved case", await page.locator("#proCaseList .pro-item").count() == 2)

        await page.set_input_files("#proLogoInput", str(logo_path))
        await page.wait_for_timeout(500)
        check("live pro: logo preview", await page.is_visible("#proLogoPreview"))
        await page.fill("#proHeaderInput", "Harbor & West LLP - Medical Chronology Services")
        await page.click("#proHeaderSaveBtn")
        await page.wait_for_timeout(200)

        await page.click('.tab[data-tab="export"]')
        fn, pdf_path = await download_via(page, "#download-pdf", "live-pro-med.pdf")
        pages, imgs = pdf_text(pdf_path)
        check("live pro: PDF has logo on cover + firm header", imgs[0] >= 1 and "Harbor & West LLP - Medical Chronology Services" in pages[0] and "Doe v. Mercy General Hospital" in pages[0], str(imgs[:3]))

        await page.click('.tab[data-tab="pro"]')
        fn2, docx_path = await download_via(page, "#proDocxBtn", "live-pro-med.docx")
        z = zipfile.ZipFile(str(docx_path))
        xml = z.read("word/document.xml").decode("utf-8")
        check("live pro: DOCX export (OOXML + case + timeline)", fn2.endswith("-DRAFT.docx") and "MEDICAL CHRONOLOGY" in xml and "Doe v. Mercy General Hospital" in xml and "Chronological Medical Timeline" in xml, fn2)
        z.close()

        fn3, xlsx_path = await download_via(page, "#proXlsxBtn", "live-pro-med.xlsx")
        zx = zipfile.ZipFile(str(xlsx_path))
        check("live pro: XLSX export (3 sheets)", fn3.endswith("-DRAFT.xlsx") and "xl/worksheets/sheet3.xml" in zx.namelist() and "Cost by Provider" in zx.read("xl/workbook.xml").decode("utf-8"), fn3)
        zx.close()

        fn4, zip_path = await download_via(page, "#proBatchZipBtn", "live-pro-med.zip")
        zz = zipfile.ZipFile(str(zip_path))
        names = zz.namelist()
        exts = sorted(n.rsplit(".", 1)[-1] for n in names)
        check("live pro: case ZIP (PDF+DOCX+XLSX+CSV+JSON)", fn4.endswith("-exports.zip") and exts == ["csv", "docx", "json", "pdf", "xlsx"], str(names))
        zz.close()

        await page.click("#proActivateBtn")
        await page.wait_for_timeout(200)
        await page.click("#btnDeactivate")
        await page.wait_for_timeout(200)
        check("live: deactivate clears Pro", await page.evaluate("window.MedChronPro.isActive()") is False and await page.evaluate("localStorage.getItem('medchronorbit_pro_license')") is None)

        errs = [m for m in BUCKET["console_errors"] if "404" not in m and "Failed to load resource" not in m]
        check("live: zero page errors", not BUCKET["page_errors"], str(BUCKET["page_errors"][:3]))
        check("live: zero console errors (expected Gumroad 404 excluded)", not errs, str(errs[:3]))
        await ctx.close()
        await browser.close()

    passed = sum(1 for r in results if r[1])
    print(f"\nLIVE PRO SUMMARY: {passed}/{len(results)} checks passed")
    fails = [r for r in results if not r[1]]
    for name, _, detail in fails:
        print("FAILED:", name, "—", detail)
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
