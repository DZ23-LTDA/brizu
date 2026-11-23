import { CheckCircle2, QrCode, CreditCard, ArrowRight, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/format";
import { copyPixCode } from "@/lib/pix-clipboard";
import { Row } from "./BookingProgress";
import { TransactionStatus } from "@/lib/contracts/payments-core.contract";

interface ConfirmationScreenProps {
  shopName: string;
  when: string;
  serviceName: string;
  profName: string;
  price: number;
  paymentStatus?: TransactionStatus;
  paymentMethod?: "CARD" | "PIX" | "LOCAL";
  pixData?: { brCode: string; qrCode: string };
  onNewBooking: () => void;
  onRetryPayment?: () => void;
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
  price: number;
  paymentStatus?: TransactionStatus;
  paymentMethod?: "CARD" | "PIX" | "LOCAL";
  pixData?: { brCode: string; qrCode: string };
};

export function ConfirmationScreen({
  shopName,
  when,
  serviceName,
  profName,
  price,
  paymentStatus = "PENDING",
  paymentMethod = "LOCAL",
  pixData,
  onNewBooking,
  onRetryPayment,
}: ConfirmationScreenProps) {
  const isPixPending = paymentMethod === "PIX" && paymentStatus === "PENDING";
  const isLocalPending = paymentMethod === "LOCAL" && paymentStatus === "PENDING";
  const isProcessing = paymentStatus === "PROCESSING";
  const isFailed = paymentStatus === "FAILED";

  return (
    <main
      aria-labelledby="booking-confirmation-title"
      className="min-h-screen bg-background flex items-center justify-center px-4 py-8"
    >
      <Card className="max-w-md w-full p-8 text-center border-gold/10">
        {isFailed ? (
          <XCircle className="h-12 w-12 text-destructive mx-auto" />
        ) : isProcessing ? (
          <RefreshCw className="h-12 w-12 text-gold-ink mx-auto animate-spin" />
        ) : isPixPending ? (
          <QrCode className="h-12 w-12 text-gold-ink mx-auto" />
        ) : (
          <CheckCircle2 className="h-12 w-12 text-emerald-700 dark:text-emerald-400 mx-auto" />
        )}

        <h1 id="booking-confirmation-title" className="mt-4 text-2xl font-bold tracking-tight">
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
              <p className="text-[10px] text-muted-foreground uppercase font-bold tracking-widest">
                Copia e Cola
              </p>
              <code className="text-[10px] block break-all bg-background p-2 rounded border">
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
          <Row label="Profissional" value={profName} />
          <Row label="Quando" value={when} />
          <div className="flex justify-between gap-3 font-bold text-foreground">
            <span>Total</span>
            <span>{formatMoney(price)}</span>
          </div>
        </div>

        <div className="mt-8 flex flex-col gap-2">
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
