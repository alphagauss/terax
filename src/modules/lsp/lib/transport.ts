import { currentWorkspaceEnv } from "@/modules/workspace";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Transport } from "codemirror-languageserver";

export type LspSpawnConfig = {
  command: string;
  args: string[];
  root: string;
  env?: Record<string, string>;
  maxMemoryMb?: number;
};

export type LspExitInfo = {
  code: number | null;
  stderrTail: string;
  reason: string | null;
};

type ServerRequest = {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
};

function isServerRequest(msg: unknown): msg is ServerRequest {
  return (
    typeof msg === "object" &&
    msg !== null &&
    "id" in msg &&
    (msg as ServerRequest).id != null &&
    "method" in msg
  );
}

export class TauriLspTransport implements Transport {
  private sessionId: number | null = null;
  private closed = false;
  private onMsg: ((message: string) => void) | null = null;
  private onCloseCb: (() => void) | null = null;
  private onErrorCb: ((error: Error) => void) | null = null;
  private backlog: string[] = [];
  exitInfo: LspExitInfo | null = null;

  async start(config: LspSpawnConfig): Promise<void> {
    if (this.closed) throw new Error("LSP transport closed");
    const decoder = new TextDecoder();
    const onMessage = new Channel<ArrayBuffer>();
    onMessage.onmessage = (buf) => {
      if (this.closed) return;
      const text = decoder.decode(buf);
      this.answerServerRequest(text);
      if (this.onMsg) this.onMsg(text);
      else this.backlog.push(text);
    };
    const onExit = new Channel<LspExitInfo>();
    onExit.onmessage = (info) => {
      this.exitInfo = info;
      this.sessionId = null;
      this.closed = true;
      const cb = this.onCloseCb;
      this.onCloseCb = null;
      cb?.();
    };
    const id = await invoke<number>("lsp_spawn", {
      command: config.command,
      args: config.args,
      env: config.env ?? null,
      root: config.root,
      maxRssMb: config.maxMemoryMb ?? null,
      workspace: currentWorkspaceEnv(),
      onMessage,
      onExit,
    });
    if (this.closed) {
      void invoke("lsp_kill", { id }).catch(() => {});
      throw new Error("LSP transport closed");
    }
    this.sessionId = id;
  }

  // The client library ignores server-to-client requests entirely.
  private answerServerRequest(text: string): void {
    // Cheap pre-check: requests carry both markers; skips a redundant
    // JSON.parse of large notification payloads like publishDiagnostics.
    if (!text.includes('"id"') || !text.includes('"method"')) return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isServerRequest(msg)) return;
    const reply = (body: Record<string, unknown>) =>
      this.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...body }));
    switch (msg.method) {
      case "workspace/configuration": {
        const items =
          (msg.params as { items?: unknown[] } | undefined)?.items ?? [];
        reply({ result: items.map(() => null) });
        return;
      }
      case "window/workDoneProgress/create":
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/showMessageRequest":
      case "workspace/workspaceFolders":
        reply({ result: null });
        return;
      default:
        reply({
          error: { code: -32601, message: `unhandled method ${msg.method}` },
        });
    }
  }

  send(message: string): void {
    if (this.sessionId == null || this.closed) return;
    void invoke("lsp_send", { id: this.sessionId, message }).catch((e) => {
      this.onErrorCb?.(new Error(String(e)));
    });
  }

  onMessage(callback: (message: string) => void): void {
    this.onMsg = callback;
    if (this.backlog.length > 0) {
      const queued = this.backlog;
      this.backlog = [];
      for (const m of queued) callback(m);
    }
  }

  onClose(callback: () => void): void {
    if (this.closed) {
      callback();
      return;
    }
    this.onCloseCb = callback;
  }

  onError(callback: (error: Error) => void): void {
    this.onErrorCb = callback;
  }

  close(): void {
    if (this.closed) {
      this.sessionId = null;
      return;
    }
    this.closed = true;
    this.onCloseCb = null;
    this.backlog = [];
    if (this.sessionId != null) {
      const id = this.sessionId;
      this.sessionId = null;
      void invoke("lsp_kill", { id }).catch(() => {});
    }
  }
}
