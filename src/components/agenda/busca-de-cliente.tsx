import type { ReactNode, Ref } from "react";
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { TAMANHO_DA_BUSCA, type ClienteAchado } from "@/lib/clientes/busca-de-cliente";
import { mascararTelefone } from "@/lib/comum/phone";
import { cn } from "@/lib/utils";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** O que a lista precisa saber da busca, venha ela de onde vier. */
type EstadoDaBusca<T> = {
  termo: string;
  setTermo: (termo: string) => void;
  clientes: T[];
  buscando: boolean;
  erro: boolean;
  mais: boolean;
};

/**
 * Escolha do cliente com busca por nome ou telefone. O campo e a lista são os do
 * primitivo de comandos (setas e Enter); o escolhido leva "✓" e fica escrito
 * abaixo, mesmo que a busca mude. `detalhe` é o que vai à direita do nome (sem
 * ele, o telefone mascarado).
 */
export function BuscaDeCliente<T extends ClienteAchado>({
  busca,
  escolhido,
  onEscolher,
  detalhe = (c) => mascararTelefone(c.phone),
  campoRef,
  onCadastrar,
}: {
  busca: EstadoDaBusca<T>;
  escolhido: { id: string; name: string } | null;
  onEscolher: (cliente: T) => void;
  detalhe?: (cliente: T) => ReactNode;
  campoRef?: Ref<HTMLInputElement>;
  /** Com a busca vazia, oferece cadastrar (recebe o que foi digitado). */
  onCadastrar?: (termo: string) => void;
}) {
  const doRamo = useTextoDoRamo();
  const { clientes, buscando, erro, mais, termo, setTermo } = busca;
  return (
    <div className="space-y-1">
      <Command
        label={doRamo("Cliente")}
        shouldFilter={false}
        className="h-auto rounded-md border border-input"
      >
        <CommandInput
          ref={campoRef}
          value={termo}
          onValueChange={setTermo}
          placeholder="Buscar por nome ou telefone"
          maxLength={TAMANHO_DA_BUSCA}
        />
        <CommandList label={doRamo("Clientes encontrados")} className="max-h-40">
          {clientes.map((c) => (
            <CommandItem key={c.id} value={c.id} onSelect={() => onEscolher(c)} className="group">
              <Check
                className={cn(escolhido?.id === c.id ? "opacity-100" : "opacity-0")}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 break-words">
                {c.name}
                {escolhido?.id === c.id ? <span className="sr-only"> (escolhido)</span> : null}
              </span>
              {/* na opção ativa o fundo é coral: o cinza de apoio não passa em AA */}
              <span className="shrink-0 text-xs text-muted-foreground group-data-[selected=true]:text-accent-foreground">
                {detalhe(c)}
              </span>
            </CommandItem>
          ))}
        </CommandList>
      </Command>
      <p className="text-xs text-muted-foreground" role="status">
        {buscando
          ? "Buscando…"
          : erro
            ? ""
            : clientes.length === 0
              ? termo
                ? doRamo("Nenhum cliente encontrado.")
                : doRamo("Nenhum cliente cadastrado.")
              : mais
                ? doRamo("Há mais clientes: continue digitando para achar.")
                : ""}
      </p>
      {onCadastrar && !buscando && !erro && clientes.length === 0 ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 w-full"
          onClick={() => onCadastrar(termo.trim())}
        >
          {doRamo("Cadastrar novo cliente")}
        </Button>
      ) : null}
      {escolhido ? (
        <p className="text-sm">
          Escolhido: <strong>{escolhido.name}</strong>
        </p>
      ) : null}
    </div>
  );
}
