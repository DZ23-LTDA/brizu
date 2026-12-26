/**
 * "Avisos neste aparelho" na conta do cliente (R62, F3 da 3275; o lembrete entra com a F4). O botão já existia só no painel da
 * equipe; o cliente recebia o aviso de confirmação, remarcação e cancelamento por push mas não tinha onde
 * se inscrever.
 *
 * Nada é pedido ao navegador antes do toque no botão. Quando o aviso não pode funcionar, o cartão diz POR
 * QUÊ e o que fazer (no iPhone ele só funciona com o Brizu instalado na tela de início; permissão recusada
 * tem o caminho para liberar), em vez de sumir calado. Quando o servidor não envia push (sem configuração),
 * o cartão não aparece: não há botão que não faça nada. No app nativo o registro é por loja e o cliente
 * ainda não tem esse caminho, então o cartão também não aparece.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { EnablePushButton } from "@/components/push/enable-push-button";
import { Card } from "@/components/ui/card";
import { platform } from "@/lib/conta/secure-storage";
import { logger } from "@/lib/infra/logger";
import {
  getPermission,
  isPushSupported,
  pushDisponivel,
  pushNoServidor,
} from "@/lib/infra/push-client";
import { ehIos, estaInstalado } from "@/lib/infra/pwa-install";

type Situacao =
  | "verificando"
  | "oculto"
  | "ios_sem_instalar"
  | "sem_suporte"
  | "bloqueado"
  | "oferecer";

async function descobrirSituacao(): Promise<Situacao> {
  if ((await platform()) !== "web") return "oculto";
  // sem push no servidor (ou sem resposta) não há o que explicar nem oferecer
  if ((await pushNoServidor()) !== true) return "oculto";
  // no iPhone o navegador só oferece push ao app instalado: sem isso a API nem existe
  if (ehIos() && !estaInstalado()) return "ios_sem_instalar";
  if (!isPushSupported()) return "sem_suporte";
  if (getPermission() === "denied") return "bloqueado";
  // sem service worker ativo (ou sem resposta): nada a oferecer agora
  return (await pushDisponivel()) === true ? "oferecer" : "oculto";
}

export function CartaoAvisosNoCelular() {
  const [situacao, setSituacao] = useState<Situacao>("verificando");

  // só vale a conferência MAIS RECENTE (foco, visibilidade e clique podem se cruzar)
  const geracao = useRef(0);

  const conferir = useCallback(async () => {
    const minha = ++geracao.current;
    let nova: Situacao = "oculto";
    try {
      nova = await descobrirSituacao();
    } catch (err) {
      logger.warn("[push] não foi possível saber se o aviso está disponível", err);
    }
    if (geracao.current === minha) setSituacao(nova);
  }, []);

  useEffect(() => {
    void conferir();
    // a pessoa liberou nos ajustes e voltou (no celular, visibilitychange chega quando focus não)
    const aoVoltar = () => void conferir();
    const aoFicarVisivel = () => {
      if (document.visibilityState === "visible") void conferir();
    };
    window.addEventListener("focus", aoVoltar);
    document.addEventListener("visibilitychange", aoFicarVisivel);
    return () => {
      window.removeEventListener("focus", aoVoltar);
      document.removeEventListener("visibilitychange", aoFicarVisivel);
    };
  }, [conferir]);

  if (situacao === "verificando" || situacao === "oculto") return null;

  return (
    <Card className="p-5 space-y-3" aria-label="Avisos neste aparelho">
      <h2 className="font-semibold">Avisos neste aparelho</h2>
      <p className="text-sm text-muted-foreground">
        Receba o lembrete, a confirmação, a remarcação e o cancelamento dos seus horários, mesmo com
        o Brizu fechado.
      </p>
      {situacao === "oferecer" && (
        <EnablePushButton rotuloSempre aoTerminar={() => void conferir()} />
      )}
      {situacao === "ios_sem_instalar" && (
        <p className="text-sm" role="note">
          No iPhone e no iPad, o aviso só funciona com o Brizu na tela de início: no Safari, toque
          em Compartilhar, depois em "Adicionar à Tela de Início", abra o Brizu pelo ícone e ative
          aqui.
        </p>
      )}
      {situacao === "sem_suporte" && (
        <p className="text-sm" role="note">
          Este navegador não recebe avisos. Abra o Brizu no Chrome, no Edge, no Firefox ou no Safari
          atualizado.
        </p>
      )}
      {situacao === "bloqueado" && (
        <p className="text-sm" role="note">
          {ehIos()
            ? 'Os avisos estão bloqueados. Para liberar, abra Ajustes do aparelho, toque em "Notificações", escolha o Brizu, permita os avisos e volte aqui.'
            : 'Os avisos estão bloqueados neste navegador. Para liberar, abra as configurações do site (o cadeado ao lado do endereço), permita "Notificações" e volte a esta página.'}
        </p>
      )}
    </Card>
  );
}
