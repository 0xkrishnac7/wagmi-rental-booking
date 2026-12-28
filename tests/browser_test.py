# Clicks through the whole booking in headless Chrome against tests/dev_server.ts
import json, sys, urllib.request
from playwright.sync_api import sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots"
URL = "http://localhost:8787/"

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome")
    for name, vp in [("mobile", {"width": 390, "height": 844}), ("desktop", {"width": 1280, "height": 900})]:
        pg = b.new_page(viewport=vp, device_scale_factor=2 if name == "mobile" else 1)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(URL); pg.wait_for_selector("#p-3d")
        pg.screenshot(path=f"{OUT}/{name}-1-empty.png", full_page=True)
        pg.click("#p-1w")
        pg.click("button[data-k=c][data-d='1']")
        pg.fill("#start", "2026-12-29T11:00" if name == "mobile" else "2027-01-10T11:00")
        pg.fill("#name", "Rohan"); pg.fill("#phone", "98220 12345"); pg.fill("#email", "rohan@example.com")
        assert pg.is_disabled("#go"), "button must stay off until consent"
        pg.check("#consent")
        assert pg.inner_text("#tTotal") == "₹6,150", pg.inner_text("#tTotal")   # 3900 + 250 + 2000
        pg.screenshot(path=f"{OUT}/{name}-2-filled.png", full_page=True)
        pg.click("#go")
        pg.wait_for_url("**/fake-digilocker**"); pg.wait_for_url(URL + "")  # back from DigiLocker
        pg.wait_for_selector(".verified")
        assert "b=" not in pg.url, "booking secret should be removed from the address bar"
        assert pg.text_content("#go") == "Pay ₹6,150", pg.text_content("#go")
        pg.screenshot(path=f"{OUT}/{name}-3-verified.png", full_page=True)
        pg.click("#go")
        pg.wait_for_selector(".done-card .ref")
        pg.screenshot(path=f"{OUT}/{name}-4-paid.png", full_page=True)
        assert not errors, errors
        print(name, "OK", pg.inner_text(".done-card .ref"))
        pg.close()
    rows = json.load(urllib.request.urlopen("http://localhost:8787/rows"))
    print([(r["ref"], r["status"], r["total_inr"], r["id_name"]) for r in rows])
    b.close()
