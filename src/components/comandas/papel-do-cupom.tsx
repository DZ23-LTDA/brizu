/**
 * O papel do cupom: A4 ou bobina de 80 e 58 mm, lembrado no aparelho. A cópia que vai para a impressora fica
 * solta no corpo da página, fora da janela: assim a altura máxima e a rolagem da janela não cortam uma comanda
 * longa. O comprovante de pagamento tem a própria regra de impressão e não passa por aqui.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { regraDoPapel, type Papel } from "@/lib/comum/papel-do-cupom";

export function FolhaDoCupom({ papel, children }: { papel: Papel; children: ReactNode }) {
  const folha = useRef<HTMLDivElement>(null);
  const [alturaMm, setAlturaMm] = useState(200);
  useLayoutEffect(() => {
    const px = folha.current?.offsetHeight ?? 0;
    // px de CSS para mm, com folga para a última linha não ir para outra página
    if (px > 0) setAlturaMm(Math.ceil((px * 25.4) / 96) + 6);
  }, [papel, children]);
  return createPortal(
    <div id="cupom-impressao" ref={folha} aria-hidden="true">
      <style>{regraDoPapel(papel, alturaMm)}</style>
      {children}
    </div>,
    document.body,
  );
}
