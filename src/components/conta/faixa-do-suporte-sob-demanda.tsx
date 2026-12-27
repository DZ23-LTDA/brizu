/** Só a aba do suporte baixa a faixa; para todas as outras pessoas isto não desenha nem baixa nada. */
import { lazy, Suspense, useEffect, useState } from "react";
import { emSuporte } from "@/lib/conta/aba-do-suporte";

const Faixa = lazy(() => import("./faixa-do-suporte"));

export function FaixaDoSuporteSobDemanda() {
  const [mostrar, setMostrar] = useState(false);
  // o servidor não conhece a aba: decide depois da hidratação
  useEffect(() => setMostrar(emSuporte()), []);
  if (!mostrar) return null;
  return (
    <Suspense fallback={null}>
      <Faixa />
    </Suspense>
  );
}
