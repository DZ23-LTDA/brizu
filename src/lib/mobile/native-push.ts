/**
 * Registro de push nativo (Capacitor → FCM/APNs).
 *
 * POR QUE ESTE ARQUIVO EXISTE: `@capacitor/push-notifications` estava instalado,
 * a tabela `device_tokens` existia, o endpoint `POST /api/push/register-token`
 * estava implementado e autenticado — e NADA no app chamava esse endpoint. O
 * único uso do plugin em todo o código era `unregister()` no logout. Resultado:
 * `device_tokens` nunca recebia uma linha, e o subsistema inteiro de push
 * nativo era decoração.
 *
 * O QUE AINDA FALTA: o ENVIO (credencial do Firebase e da Apple, mais o código
 * de envio). Ver o fim de `src/lib/realtime/push-orchestration.server.ts`. Este arquivo fecha a
 * metade do cliente: com ele, os tokens passam a existir de verdade e o envio
 * fica bloqueado só pela credencial.
 *
 * Na web tudo aqui é no-op: o push do navegador é outro caminho
 * (`src/lib/infra/push-client.ts` → `push_subscriptions` → `web-push`).
 */
import { platform } from "@/lib/conta/secure-storage";

type RegistroResultado =
  | { ok: true; token: string }
  | { ok: false; motivo: "web" | "permissao_negada" | "sem_token" | "falha_no_servidor" };

/**
 * Tokens que este aparelho pode ter gravado no servidor, cada um com a PESSOA
 * dona da linha. Ficam no armazenamento do aparelho (sobrevivem a fechar o app).
 * O servidor só desativa as linhas da pessoa da sessão, então cada token só é
 * desfeito com a sessão da própria dona: no "Sair" dela, ou depois, se esse
 * "Sair" falhou (pendente). Linhas de outra pessoa saem pela troca de dono no
 * registro seguinte e pelo unregister() do provedor.
 */
type TokenGravado = { token: string; usuarioId: string; pendente?: true };
const TOKENS_GRAVADOS = "brizu:push-nativo-tokens";

function lerGravados(): TokenGravado[] {
  try {
    const lista = JSON.parse(localStorage.getItem(TOKENS_GRAVADOS) ?? "[]") as unknown;
    if (!Array.isArray(lista)) return [];
    return lista.filter(
      (t): t is TokenGravado =>
        typeof t === "object" &&
        t !== null &&
        typeof (t as TokenGravado).token === "string" &&
        typeof (t as TokenGravado).usuarioId === "string",
    );
  } catch {
    return [];
  }
}

function gravarGravados(lista: TokenGravado[]): void {
  try {
    if (lista.length) localStorage.setItem(TOKENS_GRAVADOS, JSON.stringify(lista));
    else localStorage.removeItem(TOKENS_GRAVADOS);
  } catch {
    /* armazenamento bloqueado: resta o unregister() do provedor no logout */
  }
}

const mesmo = (a: TokenGravado, token: string, usuarioId: string) =>
  a.token === token && a.usuarioId === usuarioId;

/** Pode ter sido gravado para esta pessoa (entra na lista do "Sair" dela). */
function anotarGravado(token: string, usuarioId: string): void {
  const lista = lerGravados().filter((t) => !mesmo(t, token, usuarioId));
  gravarGravados([...lista, { token, usuarioId }]);
}

/** Desativado no servidor para esta pessoa: sai da lista. */
function esquecerGravado(token: string, usuarioId: string): void {
  gravarGravados(lerGravados().filter((t) => !mesmo(t, token, usuarioId)));
}

/** A desativação falhou: fica marcada para a próxima sessão desta pessoa. */
function marcarPendente(token: string, usuarioId: string): void {
  const lista = lerGravados().filter((t) => !mesmo(t, token, usuarioId));
  gravarGravados([...lista, { token, usuarioId, pendente: true }]);
}

/** Lojas em que este aparelho já foi registrado nesta execução do app... */
const registradoPara = new Set<string>();
/** ...e por QUEM: outra pessoa na mesma loja (sessão trocada sem logout) registra de novo. */
let donoDoRegistro: string | null = null;
/** Muda a cada logout: tentativa em andamento de uma sessão que saiu não registra. */
let geracao = 0;
/** Envio do token em andamento: o logout o cancela. */
let envioEmVoo: AbortController | null = null;
/** Uma tentativa por vez: o evento "registration" do plugin é global. */
let fila: Promise<unknown> = Promise.resolve();

/**
 * Conclui as desativações que ficaram pendentes DESTA pessoa (um "Sair" sem
 * rede). Chamado ao abrir o app com ela logada e antes de cada registro.
 */
