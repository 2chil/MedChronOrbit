# MedChronOrbit

**Browser-local DRAFT medical chronology workbench — 100% in your browser.**

Live: https://medchronorbit.runlocaltools.com/

MedChronOrbit is a free, static web tool for legal nurse consultants, paralegals, personal-injury / medical-malpractice firms and claims professionals. It assembles a structured DRAFT medical chronology — case summary, dated timeline entries with PDF page citations and costs, cost totals by facility and provider, treatment-gap detection, review flags and a source-document register — and exports a Letter-size vector PDF (cover, table of contents with page numbers, repeating table headers, disclaimer on every page, no watermark), CSV, Excel-friendly TSV and a JSON backup. Everything runs in the browser tab: no upload, no account, no advertising and no cookie of its own. Optional Google Analytics 4 runs only after the visitor presses Accept (Consent Mode v2, denied by default) and sends anonymous page and button events only — never PHI.

> **DRAFT medical chronology workbench — not legal advice, medical opinion, or HIPAA-certified EHR/BAA service. Everything runs 100% locally in your browser; zero patient data is uploaded or transmitted.**

> MedChronOrbit is independent and not affiliated with any EHR vendor, claims platform or medical association. CPT® is a registered trademark of the American Medical Association — enter CPT code numbers only; descriptions are not reproduced. ICD-10-CM is published by the CDC/CMS. MedChronOrbit is not a HIPAA-certified EHR and no business associate agreement (BAA) is offered; it simply never transmits patient data.

## What it does

- **6-step workbench**: 1 Case summary · 2 Medical timeline (filters, statistics, cost tables) · 3 Records & PDF refs · 4 Gaps & flags · 5 Review & export · 6 Pro tools.
- **Timeline entries**: date, time, visit type (ER, PT, Imaging, Surgery, Follow-up, Rx, Inpatient, Lab, Other), provider / clinician, facility, diagnosis / ICD-10 notes, procedure / CPT notes, cost (USD), PDF page reference, source document, ★ important, summary — add, edit, delete and auto-sort by date.
- **Statistics & filters**: total medical cost, visit count, treatment period in days, cost by facility and cost by provider tables; filter by visit type, facility, search text and ★.
- **Local PDF references**: register record PDFs by document name, file name, type, pages, date range and Bates / reference — the PDF itself is never opened, read or uploaded.
- **Gaps & flags**: automatic treatment-gap detection (threshold editable, default 30 days) and manual review flags (treatment gap, missing record, contradiction, verification).
- **Exports**: Letter-size (612 × 792 pt) vector PDF built locally with pdf-lib — cover, table of contents with page numbers, case summary, chronological timeline table with repeating headers, cost tables, source records, gaps and flags, preparer statement and signatures, full disclaimer and page numbers on every page; CSV; Excel-friendly TSV; JSON save / restore.
- **Autosave off by default**: switch "Autosave in this browser" on to keep the draft in IndexedDB on this device only.
- **Pro ($19 one-time, lifetime license)**: unlimited saved cases in a local IndexedDB case library (free: 1), custom firm header and logo on the PDF, DOCX export, XLSX export (Timeline, Cost by Facility, Cost by Provider sheets) and a batch ZIP (PDF + DOCX + XLSX + CSV + JSON for the current case). Sold on Gumroad at https://2chil.gumroad.com/l/medchronorbit-pro; activated in the Pro section with “Already bought? Activate license” (Gumroad license API, key kept in localStorage).

## Privacy

The page loads its own static files (`index.html`, `assets/style.css`, `assets/app.js`, `assets/vendor/pdf-lib.min.js`, `assets/og-image.png`, `assets/favicon.svg`) plus `assets/ga-init.js` and `assets/consent.js`. There is no API, no upload endpoint and no third-party font. Every page declares a Content-Security-Policy with `script-src 'self' https://www.googletagmanager.com` and `connect-src 'self' https://api.gumroad.com https://www.google-analytics.com https://analytics.google.com https://*.google-analytics.com https://www.googletagmanager.com`. The only external requests are the optional Gumroad license-key check on Pro activation and — only after Accept — Google Analytics 4 (measurement ID `G-MP1WEGSGJN`; conversion events `pdf_export`, `pro_gate_click`, `pro_buy_click`, `pro_activate`; consent choice in `localStorage` key `medchronorbit_consent`; no PHI is ever sent). JSON backups stay on the device and autosave (opt-in) uses IndexedDB database `medchronorbit`.

## Files

```
index.html                 landing + tool (6 tabs)
about.html, faq.html, privacy.html, 404.html
medical-chronology-template.html, medical-chronology-example.html, medical-chronology-software-free.html, how-to-make-a-medical-chronology.html, chronos-alternative.html
assets/app.js              UI, statistics, filters, gap detection, PDF builder, CSV/TSV, JSON save/load, IndexedDB autosave
assets/ga-init.js          Consent Mode v2 default + GA4 init (G-MP1WEGSGJN)
assets/consent.js          cookie banner + footer Cookie settings
assets/style.css
assets/vendor/pdf-lib.min.js   pdf-lib 1.17.1 (MIT)
assets/og-image.png       1200x630 social card
assets/favicon.svg
robots.txt, sitemap.xml, .nojekyll
tests/e2e.py               local end-to-end test (headless Chromium + PyMuPDF)
tests/test_live.py         live end-to-end test against the deployed URL
THIRD_PARTY_LICENSES.md
```

## Tests

```bash
# local — static server + headless Chromium + PyMuPDF
FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \
LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \
python3 tests/e2e.py

# live
FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \
LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \
python3 tests/test_live.py
```

## License

The site code is provided for use as this public repository. `pdf-lib` is MIT-licensed — see `THIRD_PARTY_LICENSES.md`.

MedChronOrbit is part of the [RunLocalTools](https://runlocaltools.com/) family of free browser-local tools.
