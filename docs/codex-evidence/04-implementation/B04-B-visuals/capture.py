import json, mimetypes, sys
from pathlib import Path
import re
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

stage, dist, out = sys.argv[1:]
dist, out = Path(dist), Path(out)
out.mkdir(parents=True, exist_ok=True)
origin = "https://tradeastra.invalid"
csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'"
times = [1735689600000 + 3600000 * i for i in range(75)]
bars = []
for i, t in enumerate(times):
    close = 96500 + i * 19 + ((i % 11) - 5) * 35
    bars.append(
        dict(
            time=t,
            open=close - (-1) ** i * 120,
            high=close + 180,
            low=close - 180,
            close=close,
            volume=25,
        )
    )
series = dict(
    timestamps=times,
    candles=bars,
    sma=[b["close"] for b in bars],
    emaFast=[b["close"] + 40 for b in bars],
    emaSlow=[b["close"] - 40 for b in bars],
    bb=[
        dict(middle=b["close"], upper=b["close"] + 320, lower=b["close"] - 320)
        for b in bars
    ],
    rsi=[42 + i % 20 for i in range(len(bars))],
    adx=[20 + i % 12 for i in range(len(bars))],
    atr=[300 + i for i in range(len(bars))],
    macd=dict(
        macd=[i % 11 for i in range(len(bars))],
        signal=[i % 7 for i in range(len(bars))],
        hist=[i % 11 - i % 7 for i in range(len(bars))],
    ),
)
calls = []
tenant = "a9b11c21-cec7-4e88-9902-e839ab3a3550"
account = "b2b11c21-cec7-4e88-9902-e839ab3a3550"


def session_reply(route, path):
    if stage != "session" or route.request.headers.get("authorization"):
        return route.fulfill(status=401, json={})
    if path == "/api/v1/session":
        return route.fulfill(
            json=dict(
                userId=account,
                tenantId=tenant,
                expiresAt="2099-01-01T00:00:00Z",
                sessionRevision="1",
                csrfToken="synthetic-fixture",
                permissions=["account.read", "catalog.read"],
            )
        )
    if path == "/api/v1/tenants":
        return route.fulfill(
            json=dict(
                items=[
                    dict(
                        tenantId=tenant,
                        displayName="Synthetic workspace",
                        state="active",
                    )
                ]
            )
        )
    if path == "/api/v1/modes/PAPER/accounts":
        return route.fulfill(
            json=dict(
                items=[
                    dict(
                        scope=dict(tenantId=tenant, accountId=account, mode="PAPER"),
                        providerId="fixture",
                        label="Synthetic paper account",
                        baseCurrency="USD",
                        positionMode="netted",
                        state="ready",
                        version="1",
                        permissions=["account.read"],
                    )
                ]
            )
        )
    if path == "/api/v1/modes/PAPER/capabilities":
        return route.fulfill(json=dict(items=[]))
    return route.fulfill(status=403, json={})


