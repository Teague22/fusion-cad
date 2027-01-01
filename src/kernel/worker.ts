/// <reference lib="webworker" />
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { setOC } from "replicad";
import type { KernelRequest, KernelResponse } from "./protocol";
import { exportStepDocument, rebuildDocument } from "./rebuild";

let ready: Promise<void> | null = null;

async function initKernel(): Promise<void> {
  const oc = await opencascade({
    locateFile: () => wasmUrl,
  });
  setOC(oc as never);
}

function ensureReady(): Promise<void> {
  if (!ready) ready = initKernel();
  return ready;
}

function post(message: KernelResponse, transfer: Transferable[] = []): void {
  (self as DedicatedWorkerGlobalScope).postMessage(message, transfer);
}

self.onmessage = async (event: MessageEvent<KernelRequest>) => {
  const message = event.data;
  try {
    if (message.type === "init") {
      await ensureReady();
      post({ type: "ready" });
      return;
    }
    if (message.type === "rebuild") {
      await ensureReady();
      const result = rebuildDocument(message.document);
      const transfer: Transferable[] = [];
      for (const body of result.bodies) {
        transfer.push(
          body.positions.buffer,
          body.normals.buffer,
          body.indices.buffer,
          body.edges.buffer,
        );
      }
      post(
        {
          type: "rebuilt",
          requestId: message.requestId,
          bodies: result.bodies,
          warnings: result.warnings,
        },
        transfer,
      );
      return;
    }
    if (message.type === "export-step") {
      await ensureReady();
      const result = await exportStepDocument(message.document);
      post(
        {
          type: "exported",
          requestId: message.requestId,
          filename: "export.step",
          mime: "application/step",
          bytes: result.bytes,
          skippedMeshes: result.skippedMeshes,
        },
        [result.bytes],
      );
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (message.type === "init") {
      post({ type: "init-error", message: text });
    } else if (message.type === "rebuild" || message.type === "export-step") {
      post({ type: "error", requestId: message.requestId, message: text });
    }
  }
};
