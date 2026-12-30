"""Run from Predator with a fresh disposable database and the paired demo UI build."""
import os
import socket
import subprocess
import time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

origin = "http://127.0.0.1:" + os.environ["B11_PORT"]
out = Path(os.environ["B11_BROWSER_OUT"])
out.mkdir(parents=True, exist_ok=True)


def server():
    child = subprocess.Popen(["node", "--import", "tsx", "src/demo/server.ts"])
    for _ in range(100):
        assert child.poll() is None
        try:
            socket.create_connection(("127.0.0.1", int(os.environ["B11_PORT"])), .1).close()
            return child
        except OSError:
            time.sleep(.2)
    raise AssertionError("Server startup timeout")


def stop(child):
    if child.poll() is None:
        child.terminate()
        child.wait(timeout=20)


def run():
    os.environ["F01_PICKS"]="1"
    child = server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("B11_CHROMIUM", "/usr/bin/chromium"),
                                        args=["--no-sandbox", "--disable-background-networking"])
            page = browser.new_page(viewport={"width":1440,"height":1000}, reduced_motion="reduce")
            page.set_default_timeout(60000)
            faults = []
            page.on("pageerror", lambda exc: faults.append(type(exc).__name__))
            page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin+"/") else route.abort())
            page.goto(origin+"/Automation-page")
            page.get_by_role("button", name="Use fixture 1", exact=True).click()
            expect(page.get_by_role("button",name="Sign out",exact=True)).to_be_visible()
            if os.environ.get("F03_CHART_ONLY")!="1":
                page.get_by_role("button",name="Paper bots",exact=True).click()
                page.get_by_role("button",name="New bot",exact=True).click()
                instruments=page.get_by_role("combobox",name="Instrument",exact=True)
                assert instruments.locator("option").count()==10
                ids=instruments.locator("option").evaluate_all("(els)=>els.map(e=>e.value).filter(Boolean)")
                assert len(ids)==9
                market=page.get_by_role("combobox",name="Market",exact=True)
                market.select_option("oil")
                assert instruments.locator("option").count()==3
                market.select_option("")
                for instrument in ids:
                    instruments.select_option(instrument)
                    assert page.get_by_role("combobox",name="Strategy family",exact=True).input_value()
                    assert page.get_by_role("combobox",name="Timeframe",exact=True).input_value()
                instruments.select_option("synthetic.wti.1")
                assert page.get_by_role("combobox",name="Strategy family",exact=True).locator("option").count()==2
                capital=page.get_by_label("Virtual capital",exact=False)
                capital.fill("03200")
                expect(page.get_by_role("button",name="Create stopped bot",exact=True)).to_be_disabled()
                capital.fill("3200")
                page.get_by_role("button",name="Create stopped bot",exact=True).click()
                expect(page.locator(".bot-card")).to_have_count(5)
                page.get_by_role("button",name="New bot",exact=True).click()
                instruments.select_option("synthetic.gold.1")
                page.get_by_role("button",name="Create stopped bot",exact=True).click()
                expect(page.locator(".bot-card")).to_have_count(6)
                page.screenshot(path=out/"multimarket-desktop.jpg",type="jpeg",quality=82)
                # Independent render clock must expose stale discovery even with a hung transport.
                pending=[]
                page.route("**/api/v1/continuous?*",lambda route:pending.append(route))
                page.wait_for_timeout(12500)
                expect(page.get_by_text("Discovery is stale.",exact=False)).to_be_visible()
                page.unroute("**/api/v1/continuous?*")
                for route in pending:
                    route.abort()
                page.reload()
                page.get_by_role("button",name="Paper bots",exact=True).click()
                expect(page.locator(".bot-card")).to_have_count(6)
                page.set_viewport_size({"width":390,"height":844})
                assert page.locator("html").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
                page.screenshot(path=out/"multimarket-mobile.jpg",type="jpeg",quality=82)
                page.set_viewport_size({"width":1440,"height":1000})
            page.goto(origin+"/expert-picks")
            page.get_by_role("button", name="Notification preferences", exact=True).click()
            page.get_by_label("I consent to in-app opportunity notifications.").check()
            page.get_by_role("button", name="Enable in-app alerts", exact=True).click()
            expect(page.get_by_text("In-app alerts enabled for the saved subscription", exact=False)).to_be_visible()
            page.get_by_role("button", name="Run synthetic analysis", exact=True).click()
            cards = page.locator(".pick-card")
            expect(cards.first).to_be_visible()
            expect(page.get_by_text("Unread", exact=True).first).to_be_visible()
            count_before = page.get_by_role("button", name="Mark read", exact=True).count()
            page.get_by_role("button", name="Run synthetic analysis", exact=True).click()
            expect(page.get_by_role("button", name="Run synthetic analysis", exact=True)).to_be_enabled()
            assert count_before == page.get_by_role("button", name="Mark read", exact=True).count()
            page.get_by_role("button", name="Mark read", exact=True).first.click()
            expect(page.get_by_text("Read", exact=True).first).to_be_visible()
            cards.first.get_by_role("button", name="Copy Parameters", exact=True).click()
            for _ in range(20):
                if cards.first.get_by_role("button", name="Parameters copied", exact=True).count() or cards.first.locator("textarea").count():
                    break
                page.wait_for_timeout(100)
            assert cards.first.get_by_role("button", name="Parameters copied", exact=True).count() or cards.first.locator("textarea").count()
            cards.first.get_by_role("button", name="PAPER preview", exact=True).click()
            expect(page.get_by_role("region", name="PAPER parameter preview")).to_be_visible()
            page.get_by_role("button", name="Close preview", exact=True).click()
            cards.first.locator("summary").click()
            page.screenshot(path=out/"picks-desktop.jpg", type="jpeg", quality=82, animations="disabled")
            cards.first.get_by_role("link", name="View chart", exact=True).click()
            expect(page.get_by_role("link", name="Return to Expert Picks", exact=True)).to_be_visible()
            selector=page.get_by_role("combobox",name="Chart renderer",exact=True)
            expect(selector).to_be_visible()
            assert selector.input_value()=="classic"
            expect(page.locator('[aria-label="Synthetic high, low and close chart"]')).to_be_visible()
            visible_from=page.get_by_role("combobox",name="Visible from",exact=True)
            visible_to=page.get_by_role("combobox",name="Visible to",exact=True)
            selected=page.get_by_role("combobox",name="Selected observation",exact=True)
            visible_from.select_option(index=5)
            selected.select_option(index=7)
            initial=[visible_from.input_value(),visible_to.input_value()]
            host=page.locator('[aria-label="Synthetic high, low and close chart"]')
            box=host.bounding_box()
            cdp=page.context.new_cdp_session(page)
            cdp.send("Emulation.setTouchEmulationEnabled",{"enabled":True})
            x=box["x"]+box["width"]*0.7
            y=box["y"]+box["height"]*0.5
            cdp.send("Input.dispatchTouchEvent",{"type":"touchStart","touchPoints":[{"x":x,"y":y}]})
            for i in range(1,7):
                cdp.send("Input.dispatchTouchEvent",{"type":"touchMove","touchPoints":[{"x":x-i*25,"y":y}]})
                page.wait_for_timeout(16)
            cdp.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
            page.wait_for_timeout(800)
            cdp.send("Emulation.setTouchEmulationEnabled",{"enabled":False})
            assert initial!=[visible_from.input_value(),visible_to.input_value()]
            before=[visible_from.input_value(),visible_to.input_value(),selected.input_value()]
            chart_requests=[]
            page.on("request",lambda req: chart_requests.append(req.url) if "chart=true" in req.url else None)
            selector.select_option("astra")
            expect(page.locator('[aria-label="Astra synthetic HLC chart"]')).to_be_visible()
            assert before==[visible_from.input_value(),visible_to.input_value(),selected.input_value()], (before,[visible_from.input_value(),visible_to.input_value(),selected.input_value()])
            selector.select_option("classic")
            expect(page.locator('[aria-label="Synthetic high, low and close chart"]')).to_be_visible()
            assert before==[visible_from.input_value(),visible_to.input_value(),selected.input_value()], (before,[visible_from.input_value(),visible_to.input_value(),selected.input_value()])
            assert not chart_requests
            page.get_by_role("button",name="Switch to light theme",exact=True).click()
            assert page.locator("html").get_attribute("data-theme")=="light"
            selector.select_option("astra")
            expect(page.locator('[aria-label="Astra synthetic HLC chart"]')).to_be_visible()
            page.screenshot(path=out/"chart-light.jpg",type="jpeg",quality=82)
            page.get_by_role("button",name="Switch to dark theme",exact=True).click()
            page.set_viewport_size({"width":390,"height":844})
            selector.select_option("classic")
            expect(page.locator('[aria-label="Synthetic high, low and close chart"]')).to_be_visible()
            page.wait_for_timeout(300)
            assert before==[visible_from.input_value(),visible_to.input_value(),selected.input_value()]
            assert page.locator("html").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
            page.screenshot(path=out/"chart-mobile.jpg",type="jpeg",quality=82)
            page.set_viewport_size({"width":1440,"height":1000})
            page.get_by_role("link", name="Return to Expert Picks", exact=True).click()
            expect(cards.first).to_be_visible()
            stop(child)
            child = server()
            page.reload()
            expect(cards.first).to_be_visible()
            expect(page.get_by_text("Read", exact=True).first).to_be_visible()
            page.set_viewport_size({"width":390,"height":844})
            assert page.locator("html").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
            page.screenshot(path=out/"picks-mobile.jpg", type="jpeg", quality=82, animations="disabled")
            page.get_by_role("button", name="Use fixture 2", exact=True).click()
            expect(cards).to_have_count(0)
            expect(page.get_by_text("No notifications in this scope.", exact=True)).to_be_visible()
            assert not faults
            browser.close()
            print("Expert Picks publication, consent, deduplication, read state, preview, chart handoff, restart and tenant isolation passed")
    finally:
        stop(child)


if __name__ == "__main__":
    run()
