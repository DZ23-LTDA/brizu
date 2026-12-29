import { atendidoNoAviso } from "@/lib/atendimento/atendido-no-aviso";

/**
 * R61: no cartão do horário, quem senta na cadeira vem primeiro ("Pedro") e quem agendou
 * fica embaixo ("por Ana"). Só o primeiro nome do atendido, e só quando não é o dono da
 * ficha; sem atendido, o cartão segue com o nome da ficha. Atendimento sem ficha
 * (`client_id` nulo): só o nome de quem chegou, sem "por". Quem não lê a ficha (client
 * nulo, como no detalhe da fatia 4) não vê o nome. `rotulo` é o que o leitor de tela ouve
 * onde o cartão tem aria-label. `semNome` é a palavra do ramo (cliente, paciente, aluno).
 */
export function quemNoHorario(
  a: {
    atendido_nome?: string | null;
    client_id?: string | null;
    client?: { name?: string | null } | null;
  },
  semNome: string,
): { principal: string; por: string | null; rotulo: string } {
  const soNome = (nome: string) => ({ principal: nome, por: null, rotulo: nome });
  if (a.client_id === null) return soNome(a.atendido_nome?.trim() || semNome);
  const daFicha = a.client?.name?.trim() || null;
  const atendido = a.client
    ? atendidoNoAviso({ atendido: a.atendido_nome, dono: a.client.name })
    : null;
  if (!atendido) return soNome(daFicha ?? semNome);
  // sem o nome da ficha (leitura que ainda não chegou), fica só o atendido, sem "por"
  if (!daFicha) return soNome(atendido);
  return { principal: atendido, por: daFicha, rotulo: `${atendido}, por ${daFicha}` };
}
