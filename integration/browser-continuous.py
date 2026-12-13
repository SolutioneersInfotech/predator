"""Run only with a fresh disposable database and the paired offline demo build."""
import os
import socket
import subprocess
import time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

port = int(os.environ["B11_PORT"])
origin = f"http://127.0.0.1:{port}"
out = Path(os.environ["B11_BROWSER_OUT"])
out.mkdir(parents=True, exist_ok=True)
processes = []


def launch(*args):
    proc = subprocess.Popen(["node", "--import", "tsx", *args])
    processes.append(proc)
    return proc


def server():
    proc = launch("src/demo/server.ts")
    for _ in range(100):
        assert proc.poll() is None
        try:
            socket.create_connection(("127.0.0.1", port), .1).close()
            return proc
        except OSError:
            time.sleep(.2)
    raise RuntimeError("demo startup timeout")


def stop(proc):
    if proc.poll() is None:
        proc.terminate()
        proc.wait(timeout=20)


def button(scope, name):
    return scope.get_by_role("button", name=name, exact=True)


def capture(page, name):
    page.locator("main").evaluate("(e)=>e.scrollTop=0")
    page.wait_for_timeout(300)
    for el in ("main", "html"):
        assert page.locator(el).evaluate("(e)=>e.scrollWidth<=e.clientWidth+1"), el
    page.screenshot(path=out/(name+".jpg"), type="jpeg", quality=82, animations="disabled")


def run():
    assert os.environ.get("B132B_OFFLINE_PAPER") == "1"
    api = server()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("B11_CHROMIUM","/usr/bin/chromium"),
            args=["--no-sandbox","--disable-background-networking"])
        page = browser.new_page(viewport={"width":1440,"height":1080},reduced_motion="reduce")
        page.set_default_timeout(18000)
        page.route("**/*",lambda route: route.continue_() if route.request.url.startswith(origin+"/") else route.abort())
        faults = []
        page.on("pageerror",lambda exc:faults.append(type(exc).__name__))
        page.goto(origin+"/Automation-page")
        button(page,"Use fixture 1").click()
        button(page,"Paper bots").click()
        cards = page.locator(".bot-card")
        families = ["Trend Rider","Channel Breaker","Volatility Shield","Range Master"]
        try:
            for i, family in enumerate(families):
                if i:
                    button(page,"New bot").click()
                page.get_by_role("combobox",name="Strategy family",exact=True).select_option(label=family)
                page.get_by_role("combobox",name="Timeframe",exact=True).select_option("5m")
                page.get_by_role("combobox",name="Mock scenario",exact=True).select_option(["up","down","up","rangeHigh"][i])
                button(page,"Create stopped bot").click()
                expect(cards).to_have_count(i+1)
                card=page.get_by_role("article",name=family,exact=True)
                button(card,"Start").click()
                expect(button(card,"Pause")).to_be_enabled()
            worker=launch("src/derivatives/continuous/cli.ts","dashboard-worker")
            def wait_cut(cut):
                for _ in range(110):
                    items=page.evaluate("""async()=>{
                        const session=await (await fetch('/api/v1/session')).json();
                        const result=await fetch('/api/v1/continuous',{headers:{'X-CSRF-Token':session.csrfToken}});
                        if(!result.ok) throw Error('Dashboard read failed');
                        return (await result.json()).items;
                    }""")
                    if len(items)==4 and min(x["cursor"] for x in items)>=cut:
                        return items
                    page.wait_for_timeout(500)
                raise RuntimeError("worker did not advance")
            items=wait_cut(18)
            if os.environ.get("B14_OPS_DIR"):
                assert page.evaluate("async()=> (await fetch('/_demo/ready')).status")==200
            stop(worker)
            assert all(abs(x["lots"])==4 for x in items)
            for family in families:
                card=page.get_by_role("article",name=family,exact=True)
                button(card,"Pause").click()
                expect(button(card,"Resume")).to_be_enabled()
            stop(api)
            api=server()
            page.reload()
            button(page,"Paper bots").click()
            expect(button(page,"Resume")).to_have_count(4)
            worker=launch("src/derivatives/continuous/cli.ts","dashboard-worker")
            items=wait_cut(24)
            stop(worker)
            assert all(x["state"]=="paused" and x["lots"]==0 and x["fillCount"]==4 and
                       x["orders"][0]["reason"]=="protection" for x in items)
            expect(cards.filter(has_text="fixture complete")).to_have_count(4)
            expect(page.get_by_text("0.24024564",exact=True)).to_have_count(2)
            capture(page,"comparison")
            button(cards.first,"Details").click()
            expect(cards.first.get_by_text("protection",exact=True)).to_be_visible()
            capture(page,"details")
            button(cards.first,"Details").click()
            page.set_viewport_size({"width":390,"height":844})
            capture(page,"mobile")
            button(cards.first,"Resume").click()
            expect(button(cards.first,"Pause")).to_be_enabled()
            button(cards.first,"Stop").click()
            expect(button(cards.first,"Start")).to_be_enabled()
            button(page,"Use fixture 2").click()
            button(page,"Paper bots").click()
            expect(page.get_by_text("Create a bot to compare",exact=False)).to_be_visible()
            expect(cards).to_have_count(0)
            assert not faults
            if os.environ.get("B14_OPS_DIR"):
                ops=Path(os.environ["B14_OPS_DIR"])
                (ops/"stop-worker").write_text("")
                worker=launch("src/derivatives/continuous/cli.ts","dashboard-worker")
                worker.wait(timeout=20)
                (ops/"stop-api").write_text("")
                api.wait(timeout=20)
                assert api.returncode==0 and worker.returncode==0
                print("Operational stop sentinels released API and worker")
            print("Four bots, lifecycle, restart, tenant isolation, precision and responsive layouts passed")
        except Exception:
            page.screenshot(path=out/"debug.jpg",type="jpeg")
            raise
        finally:
            browser.close()


if __name__=="__main__":
    try:
        run()
    finally:
        for child in reversed(processes):
            stop(child)