export function concluirRemocoesNativasPendentes(
  accessToken: string,
  usuarioId: string,
): Promise<void> {
  // uma conclusão por vez: cada foco da tela não enfileira outra rodada de DELETEs
  if (conclusaoEmVoo) return conclusaoEmVoo;
  // na mesma fila dos registros: um DELETE antigo não pode cair depois de um
  // registro novo do mesmo token
  const vez = fila.then(
    () => concluirAgora(accessToken, usuarioId),
    () => concluirAgora(accessToken, usuarioId),
  );
  fila = vez.catch(() => undefined);
  const esta = vez
    .catch(() => undefined)
    .finally(() => {
      if (conclusaoEmVoo === esta) conclusaoEmVoo = null;
    });
  conclusaoEmVoo = esta;
  return esta;
}

let conclusaoEmVoo: Promise<void> | null = null;

async function concluirAgora(accessToken: string, usuarioId: string): Promise<void> {
  for (const t of lerGravados()) {
    // só as pendências da pessoa desta sessão: o servidor desativa só as linhas
    // dela, então concluir a de outra pessoa apagaria a pendência sem efeito
    if (!t.pendente || t.usuarioId !== usuarioId) continue;
    if (await desativarToken(t.token, accessToken)) esquecerGravado(t.token, usuarioId);
  }
}

/**
 * Pede permissão, registra no serviço da plataforma e envia o token ao servidor.
 *
 * `shopId` é obrigatório porque `device_tokens.tenant_id` é NOT NULL e a policy
 * (migration 236) exige que o chamador tenha vínculo real com a loja — token
 * com tenant forjado é recusado pelo banco.
 */
export function registrarPushNativo(
  shopId: string,
  accessToken: string,
  usuarioId: string,
): Promise<RegistroResultado> {
  // tentativas em sequência: duas ao mesmo tempo receberiam o MESMO token e
  // cada uma o enviaria com a própria sessão e loja
  // a geração é a do PEDIDO: um pedido que esperava na fila durante um logout
  // não vale mais quando chega a vez dele
  const geracaoDoPedido = geracao;
  const vez = fila.then(
    () => registrarAgora(shopId, accessToken, usuarioId, geracaoDoPedido),
    () => registrarAgora(shopId, accessToken, usuarioId, geracaoDoPedido),
  );
  fila = vez.catch(() => undefined);
  return vez;
}

async function registrarAgora(
  shopId: string,
  accessToken: string,
  usuarioId: string,
  minhaGeracao: number,
): Promise<RegistroResultado> {
  if (minhaGeracao !== geracao) return { ok: false, motivo: "sem_token" };
  if ((await platform()) === "web") return { ok: false, motivo: "web" };
  // outra pessoa no aparelho (sessão trocada sem passar pelo "Sair"): o que foi
  // registrado para a anterior não vale para esta, que registra de novo
  if (donoDoRegistro !== usuarioId) registradoPara.clear();
  if (registradoPara.has(shopId)) return { ok: false, motivo: "sem_token" };
  // desativações que ficaram de um logout anterior desta pessoa saem antes do
  // novo registro (já dentro da fila: chama direto)
  await concluirAgora(accessToken, usuarioId);

  const { PushNotifications } = await import("@capacitor/push-notifications");

  const permissao = await PushNotifications.checkPermissions();
  const concedida =
    permissao.receive === "granted"
      ? true
      : (await PushNotifications.requestPermissions()).receive === "granted";

  if (!concedida) return { ok: false, motivo: "permissao_negada" };

  // O token não volta da chamada: chega pelo listener. Por isso a promessa.
  // Cada tentativa remove os PRÓPRIOS listeners ao terminar (sucesso, erro ou
  // tempo esgotado): senão uma tentativa antiga capturaria o token de uma
  // tentativa nova e o enviaria com a sessão e a loja de outra pessoa.
  const token = await new Promise<string | null>((resolve) => {
    const ouvintes: Array<Promise<{ remove: () => Promise<void> }>> = [];
    let terminou = false;
    const terminar = (valor: string | null) => {
      if (terminou) return;
      terminou = true;
      clearTimeout(timeout);
      for (const ouvinte of ouvintes) {
        void ouvinte.then((h) => h.remove()).catch(() => undefined);
      }
      resolve(valor);
    };
    const timeout = setTimeout(() => terminar(null), 15000);

    ouvintes.push(PushNotifications.addListener("registration", (t) => terminar(t.value)));
    ouvintes.push(PushNotifications.addListener("registrationError", () => terminar(null)));
    void PushNotifications.register();
  });

  if (!token) return { ok: false, motivo: "sem_token" };
  // a pessoa saiu da conta enquanto o token chegava: não registra com a sessão antiga
  if (minhaGeracao !== geracao) return { ok: false, motivo: "sem_token" };

  const plataforma = (await platform()) === "ios" ? "ios" : "android";
  if (minhaGeracao !== geracao) return { ok: false, motivo: "sem_token" };
  // a partir daqui o servidor PODE gravar: o token já entra na lista do logout
  // (sem resposta, a gravação fica incerta e o logout desativa mesmo assim)
  anotarGravado(token, usuarioId);
  // o logout cancela o envio em voo (e o unregister do logout invalida o token)
  const envio = new AbortController();
  envioEmVoo = envio;
  // servidor que não responde não prende o registro: cancela depois do prazo
  const prazoDoEnvio = setTimeout(() => envio.abort(), 15000);
  const resposta = await fetch("/api/push/register-token", {
    signal: envio.signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ token, platform: plataforma, shop_id: shopId }),
  })
    .catch(() => null)
    .finally(() => {
      clearTimeout(prazoDoEnvio);
      if (envioEmVoo === envio) envioEmVoo = null;
    });

  // sem confirmação o token FICA na lista do logout: um erro do servidor pode
  // vir depois de uma gravação parcial, e desativar um token não gravado é inofensivo
  if (!resposta?.ok) {
    // envio cancelado pelo logout ou recusado: se a pessoa já saiu, não há
    // registro desta sessão a considerar
    return minhaGeracao !== geracao
      ? { ok: false, motivo: "sem_token" }
      : { ok: false, motivo: "falha_no_servidor" };
  }
  // 2xx só vale com a confirmação explícita de que o token foi gravado
  const confirmado = await resposta
    .json()
    .then((corpo: { ok?: unknown }) => corpo?.ok === true)
    .catch(() => false);
  if (!confirmado) return { ok: false, motivo: "falha_no_servidor" };

  // a pessoa saiu durante o envio e a confirmação chegou DEPOIS: o logout pode
  // já ter desativado o token (e esta gravação o reativou). Desfaz aqui mesmo,
  // com a sessão do pedido; não conta como ativo para ninguém
  if (minhaGeracao !== geracao) {
    if (await desativarToken(token, accessToken)) esquecerGravado(token, usuarioId);
    else marcarPendente(token, usuarioId);
    return { ok: false, motivo: "sem_token" };
  }
  // gravado e confirmado para esta pessoa (não está pendente de remoção)
  anotarGravado(token, usuarioId);
  if (donoDoRegistro !== usuarioId) {
    registradoPara.clear();
    donoDoRegistro = usuarioId;
  }
  registradoPara.add(shopId);
  return { ok: true, token };
}

