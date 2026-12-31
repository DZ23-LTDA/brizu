import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUserContexts } from "@/hooks/use-contexts";
import { supabase } from "@/integrations/supabase/client";
import { formatDateBR } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { donaDaLoja } from "@/lib/loja/gerencia-da-loja";
import {
  AVISO_DE_QUEM_VE,
  FALHA_AO_INFORMAR,
  linkDaIndicacao,
  textoDaResposta,
  type IndicacoesDoEstabelecimento,
} from "@/lib/loja/indicacao-entre-estabelecimentos";

/** Indicar outro estabelecimento e dizer quem indicou este. Só a dona e a sócia, nunca o suporte; o banco confere de novo. */
export function IndicarEstabelecimento({ shopId, fuso }: { shopId: string; fuso: string }) {
  const { contexts } = useUserContexts();
  if (emSuporte() || !donaDaLoja(contexts, shopId)) return null;
  return <Indicacoes shopId={shopId} fuso={fuso} />;
}

function Indicacoes({ shopId, fuso }: { shopId: string; fuso: string }) {
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ["indicacoes-do-estabelecimento", shopId],
    queryFn: async () => {
      const r = await supabase.rpc("brizu_indicacoes_do_estabelecimento", { _shop_id: shopId });
      if (r.error) throw r.error;
      return r.data as unknown as IndicacoesDoEstabelecimento;
    },
  });
  const [ocupado, setOcupado] = useState(false);

  /** Uma ação por vez, e a lista é lida de novo no fim. */
  async function agir(acao: () => Promise<void>, falha: string) {
    setOcupado(true);
    try {
      await acao();
      await refetch();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, falha));
    } finally {
      setOcupado(false);
    }
  }

  const gerar = () =>
    agir(async () => {
      const { error } = await supabase.rpc("brizu_gerar_codigo_de_indicacao", { _shop_id: shopId });
      if (error) throw error;
    }, "Não foi possível criar o link agora. Tente de novo.");

  const informar = (codigo: string) =>
    agir(async () => {
      const r = await supabase.rpc("brizu_informar_indicacao", {
        _shop_id: shopId,
        _codigo: codigo,
      });
      if (r.error) throw r.error;
      (r.data === "registrada" ? toast.success : toast.error)(textoDaResposta(r.data));
    }, FALHA_AO_INFORMAR);

  async function tirar() {
    const { error } = await supabase.rpc("brizu_tirar_indicacao", { _shop_id: shopId });
    if (error) throw error;
    toast.success("Indicação retirada.");
    await refetch();
  }

  return (
    <Card className="space-y-5 p-5" data-testid="indicar-estabelecimento">
      <div>
        <h2 className="font-semibold">Indique um estabelecimento</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Mande o seu link para quem ainda não usa o Brizu. Você vê aqui o nome e a data de quem
          começou por ele.
        </p>
      </div>
      {isError ? (
        <AvisoDeErro
          mensagem="Não foi possível ler as indicações."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      ) : isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando as indicações…
        </p>
      ) : (
        <>
          {data.codigo ? (
            <LinkDaIndicacao codigo={data.codigo} />
          ) : (
            <Button variant="outline" disabled={ocupado} onClick={() => void gerar()}>
              {ocupado && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Criar meu link
            </Button>
          )}
          <Indicados dados={data} fuso={fuso} />
          <QuemIndicou
            dados={data}
            ocupado={ocupado}
            aoInformar={(codigo) => void informar(codigo)}
            aoTirar={tirar}
          />
        </>
      )}
    </Card>
  );
}

function LinkDaIndicacao({ codigo }: { codigo: string }) {
  const id = useId();
  const link = linkDaIndicacao(codigo);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Link copiado");
    } catch {
      toast.error("Não foi possível copiar. Selecione o link e copie.");
    }
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Seu link de indicação</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          readOnly
          value={link}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 basis-52 font-mono text-xs"
        />
        <Button variant="outline" onClick={() => void copiar()}>
          Copiar link
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Por telefone, dite o código: <strong className="font-mono">{codigo}</strong>
      </p>
    </div>
  );
}

function Indicados({ dados, fuso }: { dados: IndicacoesDoEstabelecimento; fuso: string }) {
  if (dados.total === 0) {
    return <p className="text-sm text-muted-foreground">Ninguém começou pelo seu link ainda.</p>;
  }
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">Começaram pela sua indicação: {dados.total}</h3>
      <ul className="divide-y rounded-lg border">
        {dados.indicados.map((i, n) => (
          <li
            key={`${i.criada_em}-${n}`}
            className="flex flex-wrap justify-between gap-x-4 px-3 py-2 text-sm"
          >
            <span className="min-w-0 break-words">{i.nome}</span>
            <span className="text-muted-foreground">{formatDateBR(i.criada_em, fuso)}</span>
          </li>
        ))}
      </ul>
      {dados.total > dados.indicados.length && (
        <p className="text-xs text-muted-foreground">Só os mais recentes aparecem aqui.</p>
      )}
    </div>
  );
}

function QuemIndicou(p: {
  dados: IndicacoesDoEstabelecimento;
  ocupado: boolean;
  aoInformar: (codigo: string) => void;
  aoTirar: () => Promise<void>;
}) {
  const id = useId();
  const [codigo, setCodigo] = useState("");
  const [confirmando, setConfirmando] = useState(false);

  if (p.dados.indicado_por) {
    return (
      <div className="space-y-2 border-t pt-4">
        <p className="text-sm">
          Quem indicou você: <strong>{p.dados.indicado_por}</strong>
        </p>
        <p className="text-xs text-muted-foreground">
          Quem indicou vê o nome do seu estabelecimento e a data. Não vê o seu plano.
        </p>
        <Button variant="outline" disabled={p.ocupado} onClick={() => setConfirmando(true)}>
          Tirar a indicação
        </Button>
        <ConfirmarAcao
          aberto={confirmando}
          onFechar={() => setConfirmando(false)}
          titulo={`Tirar a indicação de ${p.dados.indicado_por}?`}
          descricao="Você some da lista de quem indicou. Só dá para registrar de novo nos primeiros 7 dias do seu estabelecimento."
          rotuloConfirmar="Tirar"
          onConfirmar={async () => {
            await p.aoTirar();
            setCodigo("");
          }}
          mensagemDoErro={(e) =>
            mensagemDeErroParaTela(e, "Não foi possível tirar a indicação agora. Tente de novo.")
          }
        />
      </div>
    );
  }
  if (!p.dados.pode_informar) return null;
  return (
    <form
      className="space-y-2 border-t pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (codigo.trim()) p.aoInformar(codigo);
      }}
    >
      <Label htmlFor={id}>Alguém indicou você? Digite o código</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={20}
          aria-describedby={`${id}-aviso`}
          className="min-w-0 flex-1 basis-40"
        />
        <Button type="submit" variant="outline" disabled={p.ocupado || !codigo.trim()}>
          Registrar
        </Button>
      </div>
      <p id={`${id}-aviso`} className="text-xs text-muted-foreground">
        {AVISO_DE_QUEM_VE}
      </p>
    </form>
  );
}
