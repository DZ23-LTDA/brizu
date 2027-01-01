import { useEffect, useRef } from "react";

import { contarPassoDoSite, lembrarOrigem, type PassoDoSite } from "@/lib/medicao/passos-do-site";

/** Conta o passo quando o elemento chega ao meio da tela, e não só por existir na página. */
export function useContarAoVer<T extends HTMLElement>(passo: PassoDoSite) {
  const ref = useRef<T>(null);
  useEffect(() => {
    lembrarOrigem();
    if (!ref.current || typeof IntersectionObserver === "undefined") return;
    const observador = new IntersectionObserver(
      (vistos) => {
        if (!vistos.some((v) => v.isIntersecting)) return;
        observador.disconnect();
        contarPassoDoSite(passo);
      },
      { rootMargin: "-50% 0px" },
    );
    observador.observe(ref.current);
    return () => observador.disconnect();
  }, [passo]);
  return ref;
}