/**
 * Logout: desativa no SERVIDOR os tokens deste aparelho, enquanto a sessão ainda
 * vale. Devolve se todos foram desativados (sem tokens, nada a fazer).
 */
export async function desativarTokensNoServidor(
  accessToken: string,
  usuarioId: string,
): Promise<boolean> {
  // primeiro impede novos registros e espera os que estão em andamento SEM
  // cancelá-los (cancelado, não dá para saber se o servidor gravou): um registro
  // confirmado durante o logout também precisa ser desfeito
  geracao += 1;
  registradoPara.clear();
  const terminou = await Promise.race([
    fila.then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolver) => setTimeout(() => resolver(false), 20_000)),
  ]);
  // registro ainda em andamento: pode gravar depois deste ponto, então o logout
  // não pode se dar por confirmado (os tokens conhecidos são desativados mesmo assim)
  let ok = terminou;
  // só os tokens desta pessoa: o servidor desativa só as linhas dela
  for (const t of lerGravados()) {
    if (t.usuarioId !== usuarioId) continue;
    if (await desativarToken(t.token, accessToken)) esquecerGravado(t.token, usuarioId);
    else {
      marcarPendente(t.token, usuarioId);
      ok = false;
    }
  }
  return ok;
}

/** Desativa um token no servidor (posse do token + sessão válida). Devolve se deu certo. */
async function desativarToken(token: string, accessToken: string): Promise<boolean> {
  const prazo = new AbortController();
  const relogio = setTimeout(() => prazo.abort(), 10_000);
  const resposta = await fetch("/api/push/register-token", {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ token }),
    signal: prazo.signal,
  })
    .catch(() => null)
    .finally(() => clearTimeout(relogio));
  return !!resposta?.ok;
}

/** O aparelho já foi registrado PARA ESTA PESSOA E ESTA LOJA nesta execução do app? */
export function pushNativoRegistrado(shopId?: string | null, usuarioId?: string | null): boolean {
  return !!shopId && !!usuarioId && donoDoRegistro === usuarioId && registradoPara.has(shopId);
}

/** Chamado no logout: o próximo usuário do aparelho não herda o registro. */
export function marcarPushNativoComoNaoRegistrado(): void {
  geracao += 1;
  envioEmVoo?.abort();
  envioEmVoo = null;
  registradoPara.clear();
}
