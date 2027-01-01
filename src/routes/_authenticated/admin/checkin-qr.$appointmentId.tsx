import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Loader2, Printer } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Button } from "@/components/ui/button";
import { ERRO_DO_CODIGO, SEM_CODIGO, lerEnderecoDoCheckin } from "@/lib/agenda/codigo-do-checkin";
import { CODIGO_OCULTO, emSuporte } from "@/lib/conta/aba-do-suporte";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/checkin-qr/$appointmentId")({
  component: CheckinQrPage,
});

type AppointmentInfo = {
  id: string;
  starts_at: string;
  clients: { name: string } | null;
  services: { name: string } | null;
  shops: { name: string } | null;
};

function CheckinQrPage() {
  const doRamo = useTextoDoRamo();
  const { appointmentId } = Route.useParams();
  // só agendamento da loja do CONTEXTO ATIVO: quem é da equipe de duas lojas, ativa na B,
  // não vê pelo id um agendamento da loja A (o RLS deixaria, por ser membro das duas)
  const { shop } = useActiveShop({ kind: "admin" });
  const lojaAtiva = shop?.id ?? null;
  // resultado preso à loja e ao agendamento que o buscaram (troca de loja não mostra o da outra)
  const [lido, setLido] = useState<{
    chave: string;
    apt: AppointmentInfo | null;
    url?: string | null;
    erro: string | null;
  } | null>(null);
  const chave = lojaAtiva ? `${lojaAtiva}:${appointmentId}` : null;

  useEffect(() => {
    if (!lojaAtiva || !chave || emSuporte()) return;
    let cancelado = false;
    (async () => {
      const { data, error } = await supabase
        .from("appointments")
        .select("id, starts_at, clients(name), services(name), shops(name)")
        .eq("id", appointmentId)
        .eq("shop_id", lojaAtiva)
        .maybeSingle();
      if (cancelado) return;
      if (error) {
        setLido({
          chave,
          apt: null,
          erro: "Não foi possível carregar o agendamento. Tente de novo.",
        });
        return;
      }
      if (!data) {
        setLido({ chave, apt: null, erro: "Agendamento não encontrado neste estabelecimento." });
        return;
      }
      // o código só depois de conferido o estabelecimento ativo
      try {
        const url = await lerEnderecoDoCheckin(appointmentId);
        if (!cancelado)
          setLido({ chave, apt: data as unknown as AppointmentInfo, url, erro: null });
      } catch {
        if (!cancelado) setLido({ chave, apt: null, erro: ERRO_DO_CODIGO });
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [appointmentId, lojaAtiva, chave]);

  const atual = lido && lido.chave === chave ? lido : null;
  const apt = atual?.apt ?? null;
  const error = atual?.erro ?? null;

  if (emSuporte()) {
    return <div className="p-8 text-center text-muted-foreground">{CODIGO_OCULTO}</div>;
  }
  if (error) {
    return (
      <div role="alert" className="p-8 text-center text-destructive">
        {error}
      </div>
    );
  }
  if (!apt) {
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  const url = atual?.url;
  if (!url) {
    return <div className="p-8 text-center text-muted-foreground">{SEM_CODIGO}</div>;
  }

  const when = formatDateTimeLocal(apt.starts_at, relogioDaLoja(shop));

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
            <div className="text-sm text-status-neutro">Chegada</div>
            <h1 className="text-2xl font-bold mt-1">{apt.shops?.name ?? "Estabelecimento"}</h1>
          </div>

          <div className="flex justify-center">
            <QRCodeSVG
              value={url}
              size={260}
              level="M"
              includeMargin
              title="QR de chegada do horário"
            />
          </div>

          <div className="space-y-1">
            <div className="text-3xl font-bold">{apt.clients?.name ?? doRamo("Cliente")}</div>
            <div className="text-lg text-status-neutro">{apt.services?.name ?? ""}</div>
            <div className="text-lg font-semibold">{when}</div>
          </div>

          <div className="text-xs text-status-neutro break-all">{url}</div>
          <div className="text-sm text-status-neutro">
            Aponte a câmera do celular para confirmar sua chegada.
          </div>
        </div>
      </div>
    </>
  );
}
