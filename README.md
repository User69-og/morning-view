# Morning view

A page an operations lead can open at the start of the day. **Live: https://morning-view.pages.dev** It reads thirty days of usage for eight services and answers one question first: what should I look at before anything else?

![The first screen](docs/first-screen.png)

## Run it

You need Node 20 or newer. There is nothing to install.

```
npm start
```

Then open http://localhost:3000. If that port is busy, use `PORT=3001 npm start`.

Tests: `npm test` (44 tests, about a second).

The live site is the same code on Cloudflare Pages. `functions/api/[[route]].js` wraps the API code (`src/api.js`) as a Pages Function, and `public/` is the site. To publish it again: `npx wrangler pages deploy public --project-name morning-view`.

## What the page shows

1. **One sentence at the top.** Either "Look at search first." with the numbers behind it, or "Nothing needs a look this morning."
2. **Three numbers**, each chosen for a decision:
   - *Services to look at*: how many services are outside their normal range. Decides where to spend the ten minutes.
   - *Error rate, last 7 days*: total errors over total requests across everything in view, against the 7 days before. Decides whether reliability is moving.
   - *Spend, last 7 days*, against the 7 days before. Decides whether anything needs a cost conversation.
3. **A table of the services**, worst first, with the last 3 days of error rate and p95, each drawn as a dot against that service's own normal range, plus cost per 1,000 requests and spend.
4. **A filter by service**, plus a date range and a text search. Picking a service shows a chart of its error rate and its p95 with what normal looks like for it and the days it left that range. A link to the page keeps the filters, so a view can be sent to someone.
5. **Data notes** at the bottom: everything odd in the file and what I did about it.

## Accessibility

- Works with the keyboard alone. A skip link goes to the results, every control has a visible focus ring, and picking a service moves focus to its charts.
- Each chart can be stepped through day by day with the arrow keys (Home, End and Page Up/Down too), and every service has its daily figures as a plain table under "Show the daily figures as a table".
- Meaning is never carried by colour alone: a service that is getting worse also says "Getting worse", and each range bar has a text label such as "3.1%, normally 0.64%, above its normal range".
- Changes to the filters are announced to screen readers, and the page title carries the answer.
- Text and borders meet WCAG AA contrast (checked by calculation), controls are at least 44px high, and the layout holds at 320px wide and with larger text. A forced-colours mode is styled.
- Quick ranges (7 days, 14 days, all) and a Reset button that is only on when something has changed.

What I checked by hand, in Chrome: keyboard order, focus after each action, names of controls, sizes, and the layouts above. I did not test with a screen reader, so that part is by reading the markup, not by listening to it.

## Problems in the data and what I did

I read the file before writing any code. It has 241 rows for 8 services over 30 days, so there should be 240.

| Found | What I did | Why |
|---|---|---|
| `payments-api` on 12 Oct appears twice, identical | Kept one | Counting it twice adds a day of requests and spend that never happened |
| `search` on 9 Oct has a cost of -130.28 | Used 130.28 and marked the row as corrected | The size fits: 130.28 over that day's requests is within 4% of the service's usual cost per request. A sign flip is the likeliest cause. A negative that did not fit would be treated as unknown instead |
| `media-resize` on 5 Oct and `auth-api` on 15 Oct have no p95 | Kept the rows, left p95 out of every latency figure, showed a gap in the charts | Zero would make the service look fast, and copying a neighbour would invent a number. Requests, errors and spend for those days are fine and still count |
| One row on 19 Oct is labelled `Payments-API` | Counted it as `web-gateway` and marked it as inferred | Lower-casing the name gives `payments-api` two rows that day, and the numbers (588,035 requests, 46 ms) look nothing like it (about 90,000 requests, 180 ms). `web-gateway` is the only service with no row that day and the numbers match it. If I am wrong, `web-gateway` is missing a day and `payments-api` is untouched |
| One `ledger` row for 25 Oct sits after the 26 Oct rows | Sorted | Nothing else |
| Weekend traffic is about 60% of weekday traffic | Not an error, but it shapes the maths: rates are compared and not counts, and weeks are compared with whole weeks | A quiet Saturday should not read as an improvement |

Each of these has a test, including the cases where the rule should not act (a negative cost that does not fit, a mislabelled row that fits no service).

## How "look at this first" works

Each service is judged against its own earlier days, never against other services.

- Only rates are used: errors per request, p95, and cost per request.
- Normal is the median of the earlier days. The line above which it counts as worse is that median plus the largest of three margins: three robust standard deviations (from the median absolute deviation, so the very outliers being hunted do not stretch it), a relative margin (50% for errors, 40% for p95, 30% for cost) and a small absolute margin. The relative and absolute margins stop a very steady service from alarming over a trivial change.
- "Now" is the median of the last 3 days, so one odd day cannot flag a service. A single day that is far outside normal is still reported, as a spike.
- The day a service left its normal range is the start of the unbroken run, up to today, above the line. One dip back under the line is forgiven.
- "Still rising" uses the Theil-Sen slope over the last 14 days, which is not pulled around by a single spike.

On this data only `search` is flagged: error rate 3.1% against a normal 0.64% and p95 1,252 ms against 253 ms, outside its normal range since 22 October and still rising. The other seven are inside their lines. The nearest, `ledger`, has an error rate of 0.23% against a line of 0.30%.

## API

All JSON, all read-only.

| Endpoint | Returns |
|---|---|
| `GET /api/meta` | Services, regions, date range, row counts |
| `GET /api/overview?service=&from=&to=` | The sentence, the three numbers, and every service with its verdict and points |
| `GET /api/series?service=&from=&to=` | One service's days, its normal range, and the data notes that touch it |
| `GET /api/quality` | Everything found in the data and what was done |

Dates are `YYYY-MM-DD`. Dates outside the data are pulled back to it. An unknown service is a 404, an unreadable date or a reversed range is a 400.

## How it is built

- Node with no dependencies: `node:http` for the server, `node:test` for the tests. The page is plain HTML, CSS and JavaScript, and the charts are SVG drawn by hand.
- The file is read and cleaned once, when the server starts (about 1.5 ms). After that every request only reads from memory: 0.3 to 1.5 ms each on my machine, and the largest response is 22 KB.
- `src/clean.js` the data rules. `src/analyze.js` the checks and the numbers. `src/app.js` the HTTP layer. `public/` the page.

## Limits

- The margins (50%, 40%, 30%, three deviations) are judgment. Thirty days has one incident in it, so there is nothing to tune them against. They were checked the only way available: the one service that should be flagged is, and the others sit clear of their lines.
- "Normal" comes from a service's own earlier days. A service that has been bad for most of the month would look normal.
- p95 cannot be added or averaged across services, so there is no overall p95. It is shown per service only.
- Cost per request assumes cost follows traffic. That holds in this file.
- Moving the 19 Oct row is an inference, and it is labelled as one.
- Tested in Chrome. There is no dark mode. The data is read once at start, so a new file needs a restart.

## With more time

Let someone mark a known incident or maintenance day so it stops counting as "normal" for the days after it.
