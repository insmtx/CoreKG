import pino, { type DestinationStream, type Logger } from "pino";

export interface LoggerOptions {
  service: string;
  level?: string;
  env?: string;
  destination?: DestinationStream;
}

const REDACT = {
  paths: [
    "password",
    "*.password",
    "token",
    "*.token",
    "authorization",
    "*.authorization",
    "headers.authorization",
    "req.headers.authorization",
  ],
  censor: "[redacted]",
};

export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      level: options.level ?? "info",
      base: {
        service: options.service,
        ...(options.env === undefined ? {} : { env: options.env }),
      },
      redact: REDACT,
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    options.destination,
  );
}
