/**
 * "Cancelamento e faltas": o que o estabelecimento cobra se o cliente cancelar
 * tarde ou faltar, mostrado ANTES de confirmar o agendamento (passo de dados do
 * /agendar) e na página do estabelecimento. Os números são os da própria política
 * que cobra na hora de cancelar; sem política ligada nada aparece, e nada é inventado.
 *
 * Estados:
 *  - carregando: no passo de dados, a altura do bloco fica reservada (sem salto de
 *    layout); a leitura já foi pedida quando o agendar abriu, então normalmente o
 *    bloco entra pronto. Na página do estabelecimento, nada até chegar;
 *  - sem política (ou desligada) e sem sinal: nada (a reserva some);
 *  - com política: título e frases curtas;
 *  - erro ou sem rede: no passo de dados, uma linha avisando que não deu para ver;
 *    na página do estabelecimento, nada, para um tropeço não sujar a vitrine.
 * Nada aqui segura o envio do agendamento.
 */
import { useEffect, useState } from "react";
import { Info } from "lucide-react";

import { logger } from "@/lib/infra/logger";
import { adiantarPolitica, politicaEmCache } from "@/lib/loja/politica-em-cache";
import { linhasDaPolitica, type RespostaDaPolitica } from "@/lib/loja/politica-publica";

type Fase =
  | { fase: "carregando" }
  | { fase: "pronta"; resposta: RespostaDaPolitica }
  | { fase: "erro" };
/** O resultado leva o slug que o pediu: ao trocar de estabelecimento, o do anterior nunca aparece. */
type Lido = { slug: string } & Fase;

function inicial(slug: string): Lido {
  const guardada = politicaEmCache(slug);
  return guardada ? { slug, fase: "pronta", resposta: guardada } : { slug, fase: "carregando" };
}

export function PoliticaDaLoja({
  slug,
  variante,
}: {
  slug: string;
  /** "etapa": dentro do formulário de dados; "secao": na página do estabelecimento. */
  variante: "etapa" | "secao";
}) {
  const [lido, setLido] = useState<Lido>(() => inicial(slug));

  useEffect(() => {
    let vivo = true;
    const guardada = politicaEmCache(slug);
    setLido(guardada ? { slug, fase: "pronta", resposta: guardada } : { slug, fase: "carregando" });
    if (!guardada) {
      adiantarPolitica(slug)
        .then((resposta) => {
          if (vivo) setLido({ slug, fase: "pronta", resposta });
        })
        .catch((e: unknown) => {
          logger.warn("[politica-da-loja] leitura falhou", e);
          if (vivo) setLido({ slug, fase: "erro" });
        });
    }
    return () => {
      vivo = false;
    };
  }, [slug]);

  const estado: Fase = lido.slug === slug ? lido : { fase: "carregando" };

  if (estado.fase === "carregando") {
    return variante === "etapa" ? (
      <div aria-hidden="true" className="min-h-[5.5rem]" data-testid="politica-reservada" />
    ) : null;
  }

  if (estado.fase === "erro") {
    if (variante === "secao") return null;
    return (
      <p role="status" className="text-xs text-muted-foreground" data-testid="politica-erro">
        Não foi possível ver a política de cancelamento agora. Se tiver dúvida, fale com o
        estabelecimento.
      </p>
    );
  }

  const linhas = linhasDaPolitica(estado.resposta.politica, {
    pedeSinal: estado.resposta.pedeSinal,
  });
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
