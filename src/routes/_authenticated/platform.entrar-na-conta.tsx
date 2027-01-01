/**
 * Entrar na conta de outra pessoa para dar suporte. Abre em aba própria: a sessão fica só nela, e a de quem
 * abriu continua nas outras.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createSupabaseClient } from "@/integrations/supabase/client";
import { buscaDoSuporte } from "@/lib/comum/buscas-das-rotas";
import { limparAbaDoSuporte, marcarAbaDoSuporte } from "@/lib/conta/aba-do-suporte";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { privatePageMeta } from "@/lib/conteudo/seo";
import {
  encerrarSuporteDaMinhaConta,
  entrarNaConta,
  opcoesDoSuporte,
} from "@/lib/plataforma/suporte-na-conta.functions";

export const Route = createFileRoute("/_authenticated/platform/entrar-na-conta")({
  validateSearch: buscaDoSuporte,
  head: () => privatePageMeta("Entrar na conta · Plataforma Brizu"),
  component: EntrarNaContaPage,
});

function EntrarNaContaPage() {
  const busca = Route.useSearch();
  const ler = useServerFn(opcoesDoSuporte);
  const entrar = useServerFn(entrarNaConta);
  const encerrar = useServerFn(encerrarSuporteDaMinhaConta);
  const [motivo, setMotivo] = useState("");
  const [escolhida, setEscolhida] = useState(busca.loja ?? "");
  const conta = useQuery({
    queryKey: ["suporte-opcoes", busca.usuario, busca.loja],
    queryFn: () => ler({ data: busca }),
    enabled: Boolean(busca.usuario || busca.loja),
  });
  const lojas = conta.data?.lojas ?? [];
  const loja = escolhida || (lojas.length === 1 ? lojas[0]!.id : "");

  const abrir = useMutation({
    mutationFn: async () => {
      const aberta = await entrar({
        data: { usuario: conta.data!.usuario, loja: loja || null, motivo },
      });
      try {
        // o navegador que bloqueia o armazenamento falha já na marca
        marcarAbaDoSuporte();
        const { error } = await createSupabaseClient(true).auth.setSession(aberta);
        if (error) throw error;
      } catch {
        limparAbaDoSuporte();
        const fechou = await encerrar({ data: { id: aberta.id } }).then(
          () => true,
          () => false,
        );
        throw new Error(
          fechou
            ? "Esta aba não conseguiu entrar na conta. O acesso já foi encerrado. Tente de novo."
            : "Esta aba não conseguiu entrar na conta, e o acesso ficou aberto. Ele termina sozinho em até 30 minutos.",
        );
      }
      return aberta;
    },
    // página inteira: a aba recomeça já com a sessão dela
    onSuccess: (aberta) => {
      if (aberta.avisada) window.location.replace("/escolher-contexto");
    },
  });

  return (
    <Card className="mx-auto max-w-xl space-y-4 p-6">
      <div>
        <h1 className="text-xl font-bold">Entrar na conta para dar suporte</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          O acesso vale 30 minutos e só nesta aba. A pessoa recebe um e-mail com o motivo e pode
          encerrar quando quiser. Você não vê fichas de saúde, conversas nem fotos de clientes (as
          telas de conversa ficam vazias), e não devolve dinheiro, não exporta clientes e não troca
          senha, e-mail nem telefone.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Não é possível trocar o e-mail por aqui. Quem perdeu o acesso ao e-mail pede o resgate da
          conta, e a equipe responde em{" "}
          <Link to="/platform/resgates" className="underline">
            Resgates
          </Link>
          .
        </p>
      </div>
      {!busca.usuario && !busca.loja ? (
        <p role="alert" className="text-sm">
          Escolha a conta em Usuários ou em Empresas e abra esta tela por lá.
        </p>
      ) : null}
      {conta.isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando…
        </p>
      ) : null}
      {conta.error ? (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(conta.error)}
          onTentar={() => void conta.refetch()}
          tentando={conta.isFetching}
        />
      ) : null}
      {conta.data ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            abrir.mutate();
          }}
        >
          <p className="text-sm">
            Conta: <strong>{conta.data.email ?? "sem e-mail"}</strong>
          </p>
          {lojas.length > 0 ? (
            <div className="space-y-1">
              <Label htmlFor="suporte-loja">Estabelecimento</Label>
              <select
                id="suporte-loja"
                required
                value={loja}
                onChange={(e) => setEscolhida(e.target.value)}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="">Escolha</option>
                {lojas.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.nome}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="space-y-1">
            <Label htmlFor="suporte-motivo">Motivo (a pessoa vai ler)</Label>
            <Textarea
              id="suporte-motivo"
              required
              minLength={3}
              maxLength={500}
              rows={3}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
            />
          </div>
          {abrir.error ? (
            <p role="alert" className="text-sm text-destructive">
              {mensagemDeErroParaTela(abrir.error)}
            </p>
          ) : null}
          {abrir.isSuccess && !abrir.data.avisada ? (
            <div role="alert" className="space-y-2 text-sm">
              <p>
                A conta abriu, mas o e-mail de aviso não saiu. Avise a pessoa por outro meio. O
                acesso também aparece na conta dela.
              </p>
              <Button type="button" onClick={() => window.location.replace("/escolher-contexto")}>
                Continuar
              </Button>
            </div>
          ) : (
            <Button
              type="submit"
              disabled={abrir.isPending || abrir.isSuccess || motivo.trim().length < 3}
            >
              {abrir.isPending ? "Entrando…" : "Entrar na conta"}
            </Button>
          )}
        </form>
      ) : null}
    </Card>
  );
}
