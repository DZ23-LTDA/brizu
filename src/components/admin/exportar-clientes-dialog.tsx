import { useState } from "react";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import {
  PrecisaEntrarDeNovo,
  csvDeClientes,
  lerClientesParaExportar,
  lerExportacoes,
  nomeDoArquivoDeClientes,
} from "@/lib/clientes/exportar-clientes";
import { baixarCsv } from "@/lib/comum/csv";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { diaNaLoja, horarioNaLoja } from "@/lib/shop-clock";
import { dataCurta } from "@/lib/clientes/data-curta";

const FILTROS = [
  { soAtivos: true, rotulo: "Só os ativos" },
  { soAtivos: false, rotulo: "Todos, com os arquivados" },
] as const;

/** Botão e janela de exportar clientes. Só para a dona e a sócia: quem confere é o banco. */
export function ExportarClientesDialog({ shopId, fuso }: { shopId: string; fuso: string }) {
  const doRamo = useTextoDoRamo();
  const quantos = (n: number) =>
    `${n.toLocaleString("pt-BR")} ${doRamo(n === 1 ? "cliente" : "clientes")}`;
  const [aberto, setAberto] = useState(false);
  const [soAtivos, setSoAtivos] = useState(true);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [entrarDeNovo, setEntrarDeNovo] = useState(false);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const qc = useQueryClient();
  const feitas = useQuery({
    queryKey: ["exportacoes-de-clientes", shopId],
    enabled: aberto,
    queryFn: () => lerExportacoes(shopId),
  });

  async function exportar() {
    setGerando(true);
    setErro(null);
    setEntrarDeNovo(false);
    try {
      const clientes = await lerClientesParaExportar(shopId, soAtivos);
      if (clientes.length === 0) {
        setErro(doRamo("Não há clientes para exportar com esta escolha."));
        return;
      }
      baixarCsv(nomeDoArquivoDeClientes(fuso), csvDeClientes(clientes, fuso));
      toast.success(`Arquivo gerado com ${quantos(clientes.length)}.`);
    } catch (e) {
      if (e instanceof PrecisaEntrarDeNovo) setEntrarDeNovo(true);
      else setErro(mensagemDeErroParaTela(e));
    } finally {
      setGerando(false);
      void qc.invalidateQueries({ queryKey: ["exportacoes-de-clientes", shopId] });
    }
  }

  async function sairEEntrar() {
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    await navigate({ to: "/login", search: { redirect: pathname } });
  }

  return (
    <Dialog open={aberto} onOpenChange={setAberto}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Download aria-hidden />
          Exportar
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{doRamo("Exportar clientes")}</DialogTitle>
          <DialogDescription>
            {doRamo(
              "O arquivo abre no Excel e no Google Planilhas, com nome, telefone, e-mail, aniversário, desde quando é cliente e se aceita ofertas. As observações da equipe não vão. A dona recebe um e-mail quando outra pessoa exporta.",
            )}
          </DialogDescription>
        </DialogHeader>

        <fieldset className="space-y-2" disabled={gerando}>
          <legend className="text-sm font-medium">{doRamo("Quais clientes")}</legend>
          <div className="flex flex-wrap gap-2">
            {FILTROS.map((f) => (
              <label
                key={f.rotulo}
                className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring"
              >
                <input
                  type="radio"
                  name="exportar-clientes-filtro"
                  checked={soAtivos === f.soAtivos}
                  onChange={() => setSoAtivos(f.soAtivos)}
                  className="accent-primary"
                />
                {f.rotulo}
              </label>
            ))}
          </div>
        </fieldset>

        <p className="text-sm text-muted-foreground">
          São dados pessoais: guarde o arquivo em lugar seguro. Quem não aceitou ofertas não pode
          receber propaganda.
        </p>

        {entrarDeNovo && (
          <div role="alert" className="space-y-2 rounded-md border border-border p-3 text-sm">
            <p>
              Por segurança, exportar pede que você tenha entrado há pouco. Entre de novo e você
              volta para esta tela.
            </p>
            <Button className="min-h-11" onClick={() => void sairEEntrar()}>
              Entrar de novo
            </Button>
          </div>
        )}

        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}

        <section aria-labelledby="exportacoes-feitas" className="space-y-2">
          <h3 id="exportacoes-feitas" className="text-sm font-medium">
            Últimas exportações
          </h3>
          {feitas.isPending ? (
            <p className="text-sm text-muted-foreground">Carregando…</p>
          ) : feitas.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Não foi possível carregar as exportações.</span>
              <Button size="sm" variant="outline" onClick={() => void feitas.refetch()}>
                Tentar de novo
              </Button>
            </div>
          ) : feitas.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {doRamo("Ninguém exportou clientes ainda.")}
            </p>
          ) : (
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sm" tabIndex={0}>
              {feitas.data.map((x) => (
                <li key={x.id}>
                  {dataCurta(diaNaLoja(x.quando, fuso), fuso)} às {horarioNaLoja(x.quando, fuso)},{" "}
                  {x.quem ?? "Pessoa sem nome no perfil"}: {quantos(x.quantidade)}
                  {x.filtro === "todos" ? ", com os arquivados" : ""}
                </li>
              ))}
            </ul>
          )}
        </section>

        <DialogFooter>
          <Button variant="outline" onClick={() => setAberto(false)}>
            Fechar
          </Button>
          <Button onClick={() => void exportar()} disabled={gerando}>
            {gerando && <Loader2 className="animate-spin" aria-hidden />}
            {gerando ? "Gerando…" : "Baixar arquivo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
