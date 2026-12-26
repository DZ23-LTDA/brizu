import { useId } from "react";

import { Label } from "@/components/ui/label";

/**
 * Seletor de profissional da Agenda no celular: um campo nativo (abre a roda do
 * aparelho), com 44 px de altura. `todos` mostra a opção "Todos os profissionais"
 * (valor vazio); sem ela, a visão precisa de um profissional só (o Dia no celular).
 */
export function SeletorDeProfissional({
  profissionais,
  valor,
  onChange,
  todos,
  compacto = false,
}: {
  profissionais: Array<{ id: string; name: string }>;
  /** id do profissional escolhido; `null` = todos (só vale com `todos`) */
  valor: string | null;
  onChange: (id: string | null) => void;
  todos: boolean;
  /** dentro da barra fixa: o rótulo "Profissional" só para leitor de tela (poupa uma linha) */
  compacto?: boolean;
}) {
  const id = useId();
  if (profissionais.length < 2) return null;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className={compacto ? "sr-only" : "text-xs text-muted-foreground"}>
        Profissional
      </Label>
      <select
        id={id}
        value={valor ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
      >
        {todos ? <option value="">Todos os profissionais</option> : null}
        {profissionais.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );
}
