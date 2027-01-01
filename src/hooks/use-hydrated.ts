import { useState, useEffect } from "react";

/**
 * Hook to delay rendering until after hydration.
 * Returns true if the component has mounted on the client.
 */
export function useHydrated() {
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  return hydrated;
}
