import { LazyMotion } from "framer-motion";
import type { ReactNode } from "react";

/**
 * Dimensão 5, F5c: o framer-motion completo (~35 KB br) era pré-carregado na
 * home, no /planos e no /funcionalidades antes da primeira tela. Aqui só o
 * núcleo do `m` vai junto da página; os recursos de animação descem depois, sob
 * demanda. Até eles chegarem, cada elemento fica no estado do SSR (o mesmo de
 * antes da hidratação). `strict` faz um `motion.` esquecido aqui dentro estourar
 * no desenvolvimento e nos testes, em vez de trazer o pacote inteiro de volta.
 */
const carregarRecursos = () => import("./recursos-de-movimento").then((m) => m.default);

export function MovimentoSobDemanda({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={carregarRecursos} strict>
      {children}
    </LazyMotion>
  );
}
