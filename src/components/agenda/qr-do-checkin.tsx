import { useEffect, useState } from "react";
import { Loader2, QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ERRO_DO_CODIGO, SEM_CODIGO, lerEnderecoDoCheckin } from "@/lib/agenda/codigo-do-checkin";
import { emSuporte } from "@/lib/conta/aba-do-suporte";

/** O QR de chegada de um horário. O código é pedido só ao abrir, e a aba do suporte não tem o botão. */
export function QrDoCheckin({ appointmentId }: { appointmentId: string }) {
  if (emSuporte()) return null;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          title="QR de chegada"
          aria-label="QR de chegada"
          className="any-pointer-coarse:min-w-11"
        >
          <QrCode className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>QR de chegada</DialogTitle>
        </DialogHeader>
        <Codigo key={appointmentId} appointmentId={appointmentId} />
      </DialogContent>
    </Dialog>
  );
}

function Codigo({ appointmentId }: { appointmentId: string }) {
  const [tentativa, setTentativa] = useState(0);
  const [lido, setLido] = useState<{ url: string | null } | "erro" | null>(null);

  useEffect(() => {
    let cancelado = false;
    lerEnderecoDoCheckin(appointmentId).then(
      (url) => !cancelado && setLido({ url }),
      () => !cancelado && setLido("erro"),
    );
    return () => {
      cancelado = true;
    };
  }, [appointmentId, tentativa]);

  if (lido === "erro")
    return (
      <AvisoDeErro
        mensagem={ERRO_DO_CODIGO}
        onTentar={() => {
          setLido(null);
          setTentativa((n) => n + 1);
        }}
      />
    );
  if (!lido)
    return (
      <div
        role="status"
        aria-label="Carregando o QR de chegada"
        className="flex justify-center p-8"
      >
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  if (!lido.url) return <p className="p-4 text-center text-muted-foreground">{SEM_CODIGO}</p>;
  return (
    <div className="flex flex-col items-center gap-3 p-4">
      <QRCodeSVG value={lido.url} size={220} title="QR de chegada do horário" />
      <p className="text-xs text-muted-foreground break-all text-center">{lido.url}</p>
    </div>
  );
}
