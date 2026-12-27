import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { BUCKET_DA_FOTO, type TipoDeFoto } from "@/lib/conta/foto-de-perfil";

type Rpc = (
  nome: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;
// .bind: a função solta perde o this do cliente (supabase-js usa this.rest). O tipo troca antes: com tantas funções no banco,
// o do bind passa do limite do TypeScript (TS2589)
const rpc = () => (supabaseAdmin.rpc as unknown as Rpc).bind(supabaseAdmin);

const COLUNA_CAMINHO: Record<TipoDeFoto, "foto_profissional_caminho" | "foto_cliente_caminho"> = {
  profissional: "foto_profissional_caminho",
  cliente: "foto_cliente_caminho",
};

/**
 * Reserva as fotos do usuário (migração 20261124002010, item 9): envio,
 * remoção e a limpeza da exclusão de conta mexem nas mesmas fotos e marcas,
 * então só um de cada vez. Devolve o token, ou null se outra operação está em
 * andamento (ou se a conta não existe mais). Vence em 60 s; marcar e
 * prorrogar renovam. Cria também a pasta pública da conta, se faltar.
 */
export async function reservarFotos(userId: string): Promise<string | null> {
  const { data, error } = await rpc()("reservar_foto_de_perfil", { _user_id: userId });
  if (error) {
    logger.warn("[foto-de-perfil] não reservou", { erro: error.message });
    return null;
  }
  return typeof data === "string" ? data : null;
}

/** Ainda é o dono da reserva? Se sim, prorroga por mais 60 s. */
export async function prorrogarFotos(userId: string, reserva: string): Promise<boolean> {
  const { data, error } = await rpc()("prorrogar_foto_de_perfil", {
    _user_id: userId,
    _reserva: reserva,
  });
  return !error && data === true;
}

/** Solta a reserva (só a própria: o token confere). Falha só vai para o log. */
export async function liberarFotos(userId: string, reserva: string): Promise<void> {
  const { error } = await rpc()("liberar_foto_de_perfil", {
    _user_id: userId,
    _reserva: reserva,
  });
  if (error) logger.warn("[foto-de-perfil] não liberou a reserva", { erro: error.message });
}

/**
 * Grava a marca (instante e caminho), só se a reserva ainda for desta
 * operação: devolve false se ela venceu e outra tomou (nada foi gravado).
 * Erro do banco lança.
 */
export async function marcarFoto(
  userId: string,
  reserva: string,
  tipo: TipoDeFoto | "ambas",
  em: string | null,
  caminho: string | null,
): Promise<boolean> {
  const { data, error } = await rpc()("marcar_foto_de_perfil", {
    _user_id: userId,
    _reserva: reserva,
    _tipo: tipo,
    _em: em,
    _caminho: caminho,
  });
  if (error) throw new Error("Não conseguimos salvar a foto agora. Tente de novo.");
  return data === true;
}

/** Linha de profiles com os caminhos e a pasta pública. Erro de leitura lança. */
async function lerPerfil(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("foto_profissional_caminho, foto_cliente_caminho, foto_pasta_publica")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error("Não conseguimos conferir sua foto agora. Tente de novo.");
  return (data ?? {}) as unknown as {
    foto_profissional_caminho?: string | null;
    foto_cliente_caminho?: string | null;
    foto_pasta_publica?: string | null;
  };
}

/** Caminho da foto atual do usuário (ou null). Erro de leitura lança. */
export async function caminhoAtual(userId: string, t: TipoDeFoto): Promise<string | null> {
  const c = (await lerPerfil(userId))[COLUNA_CAMINHO[t]];
  return typeof c === "string" && c ? c : null;
}

/**
 * Pasta da foto no bucket: a conta (cliente, privado: a política confere o
 * dono por ela) ou a pasta pública aleatória da conta (profissional: a URL não
 * mostra o id da conta). A pasta pública nasce na reserva.
 */
export async function pastaDaFoto(userId: string, t: TipoDeFoto): Promise<string> {
  if (t === "cliente") return userId;
  const p = (await lerPerfil(userId)).foto_pasta_publica;
  if (!p) throw new Error("Não conseguimos preparar sua foto agora. Tente de novo.");
  return p;
}

const PAGINA = 100;

/** Todos os arquivos de uma pasta do bucket (caminhos completos), ou null se a lista falhou. */
export async function arquivosDaPasta(bucket: string, pasta: string): Promise<string[] | null> {
  const todos: string[] = [];
  for (let offset = 0; ; offset += PAGINA) {
    const { data, error } = await supabaseAdmin.storage
      .from(bucket)
      .list(pasta, { limit: PAGINA, offset, sortBy: { column: "name", order: "asc" } });
    if (error) {
      logger.error("[foto-de-perfil] não listou a pasta", { bucket, erro: error.message });
      return null;
    }
    const pagina = (data ?? []).filter((o) => o.name);
    todos.push(...pagina.map((o) => `${pasta}/${o.name}`));
    if ((data ?? []).length < PAGINA) return todos;
  }
}

/** Apaga caminhos em lotes; false se algum lote falhou. */
export async function apagarCaminhos(bucket: string, caminhos: string[]): Promise<boolean> {
  const unicos = [...new Set(caminhos)];
  for (let i = 0; i < unicos.length; i += PAGINA) {
    const { error } = await supabaseAdmin.storage.from(bucket).remove(unicos.slice(i, i + PAGINA));
    if (error) {
      logger.error("[foto-de-perfil] falha ao apagar", { bucket, erro: error.message });
      return false;
    }
  }
  return true;
}

/**
 * Exclusão de conta x fotos (LGPD; migração 20261124002010, item 10): as fotos
 * saem DEPOIS da conta apagada. Antes de apagar a conta, quem exclui chama
 * registrarLimpezaDeFotos (com a reserva das fotos segura): o banco guarda, por
 * user_id e sem chave estrangeira, a pasta pública e os caminhos marcados, que
 * somem com a conta. Conta apagada: limparFotosPendentes apaga e dá baixa.
 * Conta mantida (vínculo, impedimento, falha): cancelarLimpezaDeFotos dá baixa
 * sem tocar nas fotos. Falha do Storage depois da conta apagada: o registro
 * fica e a próxima chamada de limparFotosPendentes refaz (idempotente).
 */
export async function registrarLimpezaDeFotos(userId: string): Promise<boolean> {
  const { error } = await rpc()("registrar_limpeza_de_fotos", { _user_id: userId });
  if (error) logger.error("[foto-de-perfil] não registrou a limpeza", { erro: error.message });
  return !error;
}

/** Conta mantida: dá baixa no registro sem tocar nas fotos (só vale para conta viva). */
export async function cancelarLimpezaDeFotos(userId: string): Promise<void> {
  const { error } = await rpc()("baixar_limpeza_de_fotos", { _user_id: userId, _feita: false });
  if (error) logger.warn("[foto-de-perfil] não cancelou a limpeza", { erro: error.message });
}

type Pendente = { user_id: string; pasta_publica: string | null; caminhos: string[] | null };

/**
 * Apaga as fotos de uma conta já excluída: as duas pastas inteiras e os caminhos
 * marcados. Cada lado vai por si: uma falha (ao listar ou ao apagar) na pasta
 * pública não adia a privada, nem o contrário (LGPD). Só é sucesso se os dois
 * lados foram listados e apagados; senão a pendência fica para a próxima rodada.
 */
async function apagarFotosDe(p: Pendente): Promise<boolean> {
  // o caminho diz o bucket: a pasta da conta é do cliente; a pública, do profissional
  const marcados = p.caminhos ?? [];
  const marcadosCli = marcados.filter((c) => c.startsWith(`${p.user_id}/`));
  const marcadosPub = marcados.filter((c) => !c.startsWith(`${p.user_id}/`));

  const daPastaCli = await arquivosDaPasta(BUCKET_DA_FOTO.cliente, p.user_id);
  const privadaOk = await apagarCaminhos(BUCKET_DA_FOTO.cliente, [
    ...marcadosCli,
    ...(daPastaCli ?? []),
  ]);

  const daPastaPub = p.pasta_publica
    ? await arquivosDaPasta(BUCKET_DA_FOTO.profissional, p.pasta_publica)
    : [];
  const publicaOk = await apagarCaminhos(BUCKET_DA_FOTO.profissional, [
    ...marcadosPub,
    ...(daPastaPub ?? []),
  ]);

  return daPastaCli !== null && daPastaPub !== null && privadaOk && publicaOk;
}

/** Pendência mais velha que isto vira alerta no log (erro). */
const ALERTA_MS = 60 * 60 * 1000;
/** ...ou que já falhou isto de vezes (a rotina roda a cada 10 min). */
const ALERTA_TENTATIVAS = 6;

type ResultadoDaLimpeza = {
  /** a lista das pendentes não pôde ser lida */
  falhou: boolean;
  limpas: number;
  ficaram: number;
  /** pendentes com mais de 1 h (alerta) */
  atrasadas: number;
};

/**
 * Apaga as fotos de todas as contas já excluídas com limpeza pendente e dá
 * baixa em cada uma. Idempotente: roda depois de cada exclusão e pela rotina
 * agendada (hook limpeza-fotos-perfil, a cada 10 min). Pendência com mais de
 * 1 h vira alerta no log.
 */
export async function limparFotosPendentes(
  /** só a conta que acabou de ser excluída (o resto da fila é da rotina agendada) */
  somente?: string,
): Promise<ResultadoDaLimpeza> {
  const r: ResultadoDaLimpeza = { falhou: false, limpas: 0, ficaram: 0, atrasadas: 0 };
  // a conta alvo é filtrada NO BANCO, antes do limite do lote
  const { data, error } = await rpc()("limpezas_de_fotos_pendentes", {
    _limite: 50,
    _somente: somente ?? null,
  });
  if (error) {
    logger.error("[foto-de-perfil] não leu as limpezas pendentes", { erro: error.message });
    return { ...r, falhou: true };
  }
  const agora = Date.now();
  const fila = (data ?? []) as (Pendente & { registrada_em?: string; tentativas?: number })[];
  if (somente && !fila.length)
    // já limpa (a rotina pegou antes) ou o gatilho não registrou: fica visível no log
    logger.warn("[foto-de-perfil] limpeza da conta excluída não encontrada na fila");
  for (const p of fila) {
    if (await apagarFotosDe(p)) {
      const baixa = await rpc()("baixar_limpeza_de_fotos", { _user_id: p.user_id, _feita: true });
      if (!baixa.error && baixa.data === true) {
        r.limpas++;
        continue;
      }
      // fotos apagadas, mas o registro não saiu: é falha como qualquer outra
      // (conta a tentativa, entra no alerta) e repete na próxima, que só apaga
      // o que ainda existir
      logger.error("[foto-de-perfil] fotos apagadas, mas a baixa da limpeza falhou", {
        erro: baixa.error?.message ?? "sem baixa",
      });
    }
    // falha (Storage ou baixa): conta a tentativa, para a fila andar (menos
    // tentativas primeiro) e o alerta pegar a pendência antiga
    r.ficaram++;
    await rpc()("falhou_limpeza_de_fotos", { _user_id: p.user_id });
    const idade = p.registrada_em ? agora - new Date(p.registrada_em).getTime() : 0;
    // velha demais ou que já falhou muitas vezes: alerta
    if (idade > ALERTA_MS || (p.tentativas ?? 0) + 1 >= ALERTA_TENTATIVAS) r.atrasadas++;
  }
  if (r.atrasadas)
    logger.error("[foto-de-perfil] ALERTA: fotos de conta excluída pendentes há mais de 1 h", {
      atrasadas: r.atrasadas,
    });
  else if (r.ficaram)
    logger.warn("[foto-de-perfil] fotos de conta excluída ainda pendentes", { ficaram: r.ficaram });
  return r;
}
