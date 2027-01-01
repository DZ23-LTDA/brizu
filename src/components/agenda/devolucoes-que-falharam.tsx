import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { PagamentoDoAgendamento } from "@/components/agenda/pagamento-do-agendamento";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

type Falha = Database["public"]["Functions"]["brizu_devolucoes_que_falharam"]["Returns"][number];

const NENHUMA: Falha[] = [];

/**
 * Aviso PERSISTENTE à gestão: devolução online que falhou depois de pedida (a Stripe recusou, ou desfez
 * dias depois), com o dinheiro ainda no estabelecimento. Sai quando a dona ou a sócia devolve de novo ou
 * decide ficar com o valor. O banco decide quem lê e quem resolve (brizu_devolucoes_que_falharam).
 */
export function DevolucoesQueFalharam({
  shopId,
  fuso,
  atualizacao,
}: {
  shopId: string | null;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** Qualquer valor que muda quando a tela recarrega: relê o aviso. */
  atualizacao?: unknown;
}) {
  const doRamo = useTextoDoRamo();
  const { dados: falhas, iniciar } = useDadosDaLoja<Falha[]>(shopId, NENHUMA);
  const [erroEm, setErroEm] = useState<string | null>(null);
  const [versao, setVersao] = useState(0);
  const [resolvendo, setResolvendo] = useState<string | null>(null);

  useEffect(() => {
    if (!shopId) return;
    const carga = iniciar(shopId);
    void (async () => {
      const { data, error } = await supabase.rpc("brizu_devolucoes_que_falharam", {
        _shop_id: shopId,
      });
      if (!carga.vale()) return;
      // não conseguir conferir NUNCA vale como "nenhuma falhou"
      setErroEm(error ? shopId : null);
      if (error) logger.error("[estorno] aviso de devolução que falhou", resumoDoErro(error));
      else carga.gravar(data ?? NENHUMA);
    })();
  }, [shopId, atualizacao, versao, iniciar]);

  const reler = () => setVersao((v) => v + 1);

  async function ficarComOValor(estornoId: string) {
    setResolvendo(estornoId);
    const { data, error } = await supabase.rpc("brizu_ficar_com_o_valor", {
      _estorno_id: estornoId,
    });
    setResolvendo(null);
    if (error)
      toast.error(
        mensagemDeErroParaTela(error, "Não foi possível registrar a sua decisão. Tente de novo."),
      );
    else if (data) toast.success("Certo: o valor fica com o estabelecimento.");
    else toast.warning("Esta devolução mudou. Confira como ela está agora.");
    if (!error) reler();
  }

  if (shopId && erroEm === shopId)
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir se alguma devolução falhou."
        onTentar={reler}
      />
    );
  if (falhas.length === 0) return null;

  return (
    <div className="space-y-2 rounded-md border border-status-faltou-fg/40 bg-status-faltou-bg p-3 text-sm">
      <p role="alert" className="flex items-center gap-2 font-semibold text-status-faltou-fg">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        {falhas.length === 1
          ? "1 devolução não foi feita."
          : `${falhas.length} devoluções não foram feitas.`}
      </p>
      <ul className="space-y-3">
        {falhas.map((f) => {
          const quem = `${f.cliente ?? doRamo("cliente")}${f.inicio ? `, ${formatDateBR(f.inicio, fuso)} às ${formatTimeBR(f.inicio, fuso)}` : ""}`;
          return (
            <li key={f.estorno_id} className="space-y-2">
              <p>
                {formatarReais(f.valor_cents)} de {quem}. O dinheiro ficou com o estabelecimento.
                {f.fora_do_livro_cents > 0 && !f.precisa_voltar
                  ? ` ${formatarReais(f.fora_do_livro_cents)} não estão no Financeiro: se ficar com o valor, entram como receita de hoje.`
                  : ""}
              </p>
              {f.contestacao === "aberta" ? (
                <p className="text-muted-foreground">
                  {doRamo(
                    "Aguarde: o cliente contestou este pagamento no banco. Você decide aqui quando o banco responder.",
                  )}
                </p>
              ) : f.pode_devolver ? (
                <div className="flex flex-wrap items-center gap-2">
                  {f.contestacao === "perdida" ? (
                    <p className="w-full">
                      {doRamo(
                        "O banco já devolveu este valor ao cliente. Não é preciso devolver de novo.",
                      )}
                    </p>
                  ) : (
                    <PagamentoDoAgendamento
                      appointmentId={f.atendimento_id ?? f.pagamento_id}
                      pagamentoId={f.pagamento_id}
                      situacao={f.situacao}
                      aoEstornar={reler}
                    />
                  )}
                  {f.precisa_voltar ? (
                    <p className="w-full">
                      {doRamo(
                        "O cliente não cancelou este horário: o valor precisa ser devolvido.",
                      )}
                    </p>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={resolvendo !== null}
                      aria-label={`Ficar com o valor de ${quem}`}
                      onClick={() => void ficarComOValor(f.estorno_id)}
                    >
                      Ficar com o valor
                    </Button>
                  )}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  Só a pessoa responsável pelo estabelecimento pode devolver. Peça a quem é
                  responsável.
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
