import { Check } from "lucide-react";

import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import type { BuscaDeClientes } from "@/hooks/use-busca-de-clientes";
import { TAMANHO_DA_BUSCA } from "@/lib/busca-de-cliente";
import { mascararTelefone } from "@/lib/phone";
import { cn } from "@/lib/utils";

/**
 * Escolha do cliente com busca por nome ou telefone. O campo e a lista são os do
 * primitivo de comandos (setas e Enter); o escolhido leva "✓" e fica escrito
 * abaixo, mesmo que a busca mude.
 */
export function BuscaDeCliente({
  busca,
  escolhido,
  onEscolher,
}: {
  busca: BuscaDeClientes;
  escolhido: { id: string; name: string } | null;
  onEscolher: (cliente: { id: string; name: string }) => void;
}) {
  const { clientes, buscando, erro, mais, termo, setTermo } = busca;
  return (
    <div className="space-y-1">
      <Command
        label="Cliente"
        shouldFilter={false}
        className="h-auto rounded-md border border-input"
      >
        <CommandInput
          value={termo}
          onValueChange={setTermo}
          placeholder="Buscar por nome ou telefone"
          maxLength={TAMANHO_DA_BUSCA}
        />
        <CommandList className="max-h-40">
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
                {mascararTelefone(c.phone)}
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
                ? "Nenhum cliente encontrado."
                : "Nenhum cliente cadastrado."
              : mais
                ? "Há mais clientes: continue digitando para achar."
                : ""}
      </p>
      {escolhido ? (
        <p className="text-sm">
          Escolhido: <strong>{escolhido.name}</strong>
        </p>
      ) : null}
    </div>
  );
}
