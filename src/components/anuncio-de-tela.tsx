import { useEffect, useRef, useState } from "react";

/**
 * Trocar de tela pelo menu não recarrega a página, e o leitor de tela fica calado.
 * A região já está montada antes da troca (só assim é anunciada) e não mexe no foco.
 */
export function AnuncioDeTela({ tela }: { tela: string }) {
  const anterior = useRef(tela);
  const [anuncio, setAnuncio] = useState("");
  useEffect(() => {
    if (anterior.current === tela) return;
    anterior.current = tela;
    setAnuncio(`Tela: ${tela}`);
  }, [tela]);
  return (
    <p role="status" className="sr-only">
      {anuncio}
    </p>
  );
}
