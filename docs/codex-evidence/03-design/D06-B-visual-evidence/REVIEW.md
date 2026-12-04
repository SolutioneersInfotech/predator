# TradeAstra offline prototype

Start at **index.html** for the Command Center. Choose **Market Intelligence** for the chart, **Strategy Marketplace** to search the 50 research candidates and **Create bot** to step through the read-only review. **Settings** has the light-theme preview. No secrets, account login or market connection are needed.

If your browser restricts local file assets, serve the extracted folder on loopback from that folder and open http://127.0.0.1:8765/index.html.

```sh
python -m http.server 8765 --bind 127.0.0.1
```

Only the adjacent HTML, CSS and script are required. The views contain synthetic data baked into the review pages. They do not implement backend authorization, the Classic renderer, backtesting or trading. The provided local interactions change presentation state only. Owner approval is pending.

Choose **Expert Picks** in Workspace to review synthetic price levels, try local alert consent, copy parameters or preview a PAPER scenario. **Notifications** opens a fixture inbox. Only SMA and RSI have supplied series in the chart plate; the remaining header indicators show availability. Classic production parity is a Build gate.
