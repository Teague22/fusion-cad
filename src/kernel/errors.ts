export function formatKernelError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message && error.message !== "[object WebAssembly.Exception]") {
    return error.message;
  }
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}
