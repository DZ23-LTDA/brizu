/**
 * Os horários livres mais próximos do pedido (A5): quando o horário pedido está ocupado, a recepção
 * vê poucas opções perto dele, antes e depois, em ordem de hora. Pura: recebe os rótulos "HH:MM" que o
 * motor de disponibilidade devolveu e o horário pedido.
 */
function minutos(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h > 23 || mi > 59 ? null : h * 60 + mi;
}

export function horariosPerto(livres: readonly string[], pedido: string, max = 4): string[] {
  const alvo = minutos(pedido);
  const unicos = [...new Set(livres)].filter((h) => minutos(h) !== null && h !== pedido);
  // sem horário pedido válido, os primeiros do dia
  const ordenados =
    alvo === null
      ? unicos.sort((a, b) => minutos(a)! - minutos(b)!)
      : unicos.sort((a, b) => {
          const da = Math.abs(minutos(a)! - alvo);
          const db = Math.abs(minutos(b)! - alvo);
          // empate: o mais cedo
          return da - db || minutos(a)! - minutos(b)!;
        });
  return ordenados.slice(0, max).sort((a, b) => minutos(a)! - minutos(b)!);
}
