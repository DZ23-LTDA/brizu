import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { linkWhatsappHumano } from "@/lib/atendimento/whatsapp-humano";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

type Funcoes = Database["public"]["Functions"];
type Contestacao = Funcoes["brizu_contestacoes_da_loja"]["Returns"][number];
type Saldo = Funcoes["brizu_saldo_negativo_da_loja"]["Returns"][number];
type Leitura = { contestacoes: Contestacao[]; saldo: Saldo | null };

const NADA: Leitura = { contestacoes: [], saldo: null };

const PERDEU = "O banco deu razão ao cliente e devolveu o valor a ele.";
const MUDOU = "O banco mudou a decisão e deu razão ao estabelecimento.";

/** O que aconteceu com a contestação e, na decidida, com o dinheiro do estabelecimento. */
function textoDa(c: Contestacao): string {
  if (c.situacao === "consulta")
    return "O banco do cliente pediu informações sobre este pagamento. Nada foi debitado, e ainda não é uma contestação.";
  if (c.situacao === "aberta")
    return `O cliente contestou este pagamento no banco. O seu Financeiro não muda durante a análise.${c.sai_do_repasse ? " Se o banco der razão ao cliente, o valor sai da sua conta de recebimentos." : ""}`;

  const liquido = formatarReais(c.liquido_cents ?? 0);
  const taxa = c.taxa_cents ?? 0;
  if (c.situacao === "ganha") {
    if (c.repasse === "a_devolver")
      return `${MUDOU} O Brizu vai devolver ${liquido} à sua conta de recebimentos.`;
    if (c.repasse === "voltou") return `${MUDOU} ${liquido} voltaram à sua conta de recebimentos.`;
    return "O banco deu razão ao estabelecimento. O pagamento voltou ao normal.";
  }
  switch (c.repasse) {
    case "vai_sair":
      return `${PERDEU} ${liquido} vão sair da sua conta de recebimentos.${taxa > 0 ? ` O Brizu devolve a taxa de ${formatarReais(taxa)}.` : ""}`;
    case "sem_saldo":
      return `${PERDEU} A sua conta de recebimentos ainda não tem saldo para ${liquido}. Vamos tentar de novo, e o valor sai uma vez só.`;
    case "saiu":
      return `${PERDEU} ${liquido} saíram da sua conta de recebimentos.${taxa > 0 ? ` O Brizu devolveu a taxa de ${formatarReais(taxa)}.` : ""} No Financeiro, a venda aparece com ${formatarReais((c.liquido_cents ?? 0) + taxa)} em “Contestação perdida”.`;
    case "voltou":
      return "O banco voltou a dar razão ao cliente. O Brizu está conferindo, e nada mais saiu da sua conta.";
    default:
      return `${PERDEU} O prejuízo ficou com o Brizu: nada saiu do seu Financeiro.`;
  }
}

function textoDoSaldo(s: Saldo, fuso: string): string {
  const falhou = s.leitura_falhou
    ? "Não foi possível conferir o saldo da sua conta de recebimentos agora. "
    : "";
  if (s.negativo_cents === 0 || !s.lido_em) return `${falhou}Vamos tentar de novo.`;
  return `${falhou}A sua conta de recebimentos está negativa em ${formatarReais(s.negativo_cents)}, conferido em ${formatDateBR(s.lido_em, fuso)} às ${formatTimeBR(s.lido_em, fuso)}. As próximas vendas online cobrem esse valor. O Brizu não cobra de novo.`;
}

/**
 * Contestações de pagamento da loja, em "Hoje". Quem responde ao banco é o Brizu: a tela pede as provas a tempo e
 * mostra o resultado por 7 dias. O banco de dados decide quem lê: só a dona e a sócia recebem linhas.
 */
export function ContestacoesDePagamento({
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
  const { dados, iniciar } = useDadosDaLoja<Leitura>(shopId, NADA);
  const [erroEm, setErroEm] = useState<string | null>(null);
  const [versao, setVersao] = useState(0);

  useEffect(() => {
    if (!shopId) return;
    const carga = iniciar(shopId);
    void (async () => {
      const [lista, saldo] = await Promise.all([
        supabase.rpc("brizu_contestacoes_da_loja", { _shop_id: shopId }),
        supabase.rpc("brizu_saldo_negativo_da_loja", { _shop_id: shopId }),
      ]);
      if (!carga.vale()) return;
      const error = lista.error ?? saldo.error;
      if (error) {
        logger.error("[contestacoes] leitura falhou", undefined, { erro: resumoDoErro(error) });
        setErroEm(shopId);
        return;
      }
      setErroEm(null);
      carga.gravar({ contestacoes: lista.data ?? [], saldo: saldo.data?.[0] ?? null });
    })();
  }, [shopId, iniciar, versao, atualizacao]);

  if (shopId && erroEm === shopId)
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir se há pagamento contestado."
        onTentar={() => setVersao((v) => v + 1)}
      />
    );
  const { contestacoes, saldo } = dados;
  if (contestacoes.length === 0 && !saldo) return null;

  return (
    <section
      aria-label="Pagamentos questionados no banco"
      className="space-y-2 rounded-md border border-status-faltou-fg/40 bg-status-faltou-bg p-3 text-sm"
    >
      <h2 className="flex items-center gap-2 font-semibold text-status-faltou-fg">
        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        Pagamentos questionados no banco
      </h2>
      {saldo ? <p>{textoDoSaldo(saldo, fuso)}</p> : null}
      <ul className="space-y-3">
        {contestacoes.map((c) => {
          const quem = `${c.cliente ?? doRamo("cliente")}${c.inicio ? `, ${formatDateBR(c.inicio, fuso)} às ${formatTimeBR(c.inicio, fuso)}` : ""}`;
          return (
            <li key={c.contestacao_id} className="space-y-2">
              <p>
                {formatarReais(c.valor_cents)} de {quem}. {doRamo(textoDa(c))}
              </p>
              {c.pede_provas && c.provas_ate ? (
                <>
                  <p>
                    Mande ao Brizu até {formatDateBR(c.provas_ate, fuso)}{" "}
                    {doRamo(
                      "o que comprova o atendimento: conversa, confirmação do horário ou, se o cliente autorizou, foto do serviço. Não mande ficha de saúde. Sem resposta, a chance de perder a contestação é maior.",
                    )}
                  </p>
                  <Button asChild size="sm" variant="outline">
                    <a
                      href={linkWhatsappHumano("pagamento contestado")}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Enviar provas da contestação de ${quem}`}
                    >
                      Enviar provas
                    </a>
                  </Button>
                </>
              ) : c.situacao === "aberta" || c.situacao === "consulta" ? (
                <p className="text-muted-foreground">
                  O banco está analisando. Você não precisa fazer nada agora.
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
