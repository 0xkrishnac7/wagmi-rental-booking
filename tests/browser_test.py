import os
# Clicks through the whole booking in headless Chrome against tests/dev_server.ts.
# Needs /tmp/qr_photo.jpg (genuine, test-signed) and /tmp/qr_forged.png from the dev server setup.
import json, sys, urllib.request
from playwright.sync_api import sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots"
os.makedirs(OUT, exist_ok=True)
URL = "http://localhost:8787/"
CHROME = os.environ.get("CHROME") or ("/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" if os.path.exists("/opt/pw-browsers/chromium-1243/chrome-linux64/chrome") else None)
FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")

def fill_form(pg, start, selfie=True):
    pg.goto(URL); pg.wait_for_selector("#p-3d")
    pg.click("#p-1w")
    pg.click("button[data-k=c][data-d='1']")
    pg.select_option("#gFree", "gta6")
    pg.click("#ho-both")
    d, t = start.split("T")
    pg.fill("#startDate", d)
    if pg.is_visible("#slotSel"): pg.select_option("#slotSel", t)   # our delivery/collection: slots only
    else: pg.fill("#startTime", t)
    pg.fill("#name", "Rohan Patil"); pg.fill("#phone", "98220 12345"); pg.fill("#email", "rohan@example.com")
    pg.fill("#altName", "Suresh Patil"); pg.fill("#altPhone", "98900 11122")
    pg.fill("#address", "B-402, Bellagio, Bhintade Nagar, Undri, Pune"); pg.fill("#pincode", "411060")
    if selfie:
        pg.set_input_files("#selfieFile", "/tmp/qr_photo.jpg")
        pg.wait_for_selector("#selfieState img", timeout=15000)
    pg.check("#consent")
    pg.check("#terms")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME)

    # 1) Forged QR is rejected by the server, no booking made
    pg = b.new_page(viewport={"width": 390, "height": 844})
    fill_form(pg, "2027-01-20T11:00")
    pg.set_input_files("#aFiles", [f"{FIX}/aadhaar_front.png", "/tmp/qr_forged.png"])
    pg.wait_for_selector("#qrState.ok", timeout=30000)
    pg.set_input_files("#proofFile", f"{FIX}/bill_bellagio.jpg"); pg.wait_for_selector("#proofState img", timeout=15000)
    pg.wait_for_selector("#proofNeed.ok", timeout=120000)   # proof shows the typed address
    # Regression: the proof must not be re-checked over and over (that kept the Pay button blocked)
    checks = []
    pg.on("request", lambda r: checks.append(1) if r.method == "POST" and '"check_proof"' in (r.post_data or "") else None)
    pg.wait_for_timeout(6000)
    assert len(checks) <= 1, f"proof re-checked {len(checks)} times in 6 s"
    assert pg.is_enabled("#go")
    pg.click("#go")
    if os.environ.get("KYC_MANUAL_FALLBACK") == "off":
        pg.wait_for_selector("#msg .notice.error", timeout=15000)
        err = pg.text_content("#msg")
        assert "genuine" in err, err
        print("forged QR rejected:", err.strip()[:90])
    else:   # manual ID check mode: the booking goes on to payment, the team checks the Aadhaar by hand
        pg.wait_for_selector("#s3:not([hidden])", timeout=20000)
        print("unverified QR: goes to payment for a manual ID check")
    pg.screenshot(path=f"{OUT}/qr-forged.png", full_page=True)
    pg.close()

    # 2) Not a QR at all
    pg = b.new_page(viewport={"width": 390, "height": 844})
    fill_form(pg, "2027-01-20T11:00")
    pg.set_input_files("#aFiles", [f"{FIX}/aadhaar_front.png", f"{FIX}/aadhaar_front.jpg"])
    pg.wait_for_selector("#qrState.bad, #qrState.warn", timeout=30000)
    pg.set_input_files("#aCam", "/tmp/qr_photo.jpg")   # a third file is refused
    pg.wait_for_function("document.getElementById('qrState').textContent.includes('up to 2')", timeout=5000)
    assert pg.locator("#aList .afile").count() == 2
    print("no-QR picture:", pg.text_content("#qrState").strip()[:80])
    # Manual ID check mode: a card whose QR can't be read can still continue (the team checks it by hand)
    assert pg.is_disabled("#go") == (os.environ.get("KYC_MANUAL_FALLBACK") == "off"), pg.text_content("#goHint")
    pg.close()

    # 3) Happy path with a phone photo of the QR, on phone and desktop
    for name, vp, start in [("mobile", {"width": 390, "height": 844}, "2027-01-05T11:00"),
                            ("desktop", {"width": 1280, "height": 900}, "2027-01-10T11:00")]:
        ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
        pg = b.new_page(viewport=vp, device_scale_factor=2 if name == "mobile" else 1, **({"user_agent": ua} if name == "mobile" else {}))
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        fill_form(pg, start)
        assert pg.is_disabled("#go"), "button must stay off until the QR is added"
        assert "your Aadhaar" in pg.text_content("#goHint"), pg.text_content("#goHint")
        assert pg.text_content("#tDel") == "Free", pg.text_content("#tDel")  # 1 week: delivery free
        # Our delivery/collection: only slots 11:00 AM to 2:00 PM, every 30 minutes
        slots = pg.eval_on_selector_all("#slotSel option", "o => o.map(x => x.value).filter(Boolean)")
        assert slots == ["11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00"], slots
        assert pg.is_hidden("#startTime") and pg.text_content("#timeLabel") == "Delivery slot"
        pg.click("#ho-self")   # self pick-up: any time
        assert pg.is_visible("#startTime") and pg.is_hidden("#slotSel") and "Porter" in pg.text_content("#hoHint")
        pg.fill("#startTime", "19:00"); pg.click("#ho-both")   # 7 PM isn't a slot: cleared, must choose again
        assert pg.input_value("#slotSel") == "" and "start date and time" in pg.text_content("#goHint"), pg.text_content("#goHint")
        pg.select_option("#slotSel", start.split("T")[1])
        # Weekly: second paid game at weekly price + 2 free-to-play
        pg.select_option("#gExtra", "tekken8"); pg.select_option("#gF1", "valorant"); pg.select_option("#gF2", "fortnite")
        assert pg.text_content("#tTotal") == "₹6,900", pg.text_content("#tTotal")   # 3900 + 700 + 300 + 2000
        assert "Tekken 8" in pg.text_content("#tGames") and "Fortnite" in pg.text_content("#tGames")
        pg.screenshot(path=f"{OUT}/{name}-0-games-week.png", full_page=True)
        pg.click("#p-3d")   # short plan: free-to-play pickers go away, Tekken 8 now at 3-day price
        assert pg.locator("#gF1").count() == 0
        assert pg.text_content("#tTotal") == "₹5,800", pg.text_content("#tTotal")  # 2900 + 450 + 150 + 300 + 2000
        pg.select_option("#gExtra", "")
        assert pg.text_content("#tDel") == "₹300", pg.text_content("#tDel")
        assert pg.text_content("#tTotal") == "₹5,650", pg.text_content("#tTotal")  # 2900+450+300+2000
        pg.screenshot(path=f"{OUT}/{name}-1-delivery.png", full_page=True)
        pg.select_option("#gExtra", "valorant"); pg.click("#p-12h")   # 12 Hours: only the 1 free game
        assert pg.locator("#gExtra").count() == 0 and "1 game" in pg.text_content("#gRule"), pg.text_content("#gRule")
        assert "Valorant" not in pg.text_content("#tGames"), pg.text_content("#tGames")
        assert pg.locator("#ho-both").count() == 0 and pg.is_checked("#ho-self")      # 12 Hours: self pick-up only
        assert "Porter" in pg.text_content("#hoHint"), pg.text_content("#hoHint")
        # 12 Hours is same-day: before noon = full 12 hours; later = back by midnight, with a warning
        pg.fill("#startTime", "10:00")
        assert "10:00 pm" in pg.input_value("#returnBy").lower(), pg.input_value("#returnBy")
        assert pg.is_visible("#sameDayNote") and "before 12 PM" in pg.text_content("#sameDayNote")
        pg.fill("#startTime", "18:30")
        assert "12 midnight" in pg.input_value("#returnBy").lower(), pg.input_value("#returnBy")
        assert "midnight" in pg.text_content("#sameDayNote") and "⚠️" in pg.text_content("#sameDayNote")
        pg.screenshot(path=f"{OUT}/{name}-12h-sameday.png", full_page=True)
        pg.click("#p-1w")
        assert pg.is_hidden("#sameDayNote")
        if name == "mobile":
            # Card photos: a PNG of the front and a JPEG of the back, chosen together
            pg.set_input_files("#aFiles", [f"{FIX}/aadhaar_front.png", "/tmp/qr_photo.jpg"])
        else:
            # e-Aadhaar PDF, password-protected
            pg.set_input_files("#aFiles", "/tmp/eaadhaar.pdf")
            pg.wait_for_selector("#pdfPass:not([hidden])", timeout=15000)
            pg.fill("#pdfPassIn", "WRONG123"); pg.click("#pdfPassBtn")
            pg.wait_for_function("document.getElementById('pdfPassLabel').textContent.includes(\"didn't work\")", timeout=15000)
            pg.fill("#pdfPassIn", "ROHA1995"); pg.click("#pdfPassBtn")
        pg.wait_for_selector("#qrState.ok", timeout=40000)
        pg.wait_for_selector("#proofNeed.ok", timeout=10000)   # address matches the Aadhaar
        # A different address makes the proof compulsory
        pg.fill("#address", "Flat 12, Marvel Bounty, Kondhwa Annex, Pune"); pg.fill("#pincode", "411048")
        pg.wait_for_selector("#proofNeed.bad", timeout=10000)
        assert "address proof" in pg.text_content("#goHint"), pg.text_content("#goHint")
        assert pg.is_disabled("#go")
        pg.screenshot(path=f"{OUT}/{name}-3-address-mismatch.png", full_page=True)
        if name == "desktop":
            # Address proof must show the typed address: wrong one refused, photo + PDF with the right one accepted
            def proof(path):
                pg.set_input_files("#proofFile", path)
                pg.wait_for_timeout(500)
                pg.wait_for_function("(() => { const t = document.querySelector('#proofNeed').textContent; return /matches|match:|not clear/i.test(t) && !t.includes('Reading'); })()", timeout=120000)
                return pg.text_content("#proofNeed")
            t = proof(f"{FIX}/bill_other.jpg"); print("proof other:", t[:70]); assert "match" in t.lower() or "not clear" in t.lower(), t
            assert pg.is_disabled("#go")
            t = proof(f"{FIX}/bill_match.jpg"); print("proof photo:", t[:70]); assert "matches" in t, t
            t = proof(f"{FIX}/bill_match.pdf"); print("proof pdf:", t[:70]); assert "matches" in t, t
            assert not pg.is_disabled("#go") or "Still needed" in pg.text_content("#goHint")
            pg.fill("#address", "Flat 99, Some Other Place, Pune")   # typed address changes: proof re-checked
            pg.wait_for_timeout(2500)
            assert "matches" not in pg.text_content("#proofNeed"), pg.text_content("#proofNeed")
            pg.fill("#address", "Flat 12, Marvel Bounty, Kondhwa Annex, Pune"); pg.wait_for_timeout(2500)
            pg.set_input_files("#proofFile", [])
        pg.fill("#address", "B-402, Bellagio, Bhintade Nagar, Undri, Pune"); pg.fill("#pincode", "411060")
        pg.wait_for_selector("#proofNeed.ok", timeout=10000)
        assert pg.text_content("#tTotal") == "₹6,600", pg.text_content("#tTotal")
        assert pg.text_content("#go") == "Verify ID and pay ₹6,600", pg.text_content("#go")
        pg.screenshot(path=f"{OUT}/{name}-2-qr-read.png", full_page=True)
        pg.click("#go")
        # Pay by UPI: our QR + amount, then upload the payment screenshot
        pg.wait_for_selector("#s3:not([hidden])", timeout=20000)
        assert pg.text_content("#payAmt") == "₹6,600", pg.text_content("#payAmt")
        assert pg.is_visible("#payQr") and pg.evaluate("document.getElementById('payQr').naturalWidth") > 100
        assert pg.is_visible("#payLink") == (name == "mobile"), "UPI app button only on phones"
        assert pg.text_content("#go") == "Send payment screenshot" and pg.is_disabled("#go")
        pg.screenshot(path=f"{OUT}/{name}-4-upi.png", full_page=True)
        pg.set_input_files("#payShot", "/tmp/qr_photo.jpg")
        pg.wait_for_selector("#payShotState img", timeout=10000)
        pg.click("#go")
        pg.wait_for_selector(".done-card .ref", timeout=20000)
        assert "Payment sent for checking" in pg.text_content(".done-card"), pg.text_content(".done-card")
        pg.screenshot(path=f"{OUT}/{name}-5-submitted.png", full_page=True)
        assert not errors, errors
        print(name, "OK", pg.text_content(".done-card .ref"))
        pg.close()

    rows = json.load(urllib.request.urlopen("http://localhost:8787/rows"))
    for r in rows:
        assert "qr" not in r and not any("20261228" in str(v) for v in r.values()), "no QR / reference id stored"
    print([(r["ref"], r["status"], r["total_inr"], r["id_name"], r["id_phone_match"], r["id_name_match"]) for r in rows])
    done = [r for r in rows if r["kyc_status"] == "QR_VERIFIED"]
    assert len(done) == 2 and all(r["status"] == "payment_submitted" and r["payment_proof_path"] == r["ref"] + "/payment.jpg" for r in done), rows
    manual = [r for r in rows if r["kyc_status"] == "MANUAL_REVIEW"]
    assert len(manual) == (0 if os.environ.get("KYC_MANUAL_FALLBACK") == "off" else 1), manual
    b.close()
