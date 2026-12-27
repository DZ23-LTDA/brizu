/** Dez códigos novos, mostrados uma única vez: depois de fechar, nem o Brizu consegue mostrá-los de novo. */
import { useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Copy, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { gerarMeusCodigosDeRecuperacao } from "@/lib/conta/segundo-fator.functions";

function baixar(codigos: string[]) {
  const texto = `Códigos de recuperação do Brizu\nCada um vale uma vez, no lugar do segundo fator.\n\n${codigos.join("\n")}\n`;
  const endereco = URL.createObjectURL(new Blob([texto], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = endereco;
  link.download = "codigos-de-recuperacao-brizu.txt";
  link.click();
  URL.revokeObjectURL(endereco);
}

export function CodigosDeRecuperacao({
  restantes,
  onMudou,
}: {
  restantes: number;
  onMudou?: () => void;
}) {
  const gerar = useServerFn(gerarMeusCodigosDeRecuperacao);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [codigos, setCodigos] = useState<string[] | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<{ texto: string; entrarDeNovo?: boolean } | null>(null);

  async function pedir() {
    setOcupado(true);
    setErro(null);
    try {
      const r = await gerar();
      if (r.ok) setCodigos(r.codigos);
      else setErro({ texto: r.mensagem, entrarDeNovo: r.entrarDeNovo });
    } catch (e) {
      setErro({ texto: mensagemDeErroParaTela(e, "Não foi possível gerar agora. Tente de novo.") });
    } finally {
      setOcupado(false);
    }
  }

  async function entrarDeNovo() {
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    void navigate({ to: "/login", search: { redirect: pathname } });
  }

  async function copiar(lista: string[]) {
    try {
      await navigator.clipboard.writeText(lista.join("\n"));
      toast.success("Códigos copiados.");
    } catch {
      toast.error("O navegador não deixou copiar. Anote os códigos ou baixe o arquivo.");
    }
  }

  if (codigos) {
    return (
      <div className="space-y-3">
        <p className="text-sm" role="status">
          Guarde estes códigos fora deste aparelho. Eles não aparecem de novo.
        </p>
        <ul
          className="grid grid-cols-1 gap-x-6 gap-y-1 rounded-md border border-border p-4 font-mono text-sm sm:grid-cols-2"
          aria-label="Códigos de recuperação"
        >
          {codigos.map((c) => (
            <li key={c} className="select-all tabular-nums">
              {c}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-11" onClick={() => void copiar(codigos)}>
            <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
            Copiar
          </Button>
          <Button variant="outline" className="min-h-11" onClick={() => baixar(codigos)}>
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            Baixar arquivo
          </Button>
          <Button
            className="min-h-11"
            onClick={() => {
              setCodigos(null);
              onMudou?.();
            }}
          >
            Já guardei
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium">Códigos de recuperação</h3>
      <p className="text-sm text-muted-foreground">
        {restantes === 0
          ? "Você não tem nenhum. Se perder o aparelho sem eles, fica sem entrar na conta."
          : `Você tem ${restantes === 1 ? "1 código" : `${restantes} códigos`} para entrar se perder o aparelho. Gerar de novo invalida os atuais.`}
      </p>
      <Button
        variant={restantes === 0 ? "default" : "outline"}
        className="min-h-11"
        disabled={ocupado}
        onClick={() => void pedir()}
      >
        {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
        {restantes === 0 ? "Gerar códigos" : "Gerar códigos novos"}
      </Button>
      {erro && (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-destructive">{erro.texto}</p>
          {erro.entrarDeNovo && (
            <Button variant="outline" className="min-h-11" onClick={() => void entrarDeNovo()}>
              Entrar de novo
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
