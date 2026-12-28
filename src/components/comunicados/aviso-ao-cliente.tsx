import { useEffect, useMemo, useState } from "react";
import { AnuncioDeComunicados } from "@/components/comunicados/anuncio-de-comunicados";
import { ComunicadoCartao } from "@/components/comunicados/comunicado-cartao";
import { lerAvisoAoCliente } from "@/lib/loja/comunicado-ao-cliente.functions";
import type { AvisoAoCliente as Aviso } from "@/lib/loja/comunicado-ao-cliente.server";
import { nomeDoFuso } from "@/lib/loja/fuso-da-loja";
import { relogioDaLoja } from "@/lib/shop-clock";

/** Parada que a plataforma marcou para o cliente ver. Sem `slug` é o app, que vale para qualquer estabelecimento. */
export function AvisoAoCliente({ slug = null }: { slug?: string | null }) {
  // preso ao endereço que o leu: na troca de página o aviso do anterior some no mesmo render
  const [lido, setLido] = useState<{ slug: string | null; aviso: Aviso }>();
  useEffect(() => {
    let cancelado = false;
    lerAvisoAoCliente({ data: { slug } })
      .then((aviso) => {
        if (!cancelado) setLido({ slug, aviso });
      })
      // sem rede: a página segue sem o aviso
      .catch(() => undefined);
    return () => {
      cancelado = true;
    };
  }, [slug]);

  const aviso = lido?.slug === slug ? lido.aviso : undefined;
  const lista = useMemo(
    () => (aviso?.paradas ?? []).map((p) => ({ ...p, tipo: "parada" as const })),
    [aviso],
  );
  const fuso = relogioDaLoja(aviso?.fuso ? { timezone: aviso.fuso } : null);
  return (
    <>
      <AnuncioDeComunicados lista={lista} fuso={fuso} />
      {lista.length > 0 && (
        <section aria-label="Avisos do Brizu" className="mb-4 space-y-3">
          {lista.map((c) => (
            <ComunicadoCartao
              key={c.id}
              comunicado={c}
              fuso={fuso}
              observacao={`As horas seguem o ${nomeDoFuso(fuso)}.`}
            />
          ))}
        </section>
      )}
    </>
  );
}
