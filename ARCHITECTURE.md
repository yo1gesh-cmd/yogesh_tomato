# Architecture

This page shows the parts, the data and the trade-offs. For a step-by-step explanation of dispatch, late accepts and location writes, read [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md).

## Diagram

```mermaid
flowchart LR
  C[Customer] --> H[Caddy, HTTPS]
  R[Restaurant] --> H
  D[Rider] --> H
  P[Payment company] --> H

  subgraph app[One Node.js app]
    API[Express API]
    LOC[Location store]
    W[Dispatch worker]
    T[Live tracking, SSE]
    S[AI support]
  end

  H --> API
  API --> LOC
  API --> S
  API --> T
  S -. asks .-> G[Groq]

  API --> M[(MongoDB)]
  LOC -- one bulk write a second --> M
  M -- jobs --> W
  W -- offers --> M
  M --> T
```

The live version runs on one AWS EC2 server with Docker: Caddy, the app and MongoDB. Only Caddy can be reached from the internet.

## What happens to an order

1. The customer places an order with an `Idempotency-Key`. It is saved as `PLACED`.
2. The payment company sends a signed event. The order is marked as paid.
3. The restaurant accepts it, cooks, and marks it `READY`. The same transaction saves a job in the queue.
4. The worker takes the job, finds the nearest free rider, and makes an offer that is open for 30 seconds.
5. The rider accepts. If not, the offer is closed and the next rider is asked.
6. The rider picks up and delivers. The customer watches the whole way through SSE.

The web request in step 3 only saves the job. All rider searching happens in the worker.

## Modules

| Folder in `src/` | Job |
|---|---|
| `auth/` | Register, log in, make the admin |
| `orders/` | Orders and the table of legal status moves |
| `payments/` | Check the signature, handle each event once |
| `riders/` | Rider locations and rider addresses |
| `dispatch/` | Queue, worker, offers, choosing a rider, surge |
| `tracking/` | Live stream and ETA |
| `support/` | AI support, its two tools, and the check on its answers |
| `ops/` | Delay reasons and the admin reports |
| `eval/` | Test hook, only on when `EVAL_HOOKS=true` |

## Data model

A rider or restaurant has the same id in `users` and in its own collection.

| Collection | One document is | Important fields |
|---|---|---|
| `users` | a login | `email`, `password_hash`, `role`, `address` |
| `restaurants` | a restaurant | `location`, `menu`, `prep_minutes` |
| `riders` | a rider's seats | `capacity`, `free_seats` |
| `rider_locations` | a rider's newest place | `location`, `last_ping_at` |
| `orders` | an order | `status`, `total`, `customer_id`, `restaurant_id`, `rider_id`, `offer_id`, `payment_status`, `history` |
| `offers` | one question to one rider | `order_id`, `rider_id`, `status`, `expires_at` |
| `jobs` | an order waiting for a rider | `run_at`, `locked_by` |
| `payment_events` | a payment event we have handled | the event id is the `_id` |

```mermaid
erDiagram
  USER ||--o{ ORDER : places
  RESTAURANT ||--o{ ORDER : cooks
  RIDER |o--o{ ORDER : delivers
  RIDER ||--|| RIDER_LOCATION : "is at"
  ORDER ||--o{ OFFER : "is offered in"
  RIDER ||--o{ OFFER : gets
  ORDER ||--o| JOB : "waits in"
  ORDER ||--o{ PAYMENT_EVENT : "is paid by"
```

These indexes protect the rules, not only the speed:

| Index | Rule |
|---|---|
| `orders`: customer + idempotency key, unique | The same request never makes two orders |
| `offers`: one `PENDING` per order, unique | An order is offered to one rider at a time |
| `offers`: one `ACCEPTED` per order, unique | An order never has two riders |
| `payment_events`: `_id` | The same payment event is used once |
| `rider_locations`: `2dsphere` | Finds the nearest riders quickly |

## Trade-offs

| We chose | Instead of | Good | Bad |
|---|---|---|---|
| MongoDB for everything | Adding Redis | One database to run. An order and its job are saved together, so no order is forgotten. | Redis would handle many more location writes. Only `locationStore.js` would need to change. |
| Saving pings once a second, together | Writing each ping at once | Few database writes | A crash can lose about one second of pings. The next ping comes within 5 seconds. |
| Taking a rider's seat when we make the offer | Taking it when they accept | A rider can never go over capacity | A rider who ignores an offer blocks one seat for 30 seconds |
| Transactions | Several separate writes | A crash never leaves half a change | MongoDB must run as a replica set, and each step costs a little more |
| SSE for live tracking | WebSocket | Simple, normal HTTP, and browsers reconnect by themselves | Works in one direction only, which is all that tracking needs |
| One app with clear modules | Many small services | Easy to run, test and explain | The API and the worker cannot grow separately without a small change |
| Checking every AI answer with code | Trusting the AI | No invented status | A good AI answer is sometimes thrown away, and a fixed sentence is sent |
| ETA from distance and speed | A maps service | Free, fast and works offline | Does not know about traffic |
| One server | Several servers | Cheap and simple | If the server stops, the app stops, and there are no automatic backups |

## Growing past one server

The app can already run as several copies: jobs, offers and statuses live in MongoDB, and the tests for dispatch races use two copies. These would come next:

1. Move MongoDB to its own servers, with real copies and backups.
2. Keep rate limit counts in a shared place. Today each copy counts on its own.
3. Move locations to Redis GEO if one MongoDB cannot keep up.
