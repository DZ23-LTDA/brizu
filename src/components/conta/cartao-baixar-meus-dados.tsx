/**
 * "Baixar meus dados" (LGPD art. 18, II e V). Gera o arquivo JSON com os dados
 * da conta logada (lib/lgpd/exportacao.functions.ts) e baixa no aparelho.
 * Estados: inicial, gerando, sucesso, conta vazia (aviso, nunca erro), erro e
 * limite de 3 por hora.
 */
import { useServerFn } from "@tanstack/react-start";
import { Download, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  avisosDoArquivo,
  contaSemCadastros,
  minutosDeEspera,
  nomeDoArquivo,
  textoDoArquivo,
} from "@/lib/lgpd/arquivo-do-titular";
import { baixarMeusDados } from "@/lib/lgpd/exportacao.functions";

type Estado =
  | { tipo: "inicial" }
  | { tipo: "gerando" }
  | { tipo: "pronto"; vazio: boolean; avisos: string[] }
  | { tipo: "erro" }
  | { tipo: "limite"; espera: string; segundos: number };

function salvarNoAparelho(texto: string, nome: string) {
  const url = URL.createObjectURL(new Blob([texto], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // o navegador do celular pode ler o link depois do clique: solta só em seguida
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function CartaoBaixarMeusDados() {
  const baixar = useServerFn(baixarMeusDados);
  const [estado, setEstado] = useState<Estado>({ tipo: "inicial" });
  const gerando = estado.tipo === "gerando";
  const bloqueado = gerando || estado.tipo === "limite";

  // no limite o botão fica travado e volta sozinho quando o tempo passa
  useEffect(() => {
    if (estado.tipo !== "limite") return;
    const t = setTimeout(
      () => setEstado({ tipo: "inicial" }),
      Math.min(estado.segundos, 3600) * 1000,
    );
    return () => clearTimeout(t);
  }, [estado]);

  async function pedir() {
    if (bloqueado) return;
    setEstado({ tipo: "gerando" });
    try {
      const r = await baixar();
      if (r.resultado === "limite") {
        setEstado({
          tipo: "limite",
          espera: minutosDeEspera(r.tentarEmSegundos),
          segundos: r.tentarEmSegundos,
        });
        return;
      }
      salvarNoAparelho(textoDoArquivo(r.arquivo), nomeDoArquivo());
      setEstado({
        tipo: "pronto",
        vazio: contaSemCadastros(r.arquivo),
        avisos: avisosDoArquivo(r.arquivo),
      });
      toast.success("Arquivo baixado");
    } catch {
      setEstado({ tipo: "erro" });
    }
  }

  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Seus dados</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Baixe um arquivo com sua conta, seus cadastros nos estabelecimentos, agendamentos,
          pagamentos, anamnese, fichas técnicas, fotos, conversas de WhatsApp e o que a assistente
          calculou sobre você. Ele pode ter dados de saúde: guarde com cuidado. Notas internas dos
          estabelecimentos, senhas e dados de outras pessoas não entram.
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        onClick={pedir}
        disabled={bloqueado}
        aria-busy={gerando}
        className="min-h-11 w-full sm:w-auto"
      >
        {gerando ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Download className="mr-2 h-4 w-4" aria-hidden="true" />
        )}
        {estado.tipo === "erro" ? "Tentar de novo" : "Baixar meus dados"}
      </Button>
      <div aria-live="polite" role="status" className="text-xs">
        {estado.tipo === "gerando" && (
          <p className="text-muted-foreground">Preparando seu arquivo…</p>
        )}
        {estado.tipo === "pronto" && (
          <p className="text-muted-foreground">
            {estado.vazio
              ? "Arquivo baixado. Sua conta ainda não tem cadastro em nenhum estabelecimento nem agendamentos, então ele tem só os dados da conta."
              : "Arquivo baixado. Procure por ele na pasta de downloads do aparelho."}
          </p>
        )}
        {estado.tipo === "pronto" &&
          estado.avisos.map((a) => (
            <p key={a} className="mt-2 rounded-lg border border-border p-3">
              {a}
            </p>
          ))}
        {estado.tipo === "erro" && (
          <p className="text-destructive">
            Não conseguimos gerar seu arquivo agora. Confira a conexão e tente de novo.
          </p>
        )}
        {estado.tipo === "limite" && (
          <p className="text-muted-foreground">
            Você já baixou seus dados há pouco. Tente de novo em {estado.espera}.
          </p>
        )}
      </div>
    </Card>
  );
}
