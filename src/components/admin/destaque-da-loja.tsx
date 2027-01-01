/**
 * Destaque patrocinado na visão do estabelecimento: a situação do próprio destaque e, só com a venda ligada, os
 * pacotes. Com a venda desligada não há preço nem botão de contratar. Quem lê é a responsável (o banco confere).
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { formatCents, formatDateBR } from "@/lib/comum/format";
import { RAMOS } from "@/lib/loja/ramos";
import { fraseDaRecusa, type DestaqueDaLoja as Dados } from "@/lib/marketplace/destaque";

type Estado =
  | { tipo: "carregando" }
  | { tipo: "erro" }
  | { tipo: "sem-permissao" }
  | { tipo: "pronto"; dados: Dados };

export function DestaqueDaLoja({ shopId, fuso }: { shopId: string; fuso: string }) {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [tentativa, setTentativa] = useState(0);
  const repetir = useCallback(() => setTentativa((n) => n + 1), []);

  useEffect(() => {
    let cancelado = false;
    setEstado({ tipo: "carregando" });
    void (async () => {
      const r = await supabase.rpc("brizu_destaque_da_loja", { _shop_id: shopId });
      if (cancelado) return;
      if (r.error)
        return setEstado({
          tipo: r.error.message === "so_responsavel" ? "sem-permissao" : "erro",
        });
      setEstado({ tipo: "pronto", dados: r.data as unknown as Dados });
    })();
    return () => {
      cancelado = true;
    };
  }, [shopId, tentativa]);

  if (estado.tipo === "sem-permissao") return null;

  return (
    <Card className="space-y-3 p-5">
      <h2 className="text-lg font-semibold">Destaque no marketplace</h2>
      {estado.tipo === "carregando" ? (
        <Loader2 className="h-5 w-5 animate-spin" aria-label="Carregando" />
      ) : estado.tipo === "erro" ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-destructive">Não foi possível carregar o destaque.</p>
          <Button size="sm" variant="outline" onClick={repetir}>
            Tentar de novo
          </Button>
        </div>
      ) : (
        <Conteudo dados={estado.dados} fuso={fuso} />
      )}
    </Card>
  );
}

function Conteudo({ dados, fuso }: { dados: Dados; fuso: string }) {
  const { atual } = dados;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground">
        O estabelecimento em destaque aparece no topo da cidade, com o selo Patrocinado.
      </p>
      {atual ? (
        <>
          <Andamento
            atual={atual}
            vagas={dados.vagas}
            fuso={fuso}
            naVitrine={dados.assumido && dados.na_vitrine}
          />
          {!dados.assumido || !dados.na_vitrine ? (
            <p role="status" className="text-destructive">
              O estabelecimento não está aparecendo na vitrine, por isso o destaque não sai no topo.
              Ligue a agenda online e confira serviços e horários.
            </p>
          ) : null}
        </>
      ) : !dados.assumido ? (
        <p>{fraseDaRecusa({ message: "perfil_nao_assumido" })}</p>
      ) : !dados.na_vitrine ? (
        <p>
          Para ser destacado, o estabelecimento precisa aparecer na vitrine: ligue a agenda online e
          confira serviços e horários.
        </p>
      ) : null}
      {!atual && dados.ultimo_fim ? (
        <p>Seu último destaque terminou em {formatDateBR(dados.ultimo_fim, fuso)}.</p>
      ) : null}
      {dados.venda_ligada && dados.pacotes ? (
        !atual && dados.assumido && dados.na_vitrine ? (
          <>
            <ul className="space-y-1">
              {dados.pacotes.map((p) => (
                <li key={p.dias}>
                  {p.dias} dias: {formatCents(p.preco_cents ?? 0)}
                </li>
              ))}
            </ul>
            <Button asChild className="any-pointer-coarse:min-h-11">
              <Link to="/contato">Falar com o Brizu para contratar</Link>
            </Button>
          </>
        ) : null
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Venda desligada</Badge> O destaque ainda não está à venda.
        </div>
      )}
    </div>
  );
}

function Andamento({
  atual,
  vagas,
  fuso,
  naVitrine,
}: {
  atual: NonNullable<Dados["atual"]>;
  vagas: number;
  fuso: string;
  /** fora da vitrine não há fatia de tempo para mostrar */
  naVitrine: boolean;
}) {
  const ramo = RAMOS.find((r) => r.id === atual.ramo)?.nome ?? atual.ramo;
  const parte = Math.min(100, Math.round((vagas / atual.participantes) * 100));
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={atual.no_ar ? "default" : "outline"}>
          {atual.no_ar ? "No topo agora" : "Fora do topo agora"}
        </Badge>{" "}
        Destaque de {ramo} até {formatDateBR(atual.fim, fuso)}.
      </div>
      {atual.mudou_de_lugar ? (
        <p role="status" className="text-destructive">
          O cadastro mudou de cidade ou de ramo depois da contratação, por isso o destaque não
          aparece. Fale com o Brizu.
        </p>
      ) : naVitrine && atual.participantes > vagas ? (
        <p>
          Hoje {atual.participantes} estabelecimentos revezam {vagas} posições na sua cidade e ramo:
          as posições trocam a cada hora e você aparece em cerca de {parte}% do tempo.
        </p>
      ) : null}
    </div>
  );
}
