// Prévia de agendar, cancelar ou remarcar pela Sofia, com "Confirmar" e
// "Descartar" (migração 20261124001990). O modelo nunca executa: a ferramenta só
// devolve a prévia com um nonce; o clique manda só o nonce (com a loja e a
// conversa abertas) e o servidor consome no banco (uso único) antes de executar
// o pedido GRAVADO.
import { useServerFn } from "@tanstack/react-start";
import { recusaDoIntervalo } from "@/lib/agenda/intervalo-entre-sessoes";
import { useEffect, useRef, useState } from "react";
import { CalendarCheck, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { NUMERO_BLOQUEADO } from "@/lib/atendimento/mensagens-whatsapp";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { cancelarAcaoSofiaFn, confirmarAcaoSofia } from "@/lib/sofia/sofia-acao-agenda.functions";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";
import type { AcaoAgenda, PreviaAcao } from "./previa-acao-dados";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import type { TextoDoRamo } from "@/lib/loja/ramos";

const TITULO: Record<AcaoAgenda, string> = {
  agendar: "Agendar",
  cancelar: "Cancelar agendamento",
  remarcar: "Remarcar",
};
const FEITO: Record<AcaoAgenda, string> = {
  agendar: "Agendado.",
  cancelar: "Agendamento cancelado.",
  remarcar: "Remarcado.",
};
const MOTIVOS: Record<string, string> = {
  ja_usada: "Esta prévia já foi usada. Se precisar, peça à Sofia para preparar de novo.",
  vencida: "A prévia venceu. Peça à Sofia para preparar de novo.",
  nao_encontrada: "Prévia não encontrada para esta conversa.",
  sem_permissao: "Você não tem mais permissão para esta ação neste estabelecimento.",
  pedido_alterado: "O pedido da prévia não confere. Nada foi feito.",
  confirmacao_indisponivel: "Não foi possível confirmar agora. Nada foi feito.",
  plano_sem_agenda: "A agenda pela Sofia é do plano pago.",
  numero_bloqueado: NUMERO_BLOQUEADO,
  slot_taken: "Esse horário acabou de ficar indisponível. Peça à Sofia outro horário.",
  blocked: "Esse horário está bloqueado. Peça à Sofia outro horário.",
  // reserva viva do pagamento online (20261124002310); a prévia não traz a validade
  horario_reservado_pagamento:
    "Horário reservado para pagamento online. Nada foi feito; peça à Sofia outro horário.",
  // agenda do Google do profissional: a Sofia nunca marca por cima (20261124002320)
  conflito_google:
    "Esse horário está ocupado na agenda do Google do profissional. Nada foi feito; peça à Sofia outro horário.",
  // fora do expediente da loja: a Sofia nunca marca (20261124002370)
  fora_do_expediente:
    "Esse horário está fora do expediente do estabelecimento. Nada foi feito; peça à Sofia outro horário.",
  // impasse de travas no banco ou profissional trocado no meio: nada gravado
  try_again: "Não deu para concluir agora. Tente de novo.",
  not_authorized: "Você não tem permissão para esta ação neste estabelecimento.",
  resultado_incerto:
    "Não deu para confirmar se foi feito. Confira na Agenda; se não aparecer, peça à Sofia de novo.",
  resultado_desconhecido:
    "Não deu para confirmar se foi feito. Confira na Agenda; se não aparecer, peça à Sofia de novo.",
  reschedule_window_closed:
    "Fora do prazo para remarcar pela política do estabelecimento. Fale com o estabelecimento.",
  prazo_maximo: "Essa data está longe demais. Escolha uma data mais próxima.",
  shop_read_only: "O estabelecimento está em modo somente leitura. Nada foi feito.",
  invalid_date: "Data ou horário inválido. Peça à Sofia outro horário.",
  invalid_time: "Horário inválido. Peça à Sofia outro horário.",
  servico_mudou:
    "O serviço mudou de preço ou duração depois da prévia. Nada foi feito; peça à Sofia de novo.",
  already_closed: "Este atendimento já não está em aberto. Nada foi feito.",
  appointment_not_found: "Atendimento não encontrado neste estabelecimento. Nada foi feito.",
  loja_somente_leitura: "O estabelecimento está em modo somente leitura. Nada foi feito.",
  pedido_desatualizado:
    "O atendimento mudou depois da prévia (profissional, horário ou situação). Nada foi feito; peça à Sofia de novo.",
  conferencia_indisponivel:
    "Não foi possível conferir o pedido agora. Nada foi feito; peça à Sofia de novo.",
  cancelamento_pelo_cliente_indisponivel:
    "O cancelamento pelo cliente é feito no aplicativo, com a política do estabelecimento. Nada foi feito.",
};

function hora(iso: unknown, fuso: string): string {
  if (typeof iso !== "string") return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return formatDateTimeLocal(new Date(t), fuso);
}

function linhas(p: PreviaAcao, fuso: string, doRamo: TextoDoRamo): string[] {
  const r = p.resumo;
  const quando = (iso: unknown) => hora(iso, fuso);
  const txt = (v: unknown) => (typeof v === "string" && v ? v : null);
  const saida: string[] = [];
  if (txt(r.servico)) saida.push(`Serviço: ${r.servico}`);
  if (txt(r.profissional)) saida.push(`Profissional: ${r.profissional}`);
  if (txt(r.cliente)) saida.push(doRamo`Cliente: ${r.cliente}`);
  if (p.acao === "remarcar") {
    if (quando(r.de)) saida.push(`De: ${quando(r.de)}`);
    if (quando(r.para)) saida.push(`Para: ${quando(r.para)}`);
  } else if (quando(r.inicio)) {
    saida.push(`Quando: ${quando(r.inicio)}`);
  }
  if (p.acao === "cancelar" && typeof r.pago_centavos === "number") {
    saida.push(TEXTOS_DO_PAGO.sofia(r.pago_centavos));
  }
  if (p.acao === "cancelar" && r.pago_indisponivel === true) {
    saida.push(TEXTOS_DO_PAGO.indisponivel);
  }
  if (p.acao === "agendar" && typeof r.preco === "number") {
    saida.push(`Preço: ${r.preco.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`);
  }
  return saida;
}

export function CartaoPreviaAcao({
  previa,
  shopId,
  fuso,
  threadId,
}: {
  previa: PreviaAcao;
  shopId: string | null;
  /** shops.timezone: quem confirma lê a hora da loja, não a do aparelho */
  fuso: string;
  threadId: string;
}) {
  const doRamo = useTextoDoRamo();
  const confirmar = useServerFn(confirmarAcaoSofia);
  const cancelar = useServerFn(cancelarAcaoSofiaFn);
  const [estado, setEstado] = useState<
    | { fase: "aguardando"; aviso?: string }
    | { fase: "trabalhando" }
    | { fase: "feito"; semRegistro?: boolean }
    | { fase: "cancelado" }
    | { fase: "recusado"; texto: string }
  >({ fase: "aguardando" });

  // trava síncrona: um segundo clique antes de a tela redesenhar não chama de novo
  const emAndamento = useRef(false);
  const agir = async (acao: "confirmar" | "cancelar") => {
    if (!shopId || emAndamento.current) return;
    emAndamento.current = true;
    setEstado({ fase: "trabalhando" });
    const dados = { nonce: previa.nonce, shopId, threadId };
    try {
      if (acao === "cancelar") {
        const r = await cancelar({ data: dados });
        setEstado(
          r.cancelada
            ? { fase: "cancelado" }
            : {
                fase: "recusado",
                texto:
                  "Não foi possível descartar: a prévia já foi usada, venceu ou não é desta conversa.",
              },
        );
        return;
      }
      const r = await confirmar({ data: dados });
      if (r.status === "done" && r.ok) {
        setEstado({ fase: "feito", semRegistro: r.registro_falhou === true });
        return;
      }
      // pode tentar de novo: plano regularizado, execução ainda em andamento ou
      // resposta perdida (o banco não repete o que já foi feito)
      const retentavel: Record<string, string> = {
        plano_sem_agenda:
          "A agenda pela Sofia é do plano pago. Regularize o plano e tente de novo.",
        em_andamento: "Ainda processando. Tente de novo em instantes.",
        confirmacao_indisponivel:
          "Não foi possível confirmar agora. Nada foi feito; tente de novo.",
        plano_indisponivel:
          "Não foi possível conferir o plano agora. Nada foi feito; tente de novo.",
      };
      if (r.status !== "done" && retentavel[r.motivo]) {
        emAndamento.current = false;
        setEstado({ fase: "aguardando", aviso: retentavel[r.motivo] });
        return;
      }
      const motivo = r.status === "done" ? (r.error ?? "") : r.motivo;
      setEstado({
        fase: "recusado",
        texto:
          MOTIVOS[motivo] ??
          recusaDoIntervalo(motivo) ??
          "Não foi possível concluir. Nada foi feito; peça à Sofia de novo.",
      });
    } catch {
      // a resposta não chegou: tentar de novo é seguro (o nonce é de uso único)
      emAndamento.current = false;
      setEstado({
        fase: "aguardando",
        aviso: "Falha ao falar com o servidor. Tente de novo; o que já foi feito não se repete.",
      });
    }
  };

  // prazo vencido (prévia velha do histórico ou tela aberta): sem botões
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const fim = previa.expiresAt === "" ? NaN : Date.parse(previa.expiresAt);
    if (!Number.isFinite(fim) || fim <= Date.now()) return;
    const relogio = setTimeout(() => setAgora(Date.now()), fim - Date.now() + 50);
    return () => clearTimeout(relogio);
  }, [previa.expiresAt]);
  const prazo = previa.expiresAt === "" ? NaN : Date.parse(previa.expiresAt);
  const vencida = !Number.isFinite(prazo) || prazo <= agora;

  return (
    <div
      className="not-prose mt-2 rounded-md border border-border bg-background p-3 text-sm"
      data-testid="previa-acao"
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
        <CalendarCheck className="h-3.5 w-3.5" /> {TITULO[previa.acao]}
      </div>
      <ul className="mb-2 space-y-0.5">
        {linhas(previa, fuso, doRamo).map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {estado.fase === "aguardando" && vencida ? (
        <div role="status" className="text-xs">
          {MOTIVOS.vencida}
        </div>
      ) : null}
      {estado.fase === "aguardando" && estado.aviso && (
        <div role="status" className="text-xs mb-2">
          {estado.aviso}
        </div>
      )}
      {(estado.fase === "aguardando" && !vencida) || estado.fase === "trabalhando" ? (
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            disabled={estado.fase === "trabalhando" || !shopId}
            onClick={() => agir("confirmar")}
          >
            {estado.fase === "trabalhando" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Confirmar
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={estado.fase === "trabalhando" || !shopId}
            onClick={() => agir("cancelar")}
          >
            Descartar
          </Button>
        </div>
      ) : estado.fase === "aguardando" ? null : (
        <div role="status" className="text-xs">
          {estado.fase === "feito" && FEITO[previa.acao]}
          {estado.fase === "feito" && estado.semRegistro && (
            <> Não peça de novo: confira na Agenda (o registro desta confirmação falhou).</>
          )}
          {estado.fase === "cancelado" && "Prévia descartada. Nada foi feito."}
          {estado.fase === "recusado" && estado.texto}
        </div>
      )}
    </div>
  );
}
