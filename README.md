# Tomato

The backend of a food delivery app. When food is ready, Tomato asks the nearest free rider. It never gives one order to two riders, and it never gives a rider more than they can carry. Customers watch the rider move, with an ETA.

**Built with:** Node.js, Express, MongoDB (Mongoose), JWT and the Groq API.

- **Live app:** https://yogesh-tomato.duckdns.org ([API docs](https://yogesh-tomato.duckdns.org/docs), [health](https://yogesh-tomato.duckdns.org/health))
- Diagram, data model and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md)
- How dispatch, late accepts and location writes work: [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md)

**On this page:** [Feature status](#feature-status) · [Test logins](#test-logins) · [Run it](#run-it) · [Test it](#test-it) · [Settings](#settings) · [AI usage log](#ai-usage-log)

## Feature status

| | Feature | Status | Where |
|---|---|---|---|
| M1 | Login, 4 roles, input checks, one error format | Done | `src/auth`, `src/lib` |
| M2 | Order steps, cancel rules, idempotent orders | Done | `src/orders` |
| M3 | Rider locations, offline after 60 seconds | Done | `src/riders/locationStore.js` |
| M4 | Nearest rider, 30 second offers, safe in parallel | Done | `src/dispatch` |
| M5 | Live tracking with ETA (SSE) | Done | `src/tracking` |
| M6 | Signed payment webhook, each event used once | Done | `src/payments` |
| M7 | AI support with tools, delay reasons for ops | Done | `src/support`, `src/ops` |
| G1 | Tests for dispatch races | Done | `tests/dispatch.test.js` |
| G2 | Simulator with 200 orders and 100 moving riders | Done | `scripts/simulate.js` |
| Bonus | Two orders on one route to one rider | Done | `src/dispatch/pickRiders.js` |
| Bonus | Surge: a wider search when it is busy | Done | `src/dispatch/surge.js` |
| Bonus | Rate limiting | Done | `src/lib/rateLimit.js` |
| Optional | Frontend | Not built | Use `/docs` |

**Load test on the live server:** 300 orders and 100 riders, all delivered in 82.4 seconds, with 0 double assignments.

Known limits: refunds are only marked, no money moves. An order stays with its rider if the rider goes offline after accepting. The ETA does not know about traffic.

## Test logins

**The quick way:** this makes new test users and gives you a ready token for each one.

```bash
curl -X POST https://yogesh-tomato.duckdns.org/api/eval/actors \
  -H "Content-Type: application/json" \
  -d '{"riders": 2, "restaurants": 1, "customers": 1, "near": {"lat": 28.6139, "lng": 77.209}, "rider_capacity": 2}'
```

**With email and password:** send one of these to `POST /api/auth/login`. The password is `tomato-demo-1` for all three.

| Role | Email |
|---|---|
| Customer | `customer@demo.tomato.test` |
| Restaurant | `restaurant@demo.tomato.test` |
| Rider | `rider@demo.tomato.test` |

In `/docs`, press **Authorize** and paste the token. A rider must send a location before getting offers. To make these logins on your own server, run `node scripts/demoLogins.js --url=http://localhost:3000`.

There is no public admin login, because an admin can change every order. The admin comes from `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`.

## Run it

You need Docker.

```bash
docker compose up --build
```

Then open http://localhost:3000/docs.

To run it without Docker for the app, you need Node.js 22 and a MongoDB **replica set** (transactions need one):

```bash
docker compose up -d mongo
cp .env.example .env      # then set JWT_SECRET
npm install
npm run dev
```

If you start only `mongo` this way, the address in `.env.example` works as it is.

## Test it

```bash
npm test                                         # needs MongoDB on port 27017
npm run simulate                                 # 200 orders, 100 moving riders
npm run simulate -- --orders=300 --seconds=120   # the load test from the brief
npm run simulate -- --url=https://your-app.example.com
```

The simulator needs a running server with `EVAL_HOOKS=true`. While it runs, it places every order twice, taps "accept" twice, and lets other riders try to steal offers. It ends with `PASS` or `FAIL`.

## Main addresses

| What | Address | Who |
|---|---|---|
| Place an order | `POST /api/orders` with an `Idempotency-Key` header | customer |
| See an order | `GET /api/orders/:id` | people in the order |
| Move an order | `POST /api/orders/:id/status` with `{"status": "READY"}` | restaurant, rider, customer, admin |
| Watch it live | `GET /api/orders/:id/track` (SSE) | people in the order |
| Send my location | `POST /api/riders/:id/location` with `{"lat", "lng"}` | rider |
| My offers | `GET /api/riders/:id/offers` | rider |
| Accept an offer | `POST /api/riders/:id/offers/:offerId/accept` | rider |
| Payment event | `POST /api/payments/webhook` | payment company |
| Ask for help | `POST /api/support/ask` with `{"question"}` | everyone |
| Late orders by reason | `GET /api/ops/delays` | admin |
| Surge level | `GET /api/ops/surge?lat=..&lng=..` | admin |
| Make test users | `POST /api/eval/actors` | open, only when `EVAL_HOOKS=true` |

Every error looks the same:

```json
{ "error": { "code": "ILLEGAL_TRANSITION", "message": "An order cannot go from PLACED to READY" } }
```

## Order steps

```
PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED
```

- A restaurant can accept only after the payment has arrived.
- The customer or the restaurant can cancel while the order is `PLACED` or `ACCEPTED`.
- When it is `READY`, only an admin can cancel. After pick up, nobody can.
- If a paid order is cancelled, `payment_status` becomes `REFUND_DUE`.

## Live tracking (SSE)

```bash
curl -N -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/orders/$ID/track
```

```
event: location
data: {"type":"location","order_id":"...","status":"PICKED_UP","rider":{"id":"...","online":true,"location":{"lat":28.61,"lng":77.2}},"location":{"lat":28.61,"lng":77.2},"eta_minutes":7,"eta_seconds":398}
```

Events: `snapshot` (first), `status`, `rider_assigned`, `location`, `eta` (every 15 seconds when it is quiet) and `end` (last). In a browser, use `new EventSource(url + '?token=' + token)`, and close it when `end` arrives.

## Settings

All settings are in [.env.example](.env.example). A live server needs at least `MONGO_URL`, `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET` and `NODE_ENV=production`. Set `TRUST_PROXY=1` when the host puts a proxy in front, as most do.

`EVAL_HOOKS=true` lets anyone make test users. Turn it on for testing and off for real use.

## Put it online

**AWS EC2 (what we use):** the app, MongoDB and HTTPS on one server. Follow [docs/DEPLOY_AWS.md](docs/DEPLOY_AWS.md).

**Render and MongoDB Atlas (free, but slower):**

1. In [MongoDB Atlas](https://cloud.mongodb.com), make a free cluster and a database user. Under **Network Access**, allow `0.0.0.0/0`, because a free Render app has no fixed address of its own. Use a long random password.
2. Copy the connection string (`mongodb+srv://...`). Put in the password, and add `tomato` before the `?` as the database name.
3. In [Render](https://dashboard.render.com), choose **New > Blueprint** and pick this repository. Render reads `render.yaml` and asks for `MONGO_URL`, `ADMIN_EMAIL` and `GROQ_API_KEY`.
4. Open `https://<your app>.onrender.com/health`. It should say `{"ok":true}`.

Two limits of the free plans: Render puts the app to sleep after 15 quiet minutes, and it needs about a minute to wake up, so open `/health` before a demo or a test. Atlas slows down above 100 database operations a second.

## Folders

```
src/
  auth/         register, login
  orders/       orders and the status rules (orderRules.js)
  payments/     webhook and signature check
  riders/       locations (locationStore.js) and rider addresses
  dispatch/     queue, worker, offers, choosing a rider, surge
  tracking/     live stream and ETA
  support/      AI support
  ops/          delay reasons and reports
  eval/         test hook
scripts/        simulator, demo logins
deploy/         setup for one live server (HTTPS, app, MongoDB)
tests/          each test file starts a real server with its own database
```

## AI usage log

- Tool: Claude (Claude Code)
- Used for: writing the code, tests and docs, and help with deployment
- Checked by: automated tests, and a load test on the live server (300 orders, 0 double assignments)
