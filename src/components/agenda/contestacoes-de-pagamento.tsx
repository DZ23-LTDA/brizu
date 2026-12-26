import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { linkWhatsappHumano } from "@/lib/atendimento/whatsapp-humano";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

type Contestacao = Database["public"]["Functions"]["brizu_contestacoes_da_loja"]["Returns"][number];

const NENHUMA: Contestacao[] = [];

const TEXTO: Record<string, string> = {
  consulta:
    "O banco do cliente pediu informações sobre este pagamento. Nada foi debitado, e ainda não é uma contestação.",
  aberta:
    "O cliente contestou este pagamento no banco. O seu Financeiro não muda durante a análise.",
  ganha: "O banco deu razão ao estabelecimento. O pagamento voltou ao normal.",
  perdida: "O banco deu razão ao cliente e devolveu o valor a ele. O seu Financeiro não mudou.",
};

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
  const { dados: contestacoes, iniciar } = useDadosDaLoja<Contestacao[]>(shopId, NENHUMA);
  const [erroEm, setErroEm] = useState<string | null>(null);
  const [versao, setVersao] = useState(0);

  useEffect(() => {
    if (!shopId) return;
    const carga = iniciar(shopId);
    void (async () => {
      const { data, error } = await supabase.rpc("brizu_contestacoes_da_loja", {
        _shop_id: shopId,
      });
      if (!carga.vale()) return;
      if (error) {
        logger.error("[contestacoes] leitura falhou", undefined, { erro: resumoDoErro(error) });
        setErroEm(shopId);
        return;
      }
      setErroEm(null);
      carga.gravar(data ?? NENHUMA);
    })();
  }, [shopId, iniciar, versao, atualizacao]);

  if (shopId && erroEm === shopId)
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir se há pagamento contestado."
        onTentar={() => setVersao((v) => v + 1)}
      />
    );
  if (contestacoes.length === 0) return null;

  return (
    <section
      aria-label="Pagamentos questionados no banco"
      className="space-y-2 rounded-md border border-status-faltou-fg/40 bg-status-faltou-bg p-3 text-sm"
    >
      <h2 className="flex items-center gap-2 font-semibold text-status-faltou-fg">
        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        Pagamentos questionados no banco
      </h2>
      <ul className="space-y-3">
        {contestacoes.map((c) => {
          const quem = `${c.cliente ?? "cliente"}${c.inicio ? `, ${formatDateBR(c.inicio, fuso)} às ${formatTimeBR(c.inicio, fuso)}` : ""}`;
          return (
            <li key={c.contestacao_id} className="space-y-2">
              <p>
                {formatarReais(c.valor_cents)} de {quem}. {TEXTO[c.situacao]}
              </p>
              {c.pede_provas && c.provas_ate ? (
                <>
                  <p>
                    Mande ao Brizu até {formatDateBR(c.provas_ate, fuso)} o que comprova o
                    atendimento: conversa, confirmação do horário ou foto do serviço. Sem resposta,
                    a chance de perder a contestação é maior.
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
