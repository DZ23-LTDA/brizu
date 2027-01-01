import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FolhaInstalar } from "@/components/pwa/folha-instalar";
import { calarConviteDeVez, podeConvidar, silenciarConvite } from "@/lib/infra/convite-instalar";
import { usePwaInstall } from "@/lib/infra/pwa-install";

/** Dentro do app de loja não há o que instalar (marca posta por lib/infra/app-nativo.ts). */
const noAppDaLoja = () =>
  typeof document !== "undefined" && document.documentElement.hasAttribute("data-app-nativo");

/** Convite que aparece sozinho no Início da conta, depois de um horário marcado. */
export function ConviteInstalar() {
  const estado = usePwaInstall();
  const [aberta, setAberta] = useState(false);

  useEffect(() => {
    if (estado === "instalado") {
      calarConviteDeVez();
      setAberta(false);
      return;
    }
    // sozinho só onde há caminho certo (botão nativo ou iPhone) e em tela de toque
    const temCaminho = estado === "pronto" || estado === "ios";
    const celular = window.matchMedia?.("(pointer: coarse)")?.matches;
    if (temCaminho && celular && !noAppDaLoja() && podeConvidar()) {
      setAberta(true);
      // vista uma vez, não reabre a cada visita, mesmo que saia da tela sem fechar
      silenciarConvite();
    }
  }, [estado]);

  return <FolhaInstalar aberta={aberta} onFechar={() => setAberta(false)} />;
}

/** Entrada permanente no Perfil. */
export function CartaoInstalarApp() {
  const estado = usePwaInstall();
  const [aberta, setAberta] = useState(false);

  if (estado === "instalado" || noAppDaLoja()) return null;

  return (
    <Card className="p-5 space-y-3">
      <h2 className="font-semibold">Brizu na tela do celular</h2>
      <p className="text-sm text-muted-foreground">
        Abra sua conta com um toque, sem procurar no navegador.
      </p>
      <Button variant="outline" className="min-h-11" onClick={() => setAberta(true)}>
        Instalar o app
      </Button>
      <FolhaInstalar aberta={aberta} onFechar={() => setAberta(false)} />
    </Card>
  );
}
