// The order state machine. Every legal move is in this table. Anything else is refused.
//
//   PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED
//      \---------\---------\--> CANCELLED
//
// For each move: who is allowed to make it.
const MOVES = {
  PLACED: {
    ACCEPTED: ['restaurant', 'admin'],
    CANCELLED: ['customer', 'restaurant', 'admin'],
  },
  ACCEPTED: {
    READY: ['restaurant', 'admin'],
    CANCELLED: ['customer', 'restaurant', 'admin'],
  },
  READY: {
    PICKED_UP: ['rider', 'admin'],
    CANCELLED: ['admin'], // the food is cooked, so only an admin can cancel now
  },
  PICKED_UP: {
    DELIVERED: ['rider', 'admin'],
  },
  DELIVERED: {},
  CANCELLED: {},
};

export const STATUSES = Object.keys(MOVES);
export const isFinished = (status) => status === 'DELIVERED' || status === 'CANCELLED';
export const isLegalMove = (from, to) => Boolean(MOVES[from]?.[to]);
export const mayMove = (role, from, to) => Boolean(MOVES[from]?.[to]?.includes(role));

// Who may look at an order.
export function canSee(order, user) {
  const same = (id) => Boolean(id) && String(id) === user.id;
  switch (user.role) {
    case 'admin': return true;
    case 'customer': return same(order.customer_id);
    case 'restaurant': return same(order.restaurant_id);
    case 'rider': return same(order.rider_id) || same(order.offer_rider_id);
    default: return false;
  }
}