def handler(route):
    request = route.request
    url = urlparse(request.url)
    path = url.path
    headers = {"Content-Security-Policy": csp}
    if request.method == "GET" and url.hostname == "tradeastra.invalid":
        if request.resource_type == "document" and not path.startswith("/api/"):
            return route.fulfill(path=dist / "index.html", headers=headers)
        if (
            request.resource_type in ("script", "stylesheet", "image", "font")
            and ".." not in path
        ):
            file = dist / path.lstrip("/")
            if file.is_file():
                return route.fulfill(
                    path=file, content_type=mimetypes.guess_type(file.name)[0]
                )
    calls.append((request.method, path, url.query))
    if request.method != "GET":
        return route.fulfill(status=403, json={})
    if "/strategy/candles/" in path:
        return route.fulfill(json={"candles": bars})
    if "/commodities/indicators/" in path and path.endswith("/series"):
        return route.fulfill(json={"data": series})
    if "/commodities/indicators/" in path:
        return route.fulfill(
            json={
                "indicators": {
                    "price": bars[-1]["close"],
                    "high": bars[-1]["high"],
                    "low": bars[-1]["low"],
                    "rsi1h": 54.6,
                    "rsi4h": 51.2,
                    "rsi1d": 48.7,
                    "sma50": 96930,
                }
            }
        )
    if path.startswith("/api/v1/"):
        return session_reply(route, path)
    if path.startswith(
        (
            "/api/bots",
            "/api/platform-metrics",
            "/api/exchange",
            "/api/history",
            "/api/active-trades",
            "/api/delta",
        )
    ):
        return route.fulfill(status=403, json={})
    if "/analysis/signals/" in path:
        return route.fulfill(
            json={
                "success": True,
                "symbol": "BTCUSDT",
                "asOf": "2025-01-04T02:00:00Z",
                "timeframes": [],
                "overall": {"bias": "Neutral", "confidence": 45, "bestTimeframe": "1h"},
            }
        )
    if "/analysis/news/" in path:
        return route.fulfill(
            json={"symbol": "BTCUSDT", "asOf": "2025-01-04T02:00:00Z", "items": []}
        )
    if path == "/api/commodities":
        return route.fulfill(
            json=[
                dict(id=1, symbol="BTCUSDT", name="Bitcoin / USDT"),
                dict(id=2, symbol="ETHUSDT", name="Ether / USDT"),
            ]
        )
    if path == "/api/expert-picks":
        return route.fulfill(
            json=[
                dict(
                    id="fixture-pick",
                    commodity=dict(symbol="BTCUSDT", name="Bitcoin / USDT"),
                    signal="BUY",
                    timeframe="1h",
                    confidence="64",
                    entryPrice="98000.25",
                    stopLoss="97600.25",
                    takeProfit="98800.25",
                    expectedRoe=None,
                    reasoning="Synthetic opportunity for visual verification.",
                    createdAt="2025-01-04T02:00:00Z",
                    expiresAt="2099-01-01T00:00:00Z",
                )
            ]
        )
    if path.startswith("/api/"):
        return route.fulfill(json=[])
    return route.abort()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        executable_path="/usr/bin/chromium",
        args=[
            "--no-sandbox",
            "--disable-background-networking",
            "--disable-quic",
            "--no-proxy-server",
            "--host-resolver-rules=MAP * ~NOTFOUND",
        ],
    )
    routes = [("/", "desktop", 1440, 960), ("/", "mobile", 390, 844)]
    if stage == "after":
        routes.extend(
            [
                ("/analysis?commodity=BTCUSDT", "classic", 1440, 960),
                ("/analysis?commodity=BTCUSDT", "classic-mobile", 390, 844),
                ("/expert-picks", "expert-picks", 390, 844),
            ]
        )
    for path, name, w, h in routes:
        context = browser.new_context(
            viewport={"width": w, "height": h},
            reduced_motion="reduce",
            color_scheme="dark",
            service_workers="block",
        )
        context.route("**/*", handler)
        context.route_web_socket("**/*", lambda ws: ws.close())
        if stage in ("before", "after", "session"):
            context.add_init_script(
                """localStorage.setItem('user',JSON.stringify({id:'fixture-user',firstName:'Design reviewer',email:'fixture@example.invalid'})); localStorage.setItem('token','synthetic-offline-fixture')"""
            )
        page = context.new_page()
        page.set_default_timeout(7000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("pageerror", lambda e: print("Browser error", e, flush=True))
        page.goto(origin + path, wait_until="domcontentloaded")
        if stage == "before":
            page.get_by_text("Portfolio Value", exact=True).first.wait_for()
        else:
            title = (
                "Technical Analysis"
                if name.startswith("classic")
                else (
                    "Expert Picks"
                    if name == "expert-picks"
                    else "Workspace" if stage == "session" else "Command Center"
                )
            )
            page.get_by_role("heading", name=title, exact=True).first.wait_for(
                timeout=9000
            )
        if name.startswith("classic"):
            page.locator("canvas").first.wait_for()
            page.get_by_role("group", name="Timeframes").scroll_into_view_if_needed()
        if stage == "session":
            wallet = page.get_by_label("Paper account", exact=False)
            wallet.locator("option", has_text="Synthetic paper account").wait_for(
                state="attached"
            )
            wallet.select_option(account)
            page.wait_for_timeout(500)
        page.wait_for_timeout(350)
        print(
            stage,
            name,
            title if stage != "before" else "Dashboard",
            page.evaluate(
                "({ width: innerWidth, scroll: document.documentElement.scrollWidth })"
            ),
            errors,
        )
        page.screenshot(path=out / (stage + "-" + name + ".png"), animations="disabled")
        if stage != "before":
            assert not errors, errors
            assert page.evaluate(
                "document.documentElement.scrollWidth === innerWidth"
            ), name
            assert page.locator("main").evaluate(
                "e => e.scrollWidth <= e.clientWidth"
            ), name
            assert page.get_by_text("LIVE disabled", exact=True).first.is_visible()
        if stage == "after" and name in ("desktop", "mobile"):
            toggle = page.get_by_role("button", name="Switch to light theme")
            toggle.focus()
            page.keyboard.press("Enter")
            assert page.locator("html").get_attribute("data-theme") == "light"
            page.reload(wait_until="domcontentloaded")
            page.get_by_role("button", name="Switch to dark theme").wait_for()
            if name == "desktop":
                page.screenshot(path=out / "after-light.png", animations="disabled")
            if name == "mobile":
                menu = page.get_by_role("button", name="Open navigation")
                menu.focus()
                page.keyboard.press("Enter")
                dialog = page.get_by_role("dialog")
                dialog.wait_for()
                page.keyboard.press("Escape")
                dialog.wait_for(state="hidden")
                assert menu.evaluate("e => e === document.activeElement")
                menu.click()
                link = dialog.get_by_role("link", name="Expert Picks", exact=True)
            else:
                link = page.get_by_role(
                    "navigation", name="Workspace navigation"
                ).get_by_role("link", name="Expert Picks", exact=True)
            link.focus()
            page.keyboard.press("Enter")
            page.wait_for_url("**/expert-picks")
            page.get_by_role(
                "heading", name="Expert Picks", exact=True
            ).first.wait_for()
            assert page.locator("html").get_attribute("data-theme") == "light"
        if stage == "after" and name.startswith("classic"):
            for pattern in [
                r"^RSI ",
                r"^SMA ",
                r"^EMA ",
                r"^MACD$",
                r"^BB$",
                r"^ADX ",
                r"^ATR ",
            ]:
                control = (
                    page.get_by_role("group", name="Indicators")
                    .locator("button")
                    .filter(has_text=re.compile(pattern))
                )
                control.scroll_into_view_if_needed()
                assert control.is_visible(), pattern
                before = control.get_attribute("aria-pressed")
                control.focus()
                page.keyboard.press("Enter")
                assert control.get_attribute("aria-pressed") != before, pattern
            page.get_by_role("button", name="4H", exact=True).click()
            page.wait_for_timeout(300)
            assert any(
                "interval=4h" in query and "/strategy/candles/" in path
                for _, path, query in calls
            )
            assert page.get_by_text("Technical Indicators", exact=True).count() >= 1
        if stage == "after" and name == "expert-picks":
            assert page.get_by_text("Heuristic confidence", exact=True).is_visible()
            assert page.get_by_role("button", name="Copy Parameters").is_visible()
            page.get_by_role("link", name="Chart view").click()
            page.wait_for_url("**/analysis?commodity=BTCUSDT")
        if stage == "after" and name == "desktop":
            for href, heading in [
                ("/portfolio", "Portfolio"),
                ("/Automation-page", "Automation"),
            ]:
                page.goto(origin + href, wait_until="domcontentloaded")
                page.get_by_role("heading", name=heading, exact=True).wait_for()
                page.get_by_text("Unavailable", exact=True).wait_for()
            assert not any(
                path.startswith(("/api/exchange", "/api/bots", "/api/delta"))
                for _, path, _ in calls
            )
        if stage == "session":
            assert ("GET", "/api/v1/session", "") in calls
            assert any(
                "/api/v1/modes/PAPER/capabilities" == path for _, path, _ in calls
            )
            assert all(
                "/api/v1/" in path or not path.startswith("/api/")
                for _, path, _ in calls
            )
            assert not page.get_by_role("link", name="Expert Picks", exact=True).count()
            page.goto(origin + "/expert-picks", wait_until="domcontentloaded")
            page.get_by_text("This route requires a capability", exact=False).wait_for()
            assert all(
                "/api/v1/" in path or not path.startswith("/api/")
                for _, path, _ in calls
            )
        if stage != "before":
            assert not errors, errors
        context.close()
    browser.close()
