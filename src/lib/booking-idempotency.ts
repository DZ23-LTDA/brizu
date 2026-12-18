/** Reuse a key only while the exact public booking request stays the same. */
export type BookingAttempt = { payload: string; key: string };

export function keyForBookingAttempt(
  previous: BookingAttempt | null,
  payload: unknown,
  newKey: () => string,
): BookingAttempt {
  const serialized = JSON.stringify(payload);
  if (previous?.payload === serialized) return previous;
  return { payload: serialized, key: newKey() };
}
