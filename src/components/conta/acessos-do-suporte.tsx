/** Quando a equipe do Brizu entrou na conta, por quê, e o botão que encerra na hora. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  encerrarSuporteDaMinhaConta,
  suportesDaMinhaConta,
} from "@/lib/plataforma/suporte-na-conta.functions";

const quando = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

/** `soAberto`: só o que está acontecendo agora (tela de trocar a senha). */
export function AcessosDoSuporte({ soAberto = false }: { soAberto?: boolean }) {
  const qc = useQueryClient();
  const ler = useServerFn(suportesDaMinhaConta);
  const encerrar = useServerFn(encerrarSuporteDaMinhaConta);
  const { data, isPending, error, isFetching, refetch } = useQuery({
    queryKey: ["suportes-da-minha-conta"],
    queryFn: () => ler(),
  });
  const fim = useMutation({
    mutationFn: (id: string) => encerrar({ data: { id } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["suportes-da-minha-conta"] }),
  });

  if (isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Carregando…
      </p>
    );
  }
  if (error) {
    return (
      <AvisoDeErro
        mensagem={mensagemDeErroParaTela(error)}
        onTentar={() => void refetch()}
        tentando={isFetching}
      />
    );
  }
  const acessos = soAberto ? data.filter((a) => a.aberta) : data;

  return (
    <div className="space-y-3">
      {fim.error ? (
        <p role="alert" className="text-sm text-destructive">
          {mensagemDeErroParaTela(fim.error)}
        </p>
      ) : null}
      {fim.isSuccess ? (
        <p role="status" className="text-sm">
          Acesso encerrado. Você já pode trocar a senha, o e-mail e o telefone, ou excluir a conta.
        </p>
      ) : null}
      {acessos.length === 0 && !soAberto ? (
        <p className="text-sm text-muted-foreground">
          A equipe do Brizu nunca entrou na sua conta.
        </p>
      ) : null}
      {acessos.map((a) => (
        <Card key={a.id} className="space-y-2 p-4 text-sm">
          <p className="font-medium">
            {a.aberta ? "A equipe do Brizu está na conta agora" : "A equipe do Brizu entrou"}
            {a.loja ? ` · ${a.loja}` : ""}
          </p>
          <p className="text-muted-foreground">
            {quando(a.criada_em)}
            {a.aberta
              ? ` · termina sozinho às ${quando(a.vale_ate)}`
              : ` · terminou em ${quando(a.encerrada_em ?? a.vale_ate)}`}
            {" (horário deste aparelho)"}
          </p>
          <p>Motivo: {a.motivo}</p>
          {a.aberta ? (
            <>
              <p className="text-muted-foreground">
                Enquanto este acesso está aberto, ninguém troca a senha, o e-mail nem o telefone
                desta conta, nem exclui a conta. É para a sua proteção.
              </p>
              <Button onClick={() => fim.mutate(a.id)} disabled={fim.isPending}>
                {fim.isPending ? "Encerrando…" : "Encerrar o acesso do suporte"}
              </Button>
            </>
          ) : null}
        </Card>
      ))}
    </div>
  );
}
