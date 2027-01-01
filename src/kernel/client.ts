import type { CadDocument } from "../document/types";
import type { BodyMesh, KernelResponse } from "./protocol";

export class KernelClient {
  private worker: Worker;
  private ready: Promise<void>;
  private requestId = 0;
  private pending = new Map<
    number,
    { resolve: (value: { bodies: BodyMesh[]; warnings: string[] }) => void; reject: (error: Error) => void }
  >();

  constructor() {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.ready = new Promise((resolve, reject) => {
      const onMessage = (event: MessageEvent<KernelResponse>) => {
        if (event.data.type === "ready") {
          this.worker.removeEventListener("message", onMessage);
          resolve();
        } else if (event.data.type === "init-error") {
          this.worker.removeEventListener("message", onMessage);
          reject(new Error(event.data.message));
        }
      };
      this.worker.addEventListener("message", onMessage);
    });
    this.worker.addEventListener("message", (event: MessageEvent<KernelResponse>) => {
      const data = event.data;
      if (data.type === "rebuilt") {
        this.pending.get(data.requestId)?.resolve({
          bodies: data.bodies,
          warnings: data.warnings,
        });
        this.pending.delete(data.requestId);
      } else if (data.type === "error") {
        this.pending.get(data.requestId)?.reject(new Error(data.message));
        this.pending.delete(data.requestId);
      }
    });
    this.worker.postMessage({ type: "init" });
  }

  waitUntilReady(): Promise<void> {
    return this.ready;
  }

  async rebuild(document: CadDocument): Promise<{ bodies: BodyMesh[]; warnings: string[] }> {
    await this.ready;
    const requestId = ++this.requestId;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.worker.postMessage({ type: "rebuild", requestId, document });
    });
  }
}
