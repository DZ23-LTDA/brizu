import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { aoPedirConfirmacao } from "@/lib/conta/pedir-confirmacao";

/** Uma ação sensível foi recusada por login antigo. Vale para qualquer tela da área logada. */
export function ConfirmeQueEVoce() {
  const [aberto, setAberto] = useState(false);
  useEffect(() => aoPedirConfirmacao(() => setAberto(true)), []);

  async function entrarDeNovo() {
    const volta = window.location.pathname + window.location.search;
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    window.location.assign(`/login?redirect=${encodeURIComponent(volta)}`);
  }

  return (
    <AlertDialog open={aberto} onOpenChange={setAberto}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Confirme que é você</AlertDialogTitle>
          <AlertDialogDescription>
            Esta ação pede uma entrada de até 15 minutos atrás. Entre de novo e você volta para esta
            tela. O que ainda não foi salvo aqui se perde.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11">Agora não</AlertDialogCancel>
          <AlertDialogAction
            className="min-h-11"
            onClick={(e) => {
              e.preventDefault();
              void entrarDeNovo();
            }}
          >
            Entrar de novo
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
