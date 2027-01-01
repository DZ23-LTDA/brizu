/** Quando a equipe do Brizu abriu a ficha do estabelecimento da pessoa, e por quê. Só aparece para quem tem alguma. */
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  ABERTURAS_FALHARAM,
  fichasDaMinhaConta,
} from "@/lib/plataforma/ficha-do-suporte.functions";

export function FichasAbertasPeloSuporte() {
  const ler = useServerFn(fichasDaMinhaConta);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["fichas-abertas-pelo-suporte"],
    queryFn: () => ler(),
  });
  if (error) {
    return (
      <AvisoDeErro
        mensagem={mensagemDeErroParaTela(error, ABERTURAS_FALHARAM)}
        onTentar={() => void refetch()}
        tentando={isFetching}
      />
    );
  }
  if (!data?.length) return null;
  return (
    <section aria-labelledby="fichas-abertas" className="space-y-3">
      <div>
        <h2 id="fichas-abertas" className="text-lg font-semibold">
          Ficha do estabelecimento
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Para atender você, a equipe do Brizu pode abrir um resumo do estabelecimento: seu nome e
          e-mail, plano, mensalidades, última atividade, envios que falharam e quantos pedidos sobre
          dados pessoais estão abertos. Ele não mostra clientes, conversas, fichas de saúde nem
          valores de venda.
        </p>
      </div>
      <ul className="space-y-2 text-sm">
        {data.map((f) => (
          <li key={`${f.aberta_em} ${f.loja}`} className="break-words">
            <span className="font-medium">{f.loja}</span>:{" "}
            {new Date(f.aberta_em).toLocaleString("pt-BR", {
              dateStyle: "short",
              timeStyle: "short",
            })}{" "}
            (horário deste aparelho). Motivo: {f.motivo}
          </li>
        ))}
      </ul>
    </section>
  );
}
