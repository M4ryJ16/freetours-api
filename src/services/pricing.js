// Single source of truth for booking prices.
//
// total = unitPrice (EUR per adult) x adults, minus the discount percentage
// applied to that total. Children, babies and pets are free. All amounts are
// rounded to cents.
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100

export function computeTotals({ unitPrice, quantity, discountPercentage }) {
  const subtotal = round2(Number(unitPrice) * Number(quantity))
  const pct = discountPercentage ? Number(discountPercentage) : 0
  const discountAmount = round2((subtotal * pct) / 100)
  return { subtotal, discountAmount, total: round2(subtotal - discountAmount) }
}

// SQL fragment: the best (highest %) active discount of tour `t`, as JSON.
// Usable as a column expression in any query that aliases tours as `t`.
export const BEST_DISCOUNT_SQL = `(
  SELECT jsonb_build_object(
    'id', d.id, 'title', d.title, 'description', d.description,
    'percentage', d.percentage::float8
  )
  FROM tour_discounts d
  WHERE d.tour_id = t.id AND d.is_active = true
  ORDER BY d.percentage DESC, d.created_at ASC
  LIMIT 1
)`

// Best active discount for a tour id, using any pg client/pool (so it can run
// inside a booking transaction).
export async function getBestDiscount(db, tourId) {
  const { rows } = await db.query(
    `SELECT title, percentage FROM tour_discounts
     WHERE tour_id = $1 AND is_active = true
     ORDER BY percentage DESC, created_at ASC
     LIMIT 1`,
    [tourId]
  )
  return rows[0] ?? null
}
