# How Tomato works

## The big picture

```
 customer / restaurant / rider
            |
       Express API ------------------> MongoDB
            |                            |
            | order is READY             |  orders, offers, riders,
            +--> job in the queue -----> |  rider_locations, jobs,
                                         |  payment_events
       dispatch worker <--- takes jobs --+
            |
            +--> makes an offer for the nearest free rider
```

One program runs the API, the worker and live tracking. The worker runs beside the API, never inside a request. You can run several copies: they share work through MongoDB, not through memory.

## How do we prevent double assignment?

There are three locks. Each one is enough for its own job.

**1. The order can be won only once.** Accepting an offer runs this update:

> Find the order where `status` is `READY`, `rider_id` is empty and `offer_id` is this offer. Set `rider_id`.

MongoDB changes one document at a time. The first request finds the order and fills `rider_id`. The second finds nothing, because `rider_id` is no longer empty.

**2. A seat is taken when we ask, not when the rider accepts.** Each rider has `free_seats`. Making an offer runs "take one seat, only if `free_seats` is above 0". A rider with 2 seats can therefore never hold more than 2 offers and orders together. The seat comes back when the offer closes or the order ends.

**3. The database refuses doubles.** Unique indexes allow only one open offer and one accepted offer per order. Even a bug in our code could not save a second one.

The offer, the order and the seat change in one **transaction**: all of them change, or none do. If the server crashes in the middle, nothing is half done.

Code: `src/dispatch/offers.js`. Tests: `tests/dispatch.test.js`, with two servers on one database.

## What happens when a rider accepts after the timeout?

They get `409 OFFER_EXPIRED`, and nothing changes.

The accept looks for an offer that is still `PENDING` **and** has `expires_at` in the future. So it fails from the first moment after 30 seconds, even if the cleanup has not run yet.

The cleanup runs once a second. It marks the offer `EXPIRED`, gives the seat back, and puts the order in the queue again. The worker then asks the next nearest rider. If an accept and the cleanup happen together, both want to change the same offer from `PENDING`, and only one can.

When everyone near has been asked, a new round starts and they can be asked again.

## How do location writes scale?

At 10,000 riders and one ping every 5 seconds, we get 2,000 pings a second. We do four things:

1. A ping only goes into memory. The request does no database work.
2. Once a second, all new pings are written with **one** bulk write. The dispatch search also saves waiting pings first, so it always sees the newest ones.
3. There is one small document per rider, and it is overwritten. The collection does not grow.
4. Locations have their own collection, so pings never get in the way of orders or seats.

If the app crashes, we can lose about a second of pings. The next ping comes within 5 seconds, so that is fine.

"Nearest rider" uses MongoDB's `2dsphere` map index. Offline riders need no cleanup job: the search only takes riders whose last ping is less than 60 seconds old.

Next step if the city grows a lot: move locations to Redis GEO. Only `src/riders/locationStore.js` would change.

## How do we keep database calls low?

A small database plan allows few calls a second, so we avoid calls we do not need:

- Riders ask for offers all the time. We collect everyone who asked within a quarter of a second and read all their offers with one query.
- All open tracking streams share one loop, so 1,000 watchers cost the same few queries as one.
- A rider's newest ping is kept in memory for 6 seconds, so an ETA often needs no extra read.

## The queue

The queue is a MongoDB collection with one job per order. The job is saved in the same transaction that makes the order `READY`, so an order can never be ready but forgotten.

A worker takes a job by moving its time 15 seconds ahead. If that worker crashes, the job becomes due again and another worker takes it.

## Choosing a rider

1. Find online riders with a free seat within 5 km, nearest first. Riders heard from in the last 15 seconds come first. A rider who has been silent for 15 to 60 seconds may already be gone, so we ask them only if nobody else is free.
2. **Batching:** if one of them is already collecting an order from the same place, going to about the same area, that rider goes first. They may be at most 1 km farther away than the nearest rider.
3. **Surge:** if there are 2 or more waiting orders per free rider, search within 8 km.

## ETA

We take the rider's real position and walk through all of the rider's stops: collect the food first, then the nearest drop. We use 20 km/h and add 30% because roads are not straight. The second customer of a batch therefore sees a longer and honest ETA. We do not use live traffic.

## Payments

1. Check the signature on the exact bytes we received. A forged event stops here.
2. Refuse events older than 5 minutes. This stops someone sending an old copy.
3. Save the event id as the document's `_id`, in the same transaction that marks the order as paid. The same event again finds the id already there and changes nothing. We answer 200, because payment companies send events again until they get a 200.
4. The amount must be equal to the order total.

## AI support

The AI may use two tools: `get_order_status` and `get_delay_reason`. The server decides which order they read, so a trick question cannot open somebody else's order.

Before we send an AI answer, code checks it. It must name the real status and no other, and every number must come from a tool. If the check fails, or Groq is down, we send a fixed sentence made from the same facts.

The delay reason does not come from AI. We compare the time each step took with the time it should take, and the slowest step is the reason. Ops see the same reasons in `/api/ops/delays`.

## Limits we know about

- Rate limits are counted in memory, so each copy of the app counts on its own.
- If a rider goes offline after accepting, the order stays with them. Support and ops see `RIDER_OFFLINE`, but there is no automatic move to another rider.
- Refunds are only marked (`REFUND_DUE`). No money moves, because the payment company is a pretend one.
