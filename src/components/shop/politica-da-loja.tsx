/**
 * "Cancelamento e faltas": o que a loja cobra se o cliente cancelar tarde ou
 * faltar, mostrado ANTES de confirmar o agendamento (passo de dados do /agendar)
 * e na página da loja. Os números são os da própria política que cobra na hora
 * de cancelar; loja sem política ligada não mostra nada, e nada é inventado.
 *
 * Estados:
 *  - carregando: nada na tela (o bloco entra quando a leitura volta);
 *  - sem política ou desligada: nada;
 *  - com política: título e frases curtas;
 *  - erro ou sem rede: no passo de dados, uma linha avisando que não deu para
 *    ver (o cliente decide com a informação que falta); na página da loja,
 *    nada, para um tropeço não sujar a vitrine.
 */
import { useEffect, useState } from "react";
import { Info } from "lucide-react";

import { logger } from "@/lib/infra/logger";
import { lerPoliticaPublica } from "@/lib/loja/politica-publica.functions";
import { linhasDaPolitica, type PoliticaPublica } from "@/lib/loja/politica-publica";

type Fase =
  | { fase: "carregando" }
  | { fase: "pronta"; politica: PoliticaPublica | null }
  | { fase: "erro" };
/** O resultado leva o slug que o pediu: ao trocar de loja, o da anterior nunca aparece. */
type Lido = { slug: string } & Fase;

export function PoliticaDaLoja({
  slug,
  variante,
}: {
  slug: string;
  /** "etapa": dentro do formulário de dados; "secao": na página da loja. */
  variante: "etapa" | "secao";
}) {
  const [lido, setLido] = useState<Lido>({ slug, fase: "carregando" });

  useEffect(() => {
    let vivo = true;
    setLido({ slug, fase: "carregando" });
    void lerPoliticaPublica({ data: { slug } })
      .then((r) => {
        if (vivo) setLido({ slug, fase: "pronta", politica: r?.politica ?? null });
      })
      .catch((e: unknown) => {
        logger.warn("[politica-da-loja] leitura falhou", e);
        if (vivo) setLido({ slug, fase: "erro" });
      });
    return () => {
      vivo = false;
    };
  }, [slug]);

  const estado: Fase = lido.slug === slug ? lido : { fase: "carregando" };
  if (estado.fase === "carregando") return null;

  if (estado.fase === "erro") {
    if (variante === "secao") return null;
    return (
      <p role="status" className="text-xs text-muted-foreground" data-testid="politica-erro">
        Não foi possível ver a política de cancelamento agora. Se tiver dúvida, fale com a loja.
      </p>
    );
  }

  const linhas = estado.politica ? linhasDaPolitica(estado.politica) : [];
  if (linhas.length === 0) return null;

  if (variante === "secao") {
    return (
      <div data-testid="politica-da-loja">
        {/* mesmo título das outras seções da página (TituloDaSecao), sem puxar o arquivo
            das seções para o passo de dados */}
        <h2 className="titulo-bloco flex items-center gap-2">
          <Info className="h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" /> Cancelamento e
          faltas
        </h2>
        <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
          {linhas.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <section
      aria-label="Cancelamento e faltas"
      data-testid="politica-da-loja"
      className="grid gap-1 rounded-md border border-border bg-card p-3"
    >
      <p className="text-sm font-semibold">Cancelamento e faltas</p>
      <ul className="grid gap-1 text-xs text-muted-foreground">
        {linhas.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </section>
  );
}
