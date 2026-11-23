type LogoutResult = { error: unknown | null };

export async function logoutWithLocalCleanup({
  signOut,
  clearLocalState,
}: {
  signOut: () => Promise<LogoutResult>;
  clearLocalState: () => void;
}): Promise<{ ok: boolean }> {
  let failed = false;
  try {
    const result = await signOut();
    failed = Boolean(result.error);
  } catch {
    failed = true;
  }

  try {
    clearLocalState();
  } catch {
    failed = true;
  }

  return { ok: !failed };
}
