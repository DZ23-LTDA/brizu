import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { AnuncioDeComunicados } from "@/components/comunicados/anuncio-de-comunicados";
import { ComunicadoCartao } from "@/components/comunicados/comunicado-cartao";
import { ID_DO_CONTEUDO } from "@/components/pular-para-conteudo";
import { Button } from "@/components/ui/button";
import { logger } from "@/lib/infra/logger";
import { LI_NAO_E_ACEITE, type Comunicado } from "@/lib/comum/comunicado";
import { lerComunicadosDoPainel, marcarComunicadoComoLido } from "@/lib/loja/comunicados";

const CINCO_MINUTOS = 5 * 60_000;
/** o temporizador do navegador não aceita espera de meses */
const UM_DIA = 86_400_000;
const CHAVE = "brizu:novidades-fechadas";

function lerFechadas(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CHAVE) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** O botão some com o aviso: quem usa teclado continua no conteúdo, não no começo da página. */
const focarConteudo = () => document.getElementById(ID_DO_CONTEUDO)?.focus({ preventScroll: true });

/**
 * Comunicados da plataforma no topo do painel, dentro da página: nada flutua, nada cobre botão. Só a novidade se fecha, e
 * fica fechada neste aparelho. Falha ao ler não vira erro na tela: o painel segue, e a próxima leitura tenta de novo.
 */
export function ComunicadosDoPainel({
  shopId,
  fuso,
}: {
  shopId: string | null | undefined;
  fuso: string;
}) {
  const queryClient = useQueryClient();
  const [fechadas, setFechadas] = useState(lerFechadas);
  const [agora, setAgora] = useState(Date.now);
  const { data } = useQuery({
    queryKey: ["comunicados-da-plataforma", shopId],
    enabled: !!shopId,
    refetchInterval: CINCO_MINUTOS,
    refetchOnWindowFocus: "always",
    retry: false,
    queryFn: async () => {
      try {
        return await lerComunicadosDoPainel(shopId!);
      } catch (e) {
        logger.warn("[comunicados] leitura falhou", { erro: (e as Error).message });
        throw e;
      }
    },
  });
  const lista = useMemo(
    () =>
      (data ?? []).filter(
        (c) =>
          !(c.tipo === "novidade" && fechadas.includes(c.id)) &&
          (!c.termina_em || Date.parse(c.termina_em) > agora),
      ),
    [data, fechadas, agora],
  );
  // o aviso sai na hora em que termina, sem esperar a próxima leitura, que pode nem vir se a rede caiu
  useEffect(() => {
    const fins = lista.flatMap((c) => (c.termina_em ? [Date.parse(c.termina_em)] : []));
    if (fins.length === 0) return;
    const espera = Math.min(Math.max(0, Math.min(...fins) - Date.now()), UM_DIA);
    const id = window.setTimeout(() => setAgora(Date.now()), espera);
    return () => window.clearTimeout(id);
  }, [lista]);

  function fechar(id: string) {
    const novas = [...fechadas, id].slice(-50);
    setFechadas(novas);
    try {
      localStorage.setItem(CHAVE, JSON.stringify(novas));
    } catch {
      // aparelho sem armazenamento: fecha só até recarregar
    }
    focarConteudo();
  }

  async function li(id: string) {
    await marcarComunicadoComoLido(shopId!, id);
    queryClient.setQueryData<Comunicado[]>(["comunicados-da-plataforma", shopId], (atual) =>
      atual?.filter((c) => c.id !== id),
    );
    focarConteudo();
  }

  return (
    <>
      <AnuncioDeComunicados lista={lista} fuso={fuso} />
      {lista.length > 0 && (
        <section aria-label="Comunicados do Brizu" className="mb-4 space-y-3">
          {lista.map((c) => (
            <ComunicadoCartao
              key={c.id}
              comunicado={c}
              fuso={fuso}
              observacao={c.tipo === "contrato" ? LI_NAO_E_ACEITE : undefined}
              acao={
                c.tipo === "contrato" ? (
                  <BotaoLi titulo={c.titulo} onLi={() => li(c.id)} />
                ) : c.tipo === "novidade" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Fechar: ${c.titulo}`}
                    onClick={() => fechar(c.id)}
                  >
                    <X aria-hidden="true" />
                    Fechar
                  </Button>
                ) : undefined
              }
            />
          ))}
        </section>
      )}
    </>
  );
}

function BotaoLi({ titulo, onLi }: { titulo: string; onLi: () => Promise<void> }) {
  const [situacao, setSituacao] = useState<"parado" | "gravando" | "falhou">("parado");
  return (
    <div className="space-y-1">
      <Button
        size="sm"
        aria-label={`Li: ${titulo}`}
        disabled={situacao === "gravando"}
        aria-busy={situacao === "gravando"}
        onClick={() => {
          setSituacao("gravando");
          // deu certo: o aviso sai da tela junto com este botão
          onLi().catch(() => setSituacao("falhou"));
        }}
      >
        {situacao === "gravando" && <Loader2 className="animate-spin" aria-hidden="true" />}
        Li
      </Button>
      {situacao === "falhou" && (
        <p role="alert" className="text-sm text-destructive">
          Não foi possível registrar. Tente de novo.
        </p>
      )}
    </div>
  );
}
