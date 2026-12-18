type LogLevel = "info" | "warn" | "error" | "debug";

class Logger {
  private isProd = import.meta.env.PROD;

  private format(level: LogLevel, message: string, data?: unknown) {
    const timestamp = new Date().toISOString();
    return `[${timestamp}] [${level.toUpperCase()}] ${message} ${data ? JSON.stringify(data) : ""}`;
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
    const errorData =
      error instanceof Error
        ? { message: error.message, stack: !this.isProd ? error.stack : undefined }
        : error;
    console.error(this.format("error", message, extra ? { error: errorData, extra } : errorData));
  }

  debug(message: string, data?: unknown, extra?: unknown) {
    if (!this.isProd) {
      console.debug(this.format("debug", message, extra ? { data, extra } : data));
    }
  }
}

export const logger = new Logger();
