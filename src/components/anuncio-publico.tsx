import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AnuncioDeTela } from "@/components/anuncio-de-tela";

/** O título da aba só muda depois que a rota nova monta o cabeçalho dela. */
const ESPERA_DO_TITULO_MS = 300;

/**
 * Anuncia a troca de página fora da administração, que já tem o anúncio dela.
 * A primeira página não é anunciada: o leitor de tela já a lê ao abrir.
 */
export function AnuncioPublico() {
  const caminho = useRouterState({ select: (s) => s.location.pathname });
  const primeiro = useRef(caminho);
  const [tela, setTela] = useState("");
  useEffect(() => {
    if (primeiro.current === caminho) return;
    primeiro.current = "";
    if (caminho === "/admin" || caminho.startsWith("/admin/")) return;
    const t = setTimeout(() => setTela(document.title), ESPERA_DO_TITULO_MS);
    return () => clearTimeout(t);
  }, [caminho]);
  return <AnuncioDeTela tela={tela} />;
}
