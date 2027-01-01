import { useEffect, useState, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

const LK = (uid: string | undefined, name: string) => `dz23-nav:${uid ?? "anon"}:${name}`;

type NavPrefs = { collapsed?: boolean; favs?: string[]; recents?: string[] };

async function loadProfileNav(uid: string): Promise<NavPrefs> {
  const { data } = await supabase
    .from("profiles")
    .select("notification_preferences")
    .eq("id", uid)
    .maybeSingle();
  const np = (data?.notification_preferences as Record<string, unknown> | null) ?? {};
  return ((np["nav"] as NavPrefs | undefined) ?? {}) as NavPrefs;
}

async function saveProfileNavKey<K extends keyof NavPrefs>(
  uid: string,
  key: K,
  value: NavPrefs[K],
) {
  const { data } = await supabase
    .from("profiles")
    .select("notification_preferences")
    .eq("id", uid)
    .maybeSingle();
  const np = ((data?.notification_preferences as Record<string, unknown> | null) ?? {}) as Record<
    string,
    unknown
  >;
  const nav = { ...((np["nav"] as Record<string, unknown> | undefined) ?? {}), [key]: value };
  // `notification_preferences` é uma coluna `jsonb`: o tipo gerado é `Json`,
  // não `Record<string, unknown>`. Converter explicitamente descreve o dado real
  // em vez de desligar a checagem.
  const merged = { ...np, nav } as NonNullable<Json>;
  await supabase.from("profiles").update({ notification_preferences: merged }).eq("id", uid);
}

function useSyncedNavKey<K extends keyof NavPrefs>(
  uid: string | undefined,
  name: K,
  initial: NonNullable<NavPrefs[K]>,
) {
  type T = NonNullable<NavPrefs[K]>;
  const [val, setVal] = useState<T>(() => {
    if (typeof window === "undefined") return initial;
    try {
      const raw = localStorage.getItem(LK(uid, name));
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const hydratedRef = useRef(false);
  const skipPushRef = useRef(false);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    (async () => {
      try {
        const nav = await loadProfileNav(uid);
        if (cancelled) return;
        if (nav[name] !== undefined) {
          skipPushRef.current = true;
          setVal(nav[name] as T);
        }
      } catch {
        /* fallback to local */
      } finally {
        hydratedRef.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [uid, name]);

  useEffect(() => {
    try {
      localStorage.setItem(LK(uid, name), JSON.stringify(val));
    } catch {
      /* noop */
    }
  }, [uid, name, val]);

  useEffect(() => {
    if (!uid) return;
    if (skipPushRef.current) {
      skipPushRef.current = false;
      return;
    }
    if (!hydratedRef.current) return;
    const t = setTimeout(() => {
      saveProfileNavKey(uid, name, val as NavPrefs[K]).catch(() => {
        /* swallow — localStorage still has it */
      });
    }, 800);
    return () => clearTimeout(t);
  }, [uid, name, val]);

  return [val, setVal] as const;
}

export function useSidebarCollapsed(uid?: string) {
  return useSyncedNavKey(uid, "collapsed", false);
}

export function useFavorites(uid?: string) {
  const [favs, setFavs] = useSyncedNavKey<"favs">(uid, "favs", []);
  const isFav = useCallback((to: string) => favs.includes(to), [favs]);
  const toggle = useCallback(
    (to: string) => setFavs((f) => (f.includes(to) ? f.filter((x) => x !== to) : [...f, to])),
    [setFavs],
  );
  const reorder = useCallback((next: string[]) => setFavs(next), [setFavs]);
  return { favs, isFav, toggle, reorder, setFavs };
}

export function useRecents(uid?: string, currentPath?: string) {
  const [recents, setRecents] = useSyncedNavKey<"recents">(uid, "recents", []);
  useEffect(() => {
    if (!currentPath || !currentPath.startsWith("/admin")) return;
    setRecents((r) => {
      const next = [currentPath, ...r.filter((x) => x !== currentPath)];
      return next.slice(0, 10);
    });
  }, [currentPath, setRecents]);
  return recents;
}
