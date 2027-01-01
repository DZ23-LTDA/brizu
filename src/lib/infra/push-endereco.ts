/**
 * Serviços de push dos navegadores. O endereço da inscrição vem do aparelho da
 * pessoa, e o servidor abre conexão para ele: sem esta lista, qualquer conta faz o
 * servidor chamar o host que quiser. Fonte, em 25/12/2026: a lista comunitária
 * pushpad/known-push-services; só o host da Microsoft foi confirmado na documentação oficial.
 */
const HOSTS = new Set([
  "fcm.googleapis.com", // Chrome, Edge, Opera, Samsung
  "jmt17.google.com", // Chrome, endereço alternativo do FCM
  "updates.push.services.mozilla.com", // Firefox
]);
/** Apple (Safari) e Windows (Edge antigo) variam o subdomínio. */
const FINAIS = [".push.apple.com", ".notify.windows.com"];

/** https, porta padrão, sem usuário na URL e host de um serviço conhecido. */
export function enderecoDePushAceito(endereco: string): boolean {
  let url: URL;
  try {
    url = new URL(endereco);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    (HOSTS.has(url.hostname) || FINAIS.some((f) => url.hostname.endsWith(f)))
  );
}
