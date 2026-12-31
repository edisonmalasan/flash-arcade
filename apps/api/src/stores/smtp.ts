import net from "node:net";
import tls from "node:tls";
import type { EmailDelivery, PasswordResetEmail } from "./interfaces.js";

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

function readSmtpResponse(socket: net.Socket | tls.TLSSocket): Promise<{ code: number; text: string }> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/).filter((l) => l.length > 0);
      const last = lines[lines.length - 1];
      if (last && /^\d{3} /.test(last)) {
        cleanup();
        resolve({ code: Number.parseInt(last.slice(0, 3), 10), text: buffer });
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("SMTP connection closed unexpectedly."));
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

async function sendCommand(
  socket: net.Socket | tls.TLSSocket,
  command: string,
  expectedCodes: number[],
): Promise<{ code: number; text: string }> {
  socket.write(`${command}\r\n`);
  const res = await readSmtpResponse(socket);
  if (!expectedCodes.includes(res.code)) {
    throw new Error(`SMTP command failed (${res.code}): ${res.text.trim()}`);
  }
  return res;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export class SmtpEmailDelivery implements EmailDelivery {
  constructor(private readonly config: SmtpConfig) {}

  async sendVerificationEmail(params: {
    to: string;
    username: string;
    token: string;
    verifyUrl: string;
  }): Promise<void> {
    return this.send(params, "Verify your Flash Arcade Player account", [
      "Verify your Flash Arcade Player account to unlock all arcade cabinets:",
      params.verifyUrl,
      "",
      `Verification token: ${params.token}`,
      "",
      "If you did not sign up for Flash Arcade, you can safely ignore this message.",
    ]);
  }

  async sendPasswordResetEmail(params: PasswordResetEmail): Promise<void> {
    return this.send(params, "Reset your Flash Arcade password", [
      "Use this link within one hour to reset your password:",
      params.resetUrl,
      "",
      `Reset token: ${params.token}`,
      "",
      "If you did not request a password reset, you can ignore this message.",
    ]);
  }

  private async send(params: { to: string; username: string }, subject: string, lines: string[]) {
    const connectSocket = (): Promise<net.Socket | tls.TLSSocket> =>
      new Promise((resolve, reject) => {
        const socket = this.config.secure
          ? tls.connect({ host: this.config.host, port: this.config.port, servername: this.config.host })
          : net.connect({ host: this.config.host, port: this.config.port });
        socket.setTimeout(10_000, () => {
          socket.destroy(new Error("SMTP connection timed out."));
        });
        socket.once(this.config.secure ? "secureConnect" : "connect", () => resolve(socket));
        socket.once("error", reject);
      });

    let socket = await connectSocket();
    try {
      const greeting = await readSmtpResponse(socket);
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting (${greeting.code}): ${greeting.text.trim()}`);
      }

      const ehlo = await sendCommand(socket, "EHLO flasharcade.local", [250]);

      if (!this.config.secure && /STARTTLS/i.test(ehlo.text)) {
        await sendCommand(socket, "STARTTLS", [220]);
        socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
          const upgraded = tls.connect({
            socket: socket as net.Socket,
            servername: this.config.host,
          });
          upgraded.once("secureConnect", () => resolve(upgraded));
          upgraded.once("error", reject);
        });
        await sendCommand(socket, "EHLO flasharcade.local", [250]);
      }

      if (this.config.user && this.config.pass) {
        const authPayload = Buffer.from(`\0${this.config.user}\0${this.config.pass}`, "utf8").toString("base64");
        await sendCommand(socket, `AUTH PLAIN ${authPayload}`, [235]);
      }

      const fromAddr = sanitizeHeaderValue(this.config.from);
      const toAddr = sanitizeHeaderValue(params.to);
      await sendCommand(socket, `MAIL FROM:<${fromAddr}>`, [250]);
      await sendCommand(socket, `RCPT TO:<${toAddr}>`, [250, 251]);
      await sendCommand(socket, "DATA", [354]);

      const safeUsername = sanitizeHeaderValue(params.username);
      const bodyLines = [
        `From: Flash Arcade <${fromAddr}>`,
        `To: ${toAddr}`,
        `Subject: ${subject}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        `Hello ${safeUsername},`,
        "",
        ...lines,
        ".",
      ];
      await sendCommand(socket, bodyLines.join("\r\n"), [250]);
      await sendCommand(socket, "QUIT", [221]).catch(() => {});
    } finally {
      socket.end();
    }
  }
}
