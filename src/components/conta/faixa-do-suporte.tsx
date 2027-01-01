/** Faixa fixa da aba em que a equipe do Brizu está na conta de outra pessoa. */
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { limparAbaDoSuporte } from "@/lib/conta/aba-do-suporte";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { sairDoSuporte } from "@/lib/plataforma/suporte-na-conta.functions";

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

export default function FaixaDoSuporte() {
  const sair = useServerFn(sairDoSuporte);
  const [saindo, setSaindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const { data, isPending, isError } = useQuery({
    queryKey: ["suporte-situacao"],
    // a pessoa pode encerrar a qualquer momento
    refetchInterval: 30_000,
    queryFn: async () => {
      const lida = await supabase.rpc("brizu_suporte_situacao").maybeSingle();
      // token recusado: o acesso terminou
      if (lida.error && lida.status !== 401) throw lida.error;
      return lida.data;
    },
  });
  const terminou = !isPending && !isError && !data;

  async function voltar() {
    setSaindo(true);
    setErro(null);
    try {
      if (!terminou) await sair();
      limparAbaDoSuporte();
      // página inteira: nada do que foi lido na conta da pessoa continua na memória
      window.location.replace("/platform");
    } catch (e) {
      setErro(mensagemDeErroParaTela(e));
      setSaindo(false);
    }
  }

  let texto = "Você está no suporte. Conferindo até quando o acesso vale…";
  if (isError) texto = "Você está no suporte. Não deu para conferir até quando o acesso vale.";
  else if (terminou) texto = "O acesso do suporte terminou. Nada mais será gravado nesta aba.";
  else if (data) {
    const onde = data.loja ? `de ${data.loja}` : "na conta de um cliente";
    texto = `Você está no suporte ${onde}. O acesso termina às ${hora(data.vale_ate)}, no horário deste aparelho.`;
  }

  return (
    <div
      role="status"
      className="sticky top-0 z-[60] flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b border-border bg-foreground px-4 py-2 text-sm text-background"
    >
      <span>{erro ?? texto}</span>
      <Button size="sm" variant="secondary" onClick={voltar} disabled={saindo}>
        {terminou ? "Voltar à plataforma" : "Sair do suporte"}
      </Button>
    </div>
  );
}
