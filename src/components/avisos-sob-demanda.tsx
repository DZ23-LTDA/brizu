import { useEffect, useState, type ComponentProps, type ComponentType } from "react";

import type { Toaster as ToasterDaInterface } from "@/components/ui/sonner";
import { carregarSonner, quandoHouverAviso, tentarDeNovo } from "@/lib/aviso";

type PropsDoToaster = ComponentProps<typeof ToasterDaInterface>;

/** Quanto esperar, no máximo, por um momento ocioso depois da hidratação. */
const PRAZO_DO_OCIOSO_MS = 4000;

/**
 * O `<Toaster>` dos avisos, montado depois da hidratação (num momento ocioso, ou
 * antes, no primeiro aviso). Fora do pacote de entrada: a página fica clicável sem
 * baixar o sonner. Ao montar, mostra os avisos criados antes dele (por quem chamou
 * o sonner direto ou por `@/lib/aviso`), que o `<Toaster>` sozinho perderia: ele
 * começa vazio e só recebe o que vier depois de montar.
 */
export function AvisosSobDemanda(props: PropsDoToaster) {
  const [Toaster, setToaster] = useState<ComponentType<PropsDoToaster> | null>(null);

  useEffect(() => {
    let vivo = true;
    let pedido = false;
    let pararTentativas: (() => void) | undefined;
    const importar = () =>
      import("@/components/ui/sonner").then((modulo) => {
        if (vivo) setToaster(() => modulo.Toaster);
      });
    const montar = () => {
      if (pedido) return;
      pedido = true;
      // download que falhou tenta de novo sozinho: um aviso já guardado não pode
      // ficar invisível esperando outro aviso
      importar().catch(() => {
        if (vivo) pararTentativas = tentarDeNovo(importar);
      });
    };
    const desfazer = quandoHouverAviso(montar);
    // Safari não tem requestIdleCallback: lá vale o prazo
    const temOcioso = typeof window.requestIdleCallback === "function";
    const ocioso = temOcioso
      ? window.requestIdleCallback(montar, { timeout: PRAZO_DO_OCIOSO_MS })
      : window.setTimeout(montar, PRAZO_DO_OCIOSO_MS);
    return () => {
      vivo = false;
      desfazer();
      pararTentativas?.();
      if (temOcioso) window.cancelIdleCallback(ocioso);
      else window.clearTimeout(ocioso);
    };
  }, []);

  // efeito do pai roda depois do do filho: o <Toaster> já assinou os avisos novos
  useEffect(() => {
    if (!Toaster) return;
    void carregarSonner()
      .then(({ toast }) => {
        // reapresentar pelo mesmo id: o sonner atualiza em vez de criar outro
        // (getToasts já tira os dispensados; o tipo ainda inclui o de "dispensado", sem título)
        for (const aviso of toast.getToasts())
          if ("title" in aviso) toast(aviso.title ?? "", { ...aviso });
      })
      // o Toaster já importou o sonner; se mesmo assim falhar, só não reapresenta
      .catch(() => undefined);
  }, [Toaster]);

  return Toaster ? <Toaster {...props} /> : null;
}
