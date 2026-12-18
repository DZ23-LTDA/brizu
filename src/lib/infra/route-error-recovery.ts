export async function recoverFailedRoute({
  invalidate,
  reset,
}: {
  invalidate: () => Promise<unknown>;
  reset: () => void;
}): Promise<void> {
  try {
    await invalidate();
  } finally {
    reset();
  }
}
