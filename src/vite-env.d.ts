/// <reference types="vite/client" />

declare module "replicad-opencascadejs" {
  const init: (options?: {
    locateFile?: (path: string, prefix: string) => string;
  }) => Promise<unknown>;
  export default init;
}

declare module "replicad-opencascadejs/wasm?url" {
  const url: string;
  export default url;
}
