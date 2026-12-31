/**
 * O que o cliente faz com um horário marcado, na conta dele (Meus agendamentos):
 * ver o endereço, abrir o mapa, salvar no calendário e dizer "vou comparecer".
 * Antes isso estava espalhado: o calendário só na tela final, o mapa só no
 * lembrete e a confirmação só no link do horário.
 *
 * Estados: sem endereço preenchido não há "Como chegar",
 * mas o calendário e a confirmação seguem; presença já confirmada vira texto;
 * confirmar com erro avisa e deixa tentar de novo.
 */
import { CalendarCheck, Loader2 } from "lucide-react";
import { useState } from "react";

import { AvisarAtraso } from "@/components/horario/avisar-atraso";
import { ComoChegarECalendario } from "@/components/horario/como-chegar-e-calendario";
import { Button } from "@/components/ui/button";
import type { ContatoParaChegar } from "@/lib/cliente/contatos-das-lojas";
import { vibrar } from "@/lib/infra/vibrar";
import { confirmarMinhaPresenca } from "@/lib/cliente/confirmar-presenca.functions";
import { compromissoDaConta, type HorarioDoCliente } from "@/lib/cliente/compromisso-da-conta";
import { fusoDaLojaParaCliente } from "@/lib/cliente/fuso-da-loja";
import { contatosDaLoja, enderecoEscrito, numeroDoWhatsApp } from "@/lib/loja/contato-loja";

export function ChegadaEPresenca({
  horario,
  contato,
}: {
  horario: HorarioDoCliente;
  contato: ContatoParaChegar | null;
}) {
  const [confirmouAqui, setConfirmouAqui] = useState(false);
  // o que o banco já sabe vale mesmo depois de a lista recarregar
  const confirmada = confirmouAqui || !!horario.client_confirmed_at;
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<
    "falha" | "encerrado" | "nao_encontrado" | "somente_leitura" | null
  >(null);

  const local = contato ? enderecoEscrito(contato) : "";
  const rota = contato ? contatosDaLoja(contato).rota : null;
  const compromisso = compromissoDaConta(horario, local);

  async function confirmar() {
    setEnviando(true);
    setErro(null);
    try {
      const r = await confirmarMinhaPresenca({ data: { appointmentId: horario.id } });
      if (r.ok) {
        vibrar();
        setConfirmouAqui(true);
      } else setErro(r.motivo);
    } catch {
      setErro("falha");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="mt-3 grid gap-2" data-testid="chegada-e-presenca">
      {local ? (
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{local}</p>
      ) : null}
      {confirmada ? (
        <p className="text-sm font-medium" role="status">
          Presença confirmada. Até lá!
        </p>
      ) : (
        <Button type="button" size="sm" disabled={enviando} onClick={() => void confirmar()}>
          {enviando ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <CalendarCheck className="mr-1 h-4 w-4" aria-hidden="true" />
          )}
          Vou comparecer
        </Button>
      )}
      {erro ? (
        <p role="alert" className="text-sm text-destructive">
          {erro === "encerrado"
            ? "Este horário já passou ou foi encerrado."
            : erro === "nao_encontrado"
              ? "Não encontramos este agendamento na sua conta."
              : erro === "somente_leitura"
                ? "O estabelecimento não está aceitando alterações pelo app agora. Fale com o estabelecimento."
                : "Não foi possível confirmar agora. Tente de novo."}
        </p>
      ) : null}
      <AvisarAtraso
        telefone={numeroDoWhatsApp(contato?.whatsapp, contato?.phone)}
        inicio={horario.starts_at}
        fuso={fusoDaLojaParaCliente(horario.fuso)}
      />
      <ComoChegarECalendario compromisso={compromisso} rota={rota} />
    </div>
  );
}
