/**
 * "Avisos e ofertas" (F27-8, LGPD art. 8º): a pessoa liga e desliga, loja por
 * loja, o consentimento de marketing. O texto do aceite vem do banco, o mesmo
 * lugar que o grava como prova; aqui não há cópia dele.
 *
 * TEXTO PROPOSTO, PENDENTE DA DONA (private.brizu_texto_do_aceite_de_marketing,
 * 20261124002800): o passo 0c do pré-voo segura o deploy até a aprovação.
 */
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { dataCurta } from "@/lib/lgpd/datas";
import { logger } from "@/lib/infra/logger";

type Loja = {
  shop_id: string;
  loja: string;
  aceito: boolean;
  atualizado_em: string | null;
  texto: string;
  versao: string;
  impedimento: string | null;
};

/** Por que o aceite não é oferecido (o banco recusaria). */
const MOTIVO: Record<string, string> = {
  equipe: "Você faz parte da equipe deste estabelecimento, então o aceite não é oferecido aqui.",
  telefone_nao_confirmado:
    "Para ligar, o telefone do seu cadastro neste estabelecimento precisa estar confirmado na sua conta, com o código recebido no próprio número.",
};

type Estado = { tipo: "carregando" } | { tipo: "erro" } | { tipo: "pronto"; lojas: Loja[] };

function situacao(loja: Loja): string {
  if (!loja.atualizado_em) return "Desligado.";
  return `${loja.aceito ? "Ligado" : "Desligado"} desde ${dataCurta(loja.atualizado_em)}.`;
}

export function CartaoAvisosEOfertas() {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [salvando, setSalvando] = useState<string | null>(null);

  // silencioso: depois de gravar, a lista não pisca nem perde o foco do controle
  const carregar = useCallback(async (silencioso = false) => {
    if (!silencioso) setEstado({ tipo: "carregando" });
    try {
      const { data, error } = await supabase.rpc("brizu_meus_consentimentos");
      if (error) throw error;
      setEstado({ tipo: "pronto", lojas: data ?? [] });
    } catch (e) {
      logger.error("[consentimento] leitura falhou", (e as Error).message);
      // sem saber como está, não mostra controle nenhum
      setEstado({ tipo: "erro" });
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function mudar(loja: Loja, aceito: boolean) {
    setSalvando(loja.shop_id);
    try {
      const { error } = await supabase.rpc("brizu_definir_meu_consentimento", {
        _shop_id: loja.shop_id,
        _aceito: aceito,
        _versao: loja.versao,
      });
      if (error) throw error;
      toast.success(
        aceito
          ? `Pronto: ${loja.loja} pode mandar ofertas.`
          : `Pronto: ${loja.loja} não vai mais mandar ofertas.`,
      );
    } catch (e) {
      const motivo = (e as { message?: string }).message ?? "";
      logger.error("[consentimento] gravação falhou", motivo);
      toast.error(
        motivo.includes("texto_desatualizado")
          ? "O texto mudou. Leia de novo e ligue se concordar."
          : motivo.includes("telefone_nao_confirmado")
            ? MOTIVO.telefone_nao_confirmado
            : "Não conseguimos salvar sua escolha. Tente de novo.",
      );
    }
    // mostra o que está gravado, tenha dado certo ou não
    await carregar(true);
    setSalvando(null);
  }

  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Avisos e ofertas</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Você escolhe, estabelecimento por estabelecimento, quem pode mandar ofertas. Começa
          desligado. Mensagens sobre os seus horários não dependem desta escolha.
        </p>
      </div>
      <div aria-live="polite" className="text-sm">
        {estado.tipo === "carregando" && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando suas
            escolhas…
          </p>
        )}
        {estado.tipo === "erro" && (
          <div className="space-y-2">
            <p className="text-destructive">Não conseguimos carregar suas escolhas agora.</p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => void carregar()}
            >
              Tentar carregar suas escolhas de novo
            </Button>
          </div>
        )}
        {estado.tipo === "pronto" && estado.lojas.length === 0 && (
          <p className="text-muted-foreground">
            Você ainda não tem cadastro em nenhum estabelecimento, então não há o que escolher.
          </p>
        )}
        {estado.tipo === "pronto" && estado.lojas.length > 0 && (
          <ul className="divide-y">
            {estado.lojas.map((loja) => {
              const id = `ofertas-${loja.shop_id}`;
              // desligar sempre pode; ligar, só sem impedimento
              const podeMexer = loja.aceito || !loja.impedimento;
              return (
                <li key={loja.shop_id} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p id={`${id}-loja`} className="break-words font-medium">
                      {loja.loja}
                    </p>
                    {podeMexer ? (
                      <Label htmlFor={id} className="block font-normal leading-snug">
                        {loja.texto}
                      </Label>
                    ) : (
                      <p className="text-muted-foreground">
                        {MOTIVO[loja.impedimento ?? ""] ?? "O aceite não está disponível aqui."}
                      </p>
                    )}
                    <p id={`${id}-situacao`} className="text-xs text-muted-foreground">
                      {salvando === loja.shop_id ? "Salvando…" : situacao(loja)}
                    </p>
                  </div>
                  {podeMexer && (
                    <Switch
                      id={id}
                      checked={loja.aceito}
                      disabled={salvando !== null}
                      aria-describedby={`${id}-situacao`}
                      onCheckedChange={(v) => void mudar(loja, v)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}
