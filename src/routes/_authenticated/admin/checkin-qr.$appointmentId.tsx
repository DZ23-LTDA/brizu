import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Loader2, Printer } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { PUBLIC_APP_URL } from "@/lib/public-url";

export const Route = createFileRoute("/_authenticated/admin/checkin-qr/$appointmentId")({
  component: CheckinQrPage,
});

type AppointmentInfo = {
  id: string;
  check_in_token: string | null;
  starts_at: string;
  clients: { name: string } | null;
  services: { name: string } | null;
  shops: { name: string } | null;
};

function CheckinQrPage() {
  const { appointmentId } = Route.useParams();
  const [apt, setApt] = useState<AppointmentInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const { data, error } = await supabase
        .from("appointments")
        .select("id, check_in_token, starts_at, clients(name), services(name), shops(name)")
        .eq("id", appointmentId)
        .maybeSingle();
      if (error) {
        setError(error.message);
        return;
      }
      if (!data) {
        setError("Agendamento não encontrado");
        return;
      }
      setApt(data as unknown as AppointmentInfo);
    })();
  }, [appointmentId]);

  if (error) {
    return <div className="p-8 text-center text-destructive">{error}</div>;
  }
  if (!apt) {
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!apt.check_in_token) {
    return (
      <div className="p-8 text-center text-muted-foreground">
        Este agendamento ainda não possui token de check-in.
      </div>
    );
  }

  const url = `${PUBLIC_APP_URL}/checkin/${apt.check_in_token}`;
  const when = new Date(apt.starts_at).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  });

  return (
    <>
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: white !important; }
          .print-card { box-shadow: none !important; border: none !important; }
        }
      `}</style>
      <div className="min-h-screen flex flex-col items-center justify-center gap-6 p-8 bg-background">
        <div className="no-print w-full max-w-md flex justify-end">
          <Button onClick={() => window.print()} size="sm">
            <Printer className="h-4 w-4 mr-2" /> Imprimir
          </Button>
        </div>

        <div className="print-card bg-white text-black rounded-2xl shadow-lg p-10 max-w-md w-full text-center space-y-6 border">
          <div>
            <div className="text-sm uppercase tracking-widest text-gray-500">Check-in</div>
            <div className="text-2xl font-bold mt-1">{apt.shops?.name ?? "Estabelecimento"}</div>
          </div>

          <div className="flex justify-center">
            <QRCodeSVG value={url} size={260} level="M" includeMargin />
          </div>

          <div className="space-y-1">
            <div className="text-3xl font-bold">{apt.clients?.name ?? "Cliente"}</div>
            <div className="text-lg text-gray-700">{apt.services?.name ?? ""}</div>
            <div className="text-lg font-semibold">{when}</div>
          </div>

          <div className="text-xs text-gray-500 break-all">{url}</div>
          <div className="text-sm text-gray-700">
            Aponte a câmera do celular para confirmar sua chegada.
          </div>
        </div>
      </div>
    </>
  );
}
