import { limparRegistro, limparTexto } from "@/lib/infra/limpar-dado-pessoal";

type LogLevel = "info" | "warn" | "error" | "debug";

class Logger {
  private isProd = import.meta.env.PROD;

  private format(level: LogLevel, message: string, data?: unknown) {
    const timestamp = new Date().toISOString();
    // aqui, e não em quem chama: toda chamada, de hoje e futura, passa pela limpeza
    // a pilha só fora de produção, inclusive a da causa; o resto do erro entra limpo
    const dados = data ? (JSON.stringify(limparRegistro(data, !this.isProd)) ?? "") : "";
    return `[${timestamp}] [${level.toUpperCase()}] ${limparTexto(message)} ${dados}`;
  }

  info(message: string, data?: unknown, extra?: unknown) {
    if (!this.isProd) {
      console.info(this.format("info", message, extra ? { data, extra } : data));
    }
  }

  warn(message: string, data?: unknown, extra?: unknown) {
    console.warn(this.format("warn", message, extra ? { data, extra } : data));
  }

  error(message: string, error?: unknown, extra?: unknown) {
    console.error(this.format("error", message, extra ? { error, extra } : error));
  }

  debug(message: string, data?: unknown, extra?: unknown) {
    if (!this.isProd) {
      console.debug(this.format("debug", message, extra ? { data, extra } : data));
    }
  }
}

export const logger = new Logger();
