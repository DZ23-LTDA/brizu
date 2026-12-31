import { useEffect, useRef } from "react";
import {
  CheckCircle2,
  QrCode,
  CalendarPlus,
  MessageCircle,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { outroRelogio } from "@/lib/cliente/fuso-da-loja";
import {
  enderecoDoIcs,
  linkDoGoogleAgenda,
  type Compromisso,
} from "@/lib/agenda/expediente/calendario";
import { copyPixCode } from "@/lib/financeiro/pix-clipboard";
import { Row } from "./BookingProgress";
import { TransactionStatus } from "@/lib/contracts/payments-core.contract";

interface ConfirmationScreenProps {
  shopName: string;
  when: string;
  serviceName: string;
  profName: string;
  /** R61: nome ou apelido de quem será atendido, quando o horário é para outra pessoa */
  atendidoNome?: string | null;
  precoEmTexto: string;
  paymentStatus?: TransactionStatus;
  paymentMethod?: "CARD" | "PIX" | "LOCAL";
  pixData?: { brCode: string; qrCode: string };
  onNewBooking: () => void;
  onRetryPayment?: () => void;
  agendamento: BookingConfirmationData["agendamento"];
  /** endereço escrito e fuso da loja, para o calendário */
  local: string;
  fuso: string;
  linkDoHorario?: string | null;
  /** conversa da loja; só para quem chegou pelo WhatsApp */
  voltarAoWhatsApp?: string | null;
  /** resultado do cupom no agendamento: aplicou, não entrou, ou falha de rede */
  avisoDoCupom?: { tipo: "ok" | "aviso"; texto: string } | null;
}

/**
 * Dados que o wizard entrega ao concluir. Mesmo formato que esta tela consome —
 * antes o wizard tipava tudo como `any` e nada garantia que os dois lados
 * concordassem sobre o formato do PIX.
 */
export type BookingConfirmationData = {
  when: string;
  serviceName: string;
  profName: string;
  /** R61: nome ou apelido de quem será atendido, quando o horário é para outra pessoa */
  atendidoNome?: string | null;
  precoEmTexto: string;
  paymentStatus?: TransactionStatus;
  paymentMethod?: "CARD" | "PIX" | "LOCAL";
  pixData?: { brCode: string; qrCode: string };
  /** id e instantes do que foi reservado */
  agendamento: { id: string; inicio: string; fim: string };
  /** ver, remarcar ou cancelar sem conta (o mesmo link dos lembretes); null se não deu para criar */
  linkDoHorario?: string | null;
  /** resultado do cupom no agendamento: aplicou, não entrou, ou falha de rede */
  avisoDoCupom?: { tipo: "ok" | "aviso"; texto: string } | null;
};

export function ConfirmationScreen({
  shopName,
  when,
  serviceName,
  profName,
  atendidoNome,
  precoEmTexto,
  paymentStatus = "PENDING",
  paymentMethod = "LOCAL",
  pixData,
  onNewBooking,
  onRetryPayment,
  agendamento,
  local,
  fuso,
  voltarAoWhatsApp,
  linkDoHorario,
  avisoDoCupom,
}: ConfirmationScreenProps) {
  const outro = outroRelogio(agendamento.inicio, fuso);
  // "Corte para Pedro": o calendário de quem agendou diz de quem é o horário
  const servicoPara = atendidoNome ? `${serviceName} para ${atendidoNome}` : serviceName;
  const isPixPending = paymentMethod === "PIX" && paymentStatus === "PENDING";
  const isLocalPending = paymentMethod === "LOCAL" && paymentStatus === "PENDING";
  const isProcessing = paymentStatus === "PROCESSING";
  const isFailed = paymentStatus === "FAILED";
  // só vai para o calendário o que está de pé: reserva que ainda depende do
  // pagamento online (PIX ou cartão) pode cair
  const isCardPending = paymentMethod === "CARD" && paymentStatus === "PENDING";
  const compromisso: Compromisso | null =
    isFailed || isProcessing || isPixPending || isCardPending
      ? null
      : {
          id: agendamento.id,
          titulo: `${servicoPara} com ${profName} — ${shopName}`,
          inicio: new Date(agendamento.inicio),
          fim: new Date(agendamento.fim),
          local,
          detalhes: `${servicoPara} com ${profName}, ${when}. Agendado pelo Brizu.`,
          fuso,
        };
  // o formulário some: o foco vai ao título para o leitor de tela dizer o resultado
  const tituloRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => tituloRef.current?.focus(), [paymentStatus]);

  return (
    <main
      aria-labelledby="booking-confirmation-title"
      className="flex-1 bg-background flex items-center justify-center px-4 py-8"
    >
      <Card className="max-w-md w-full p-8 text-center border-gold/10">
        {isFailed ? (
          <XCircle className="h-12 w-12 text-destructive mx-auto" />
        ) : isProcessing ? (
          <RefreshCw className="h-12 w-12 text-gold-ink mx-auto animate-spin motion-reduce:animate-none" />
        ) : isPixPending ? (
          <QrCode className="h-12 w-12 text-gold-ink mx-auto" />
        ) : (
          <CheckCircle2 className="h-12 w-12 text-status-sucesso-fg mx-auto" />
        )}

        <h1
          ref={tituloRef}
          tabIndex={-1}
          id="booking-confirmation-title"
          className="titulo-tela mt-4"
        >
          {isFailed
            ? "Falha no pagamento"
            : isProcessing
              ? "Processando pagamento..."
              : isPixPending
                ? "Aguardando PIX"
                : isLocalPending
                  ? "Agendamento solicitado!"
                  : "Agendamento confirmado!"}
        </h1>

        <p className="text-sm text-muted-foreground mt-1">
          {isFailed
            ? "Não foi possível processar seu pagamento."
            : isProcessing
              ? "Estamos confirmando os detalhes com o banco."
              : isPixPending
                ? "Utilize o código abaixo para pagar."
                : isLocalPending
                  ? "A empresa recebeu sua solicitação. O pagamento será feito no estabelecimento."
                  : "Você receberá uma confirmação em breve."}
        </p>

        {isPixPending && pixData && (
          <div className="mt-6 p-4 bg-muted/50 rounded-xl border border-border space-y-4">
            <div className="aspect-square w-48 mx-auto bg-white p-2 rounded-lg border">
              <img src={pixData.qrCode} alt="QR Code PIX" className="w-full h-full" />
            </div>
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground font-bold">Copia e Cola</p>
              <code className="text-xs block break-all bg-background p-2 rounded border">
                {pixData.brCode}
              </code>
              <Button
                size="sm"
                variant="outline"
                className="w-full text-xs"
                onClick={() => void copyPixCode(pixData.brCode)}
              >
                Copiar código
              </Button>
            </div>
          </div>
        )}

        <div className="mt-6 text-left space-y-2 text-sm border-t pt-4">
          <Row label="Estabelecimento" value={shopName} />
          <Row label="Serviço" value={serviceName} />
          {atendidoNome ? <Row label="Para" value={atendidoNome} /> : null}
          <Row label="Profissional" value={profName} />
          <Row label="Quando" value={outro ? `${when}, ${outro.daLoja}` : when} />
          {outro && <Row label="No seu aparelho" value={outro.noAparelho} />}
          <div className="flex justify-between gap-3 font-bold text-foreground">
            <span>Total</span>
            <span>{precoEmTexto}</span>
          </div>
          {avisoDoCupom ? (
            <p
              data-testid="aviso-do-cupom"
              className={`text-sm ${
                avisoDoCupom.tipo === "ok" ? "text-foreground" : "text-muted-foreground"
              }`}
              role={avisoDoCupom.tipo === "aviso" ? "status" : undefined}
            >
              {avisoDoCupom.texto}
            </p>
          ) : null}
        </div>

        {compromisso && (
          <div
            role="group"
            aria-label="Adicionar ao calendário"
            className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            <Button asChild variant="outline">
              <a href={enderecoDoIcs(compromisso, new Date())} download="agendamento.ics">
                <CalendarPlus className="mr-1 h-4 w-4" aria-hidden="true" />
                Salvar no calendário
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href={linkDoGoogleAgenda(compromisso)} target="_blank" rel="noopener noreferrer">
                <CalendarPlus className="mr-1 h-4 w-4" aria-hidden="true" />
                Google Agenda
              </a>
            </Button>
          </div>
        )}

        <div className="mt-8 flex flex-col gap-2">
          {linkDoHorario && !isFailed && (
            <>
              <Button asChild variant="secondary" className="w-full">
                <a href={linkDoHorario}>Ver, remarcar ou cancelar meu horário</a>
              </Button>
              <p className="text-center text-xs text-muted-foreground">
                Guarde este link: com ele você vê, remarca ou cancela este horário, mesmo sem conta.
              </p>
            </>
          )}
          {voltarAoWhatsApp && (
            <Button asChild className="w-full" variant="secondary">
              <a href={voltarAoWhatsApp}>
                <MessageCircle className="mr-1 h-4 w-4" aria-hidden="true" />
                Voltar ao WhatsApp
              </a>
            </Button>
          )}
          {isFailed && (
            <Button className="w-full" onClick={onRetryPayment}>
              Tentar novamente
            </Button>
          )}
          <Button
            className="w-full"
            variant={isFailed ? "outline" : "default"}
            onClick={onNewBooking}
          >
            {isFailed ? "Voltar ao início" : "Fazer novo agendamento"}
          </Button>
        </div>
      </Card>
    </main>
  );
}
