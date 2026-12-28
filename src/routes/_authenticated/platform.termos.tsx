/** Plataforma: versões dos termos de uso (migrações 20261124003449 e 20261124003477). Quem decide quem publica é o banco. */
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { QuemFaltaAceitar } from "@/components/plataforma/termos/quem-falta-aceitar";
import { PublicarTermos } from "@/components/plataforma/termos/publicar-termos";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatQuando } from "@/lib/comum/datetime";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { lerTermos, type TermosLidos } from "@/lib/conteudo/termos";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/platform/termos")({
  component: Termos,
});

function Termos() {
  // a última publicada, valendo ou não: a próxima parte do texto dela
  const [termos, setTermos] = useState<TermosLidos | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [lendo, setLendo] = useState(true);

  const carregar = useCallback(async () => {
    setLendo(true);
    try {
      const atual = await lerTermos();
      const ultima = atual?.versoes[0]?.numero;
      const lidos = ultima && ultima !== atual.versao.numero ? await lerTermos(ultima) : atual;
      if (!lidos) throw new Error("nenhuma versão dos termos");
      setTermos(lidos);
      setErro(null);
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha, "Não foi possível carregar os termos."));
    } finally {
      setLendo(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  return (
    <div className="max-w-4xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Termos de uso</h1>
        <p className="text-sm text-muted-foreground">
          O texto que as pessoas leem e aceitam. Cada aceite guarda a versão, a data e em nome de
          qual estabelecimento.
        </p>
      </div>
      {erro && <AvisoDeErro mensagem={erro} onTentar={() => void carregar()} tentando={lendo} />}
      {!termos && !erro && <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />}
      {termos && (
        <>
          <section className="space-y-3" aria-labelledby="versoes-dos-termos">
            <h2 id="versoes-dos-termos" className="text-lg font-semibold">
              Versões publicadas
            </h2>
            <ul className="space-y-3">
              {termos.versoes.map((v) => (
                <li key={v.numero}>
                  <Card className="grid gap-1 p-4 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to="/termos"
                        search={{ versao: v.numero }}
                        className="inline-flex min-h-11 items-center font-semibold underline"
                      >
                        Versão {v.numero}
                      </Link>
                      {v.numero === termos.emVigor && <Badge>Em vigor</Badge>}
                      {v.numero > termos.emVigor && <Badge variant="outline">Ainda não vale</Badge>}
                    </div>
                    <p className="text-muted-foreground">
                      Vale desde {formatQuando(v.vale_desde, FUSO_PLATAFORMA)}
                    </p>
                    <p>{v.resumo}</p>
                  </Card>
                </li>
              ))}
            </ul>
          </section>
          <QuemFaltaAceitar key={termos.emVigor} />
          <PublicarTermos
            key={termos.versao.numero}
            proxima={termos.versao.numero + 1}
            textoAtual={termos.texto}
            onPublicou={() => {
              toast.success("Versão publicada.");
              void carregar();
            }}
          />
        </>
      )}
    </div>
  );
}
