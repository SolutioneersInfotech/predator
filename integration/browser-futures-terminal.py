"""Exercise the paired fixture terminal through a real loopback Chromium browser."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def button(page, label):
    return page.get_by_role("button", name=label, exact=True)


def heading(page, label):
    return page.get_by_role("heading", name=label, exact=True)


def choose(page, market, contract, strategy, scenario="up"):
    page.get_by_label("Market", exact=True).select_option(market)
    page.get_by_label("Contract", exact=True).select_option(contract)
    page.get_by_label("Strategy", exact=True).select_option(strategy)
    page.get_by_label("Scenario", exact=True).select_option(scenario)


def navigate(page, title):
    opener = button(page, "Open navigation")
    if page.viewport_size["width"] <= 900:
        page.get_by_role("dialog").wait_for(state="hidden")
        opener.click()
        page.get_by_role("dialog").get_by_role("link", name=title, exact=True).click()
    else:
        page.get_by_role("navigation", name="Workspace navigation").get_by_role("link", name=title, exact=True).click()


def scroll_top(page):
    page.locator("main").evaluate("(element) => element.scrollTop = 0")


def screenshot(page, out, name):
    page.screenshot(path=out / (name + ".jpg"), type="jpeg", quality=78, animations="disabled")


def layout(page):
    assert page.locator("main").evaluate("(e) => e.scrollWidth <= e.clientWidth + 1")
    assert page.locator("html").evaluate("(e) => e.scrollWidth <= e.clientWidth + 1")


def run(origin, out, executable):
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=executable, headless=True,
            args=["--no-sandbox", "--disable-background-networking"])
        page = browser.new_page(viewport={"width": 1440, "height": 1000}, reduced_motion="reduce")
        page.set_default_timeout(12000)
        external = []
        failures = []
        page.on("request", lambda req: external.append(req.url)
                if urlsplit(req.url).netloc != urlsplit(origin).netloc else None)
        page.on("pageerror", lambda err: failures.append(str(err)))
        page.goto(origin + "/alpha-lab")
        button(page, "Use fixture 1").click()
        expect(heading(page, "Configure experiment")).to_be_visible()

        with page.expect_response(lambda r: "/futures/" in r.url and r.url.endswith("/catalogue")) as discovery:
            page.reload()
        contracts = discovery.value.json()["contracts"]
        displayed = []
        for market in sorted(set(contract["market"] for contract in contracts)):
            page.get_by_label("Market", exact=True).select_option(market)
            options = page.get_by_label("Contract", exact=True).locator("option").evaluate_all(
                "(items) => items.map(x => x.value).filter(Boolean)"
            )
            displayed += options
        assert sorted(displayed) == sorted(contract["contractId"] for contract in contracts)
        assert len(displayed) == 8
        choose(page, "oil", "synthetic.wti.1", "TA-002.futures@1")
        expect(page.get_by_label("Strategy", exact=True).locator("option")).to_have_count(2)
        expect(page.get_by_text("Signed prices", exact=True)).to_be_visible()
        choose(page, "equity-index", "synthetic.sp500.1", "TA-003.futures@1")
        expect(page.get_by_text("long · flat")).to_be_visible()
        expect(page.get_by_text("1× fixed")).to_be_visible()
        expect(page.get_by_label("Scenario", exact=True).locator("option")).to_have_count(3)
        choose(page, "metals", "synthetic.gold.1", "TA-002.futures@1")
        button(page, "Submit backtest").click()
        button(page, "Run remaining events").click()
        expect(heading(page, "Backtest result")).to_be_visible(timeout=30000)
        expect(page.get_by_role("figure", name="Equity chart")).to_be_visible()
        expect(page.get_by_role("figure", name="Drawdown chart")).to_be_visible()
        expect(page.get_by_role("table").get_by_text("buy", exact=True).first).to_be_visible()
        layout(page)
        screenshot(page, out, "alpha-desktop")
        button(page, "Next page").click()
        expect(page.get_by_role("table").get_by_text("sell", exact=True).first).to_be_visible()
        button(page, "Previous page").click()
        expect(page.get_by_role("table").get_by_text("buy", exact=True).first).to_be_visible()
        button(page, "Show equity samples").click()
        expect(page.get_by_role("region", name="Equity sample values")).to_be_visible()
        button(page, "Hide equity samples").click()
        heading(page, "Confirmed fills").scroll_into_view_if_needed()
        screenshot(page, out, "alpha-ledger-desktop")

        page.get_by_label("Scenario", exact=True).select_option("down")
        button(page, "Submit backtest").click()
        expect(page.get_by_text("queued", exact=True)).to_be_visible()
        button(page, "Cancel backtest").click()
        expect(page.get_by_text("canceled", exact=True)).to_be_visible()

        navigate(page, "Automation Studio")
        choose(page, "crypto", "synthetic.crypto.1", "TA-001.futures@1")
        page.clock.install()
        button(page, "Preview deployment").click()
        expect(button(page, "Confirm stopped bot")).to_be_enabled()
        page.clock.fast_forward(301_000)
        expect(page.get_by_text("This preview expired.", exact=False)).to_be_visible()
        expect(button(page, "Confirm stopped bot")).to_be_disabled()
        page.clock.set_system_time(datetime.now(timezone.utc))
        button(page, "Discard preview").click()
        button(page, "Preview deployment").click()
        expect(button(page, "Confirm stopped bot")).to_be_enabled()
        button(page, "Confirm stopped bot").click()
        expect(page.get_by_text("stopped", exact=True)).to_be_visible()
        expect(button(page, "Run remaining events")).to_have_count(0)
        button(page, "Start entries").click()
        progress = page.locator("progress")
        cursor = 0
        for count in [16, 16, 16, 16, 16, 14]:
            page.get_by_label("Events per batch").fill(str(count))
            button(page, "Advance one batch").click()
            cursor += count
            expect(progress).to_have_attribute("value", str(cursor), timeout=15000)
        expect(page.get_by_role("table").get_by_text("buy", exact=True).first).to_be_visible()
        button(page, "Pause entries").click()
        expect(page.get_by_text("paused", exact=True)).to_be_visible()
        expect(page.get_by_text("Protective exits still process", exact=False)).to_be_visible()
        scroll_top(page)
        screenshot(page, out, "automation-paused-desktop")

        navigate(page, "Portfolio Intelligence")
        expect(page.get_by_role("table").get_by_text("Long", exact=True)).to_be_visible()
        screenshot(page, out, "portfolio-desktop")
        page.set_viewport_size({"width": 390, "height": 844})
        navigate(page, "Risk Guardian")
        expect(heading(page, "Margin & liquidation")).to_be_visible()
        expect(page.get_by_text("Next funding cut")).to_be_visible()
        layout(page)
        screenshot(page, out, "risk-mobile")
        navigate(page, "Profit Manager")
        expect(heading(page, "ATR protection")).to_be_visible()
        expect(page.get_by_text("Stop armed", exact=True)).to_be_visible()

        navigate(page, "Automation Studio")
        button(page, "Run remaining events").click()
        expect(page.get_by_text("The synthetic event stream is exhausted.", exact=False)).to_be_visible(timeout=30000)
        expect(page.get_by_text("paused", exact=True)).to_be_visible()
        button(page, "Next page").click()
        expect(page.get_by_role("table").get_by_text("sell", exact=True).first).to_be_visible()

        navigate(page, "Flight Recorder")
        expect(heading(page, "Audit events")).to_be_visible()
        button(page, "Next page").click()
        expect(page.get_by_text("Page 2", exact=True)).to_be_visible()
        layout(page)
        screenshot(page, out, "recorder-mobile")
        page.get_by_label("Audit mode").select_option("BACKTEST")
        expect(page.get_by_label("Audit resource").locator("option")).to_have_count(2)
        expect(page.get_by_text("Page 1", exact=True)).to_be_visible()

        # A reload restores server state without starting a batch. Theme survives reload.
        button(page, "Switch to light theme").click()
        page.reload()
        expect(button(page, "Switch to dark theme")).to_be_visible()
        expect(heading(page, "Audit events")).to_be_visible()
        button(page, "Use fixture 2").click()
        expect(page.get_by_text("No futures resource in this mode.")).to_be_visible()
        expect(heading(page, "Audit events")).to_have_count(0)
        navigate(page, "Alpha Lab")
        expect(page.get_by_text("No futures backtest has been submitted.")).to_be_visible()
        button(page, "CR-01 spot").click()
        expect(page.get_by_text("CR-01", exact=False).first).to_be_visible()
        navigate(page, "Technical Analysis")
        expect(page.get_by_text("This route has no authorized feed or service", exact=False)).to_be_visible()
        navigate(page, "Expert Picks")
        expect(page.get_by_text("This route has no authorized feed or service", exact=False)).to_be_visible()
        assert not external, external
        assert not failures, failures
        print("Chromium passed futures replay, paused protection, pagination, scope, theme and responsive navigation")
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", default="http://127.0.0.1:35625")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--chromium")
    args = parser.parse_args()
    run(args.origin, args.output, args.chromium)
