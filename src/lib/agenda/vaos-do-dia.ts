/** Situações que não ocupam o horário: o banco também as ignora no choque. */
const LIBERADAS = new Set(["canceled", "no_show"]);
/** Menos que isto não cabe serviço nenhum: o botão só atrapalharia a lista. */
const VAO_MINIMO_MS = 10 * 60_000;
const PASSO_MS = 5 * 60_000;

type Ocupado = { id: string; starts_at: string; ends_at: string; status: string };

/**
 * Os vãos entre dois atendimentos do MESMO profissional, pelo id do que vem antes: o instante em que dá para
 * encaixar. O vão que já começou vale a partir de agora (de cinco em cinco minutos); o que passou não aparece.
 * É só o atalho da tela: se cabe, se está bloqueado e se é expediente, quem decide é o banco ao gravar.
 */
export function vaosEntreAtendimentos(doProfissional: Ocupado[], agora: Date): Map<string, Date> {
  const ocupam = doProfissional
    .filter((a) => !LIBERADAS.has(a.status))
    .sort((x, y) => x.starts_at.localeCompare(y.starts_at));
  const vaos = new Map<string, Date>();
  ocupam.slice(0, -1).forEach((a, i) => {
    const desde = Math.max(
      new Date(a.ends_at).getTime(),
      Math.ceil(agora.getTime() / PASSO_MS) * PASSO_MS,
    );
    if (new Date(ocupam[i + 1]!.starts_at).getTime() - desde >= VAO_MINIMO_MS) {
      vaos.set(a.id, new Date(desde));
    }
  });
  return vaos;
}
