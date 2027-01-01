/**
 * Apaga no Google um contato que o Brizu criou. Devolve "" quando ele não existe mais (apagado agora ou antes), ou o código do
 * que impediu. O Google ainda o mantém na lixeira da conta por um tempo; a API não oferece apagar de lá.
 */
const PEOPLE = "https://people.googleapis.com/v1";

export async function apagarContatoNoGoogle(acesso: string, contato: string): Promise<string> {
  // o id vai na URL: só o formato que o Google usa
  if (!/^people\/[A-Za-z0-9_-]+$/.test(contato)) return "contato_id_invalido";
  const res = await fetch(`${PEOPLE}/${contato}:deleteContact`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${acesso}` },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res) return "contato_rede";
  return res.ok || res.status === 404 ? "" : `contato_${res.status}`;
}
