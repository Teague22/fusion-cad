export interface FieldSpec {
  name: string;
  label: string;
  type?: "number" | "text" | "select";
  value: string | number;
  options?: { value: string; label: string }[];
  step?: number;
}

export function openFormDialog(
  title: string,
  fields: FieldSpec[],
  confirmLabel = "OK",
): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <form class="modal">
        <h2>${title}</h2>
        <div class="modal-fields"></div>
        <div class="modal-actions">
          <button type="button" class="btn ghost" data-cancel>Cancel</button>
          <button type="submit" class="btn primary">${confirmLabel}</button>
        </div>
      </form>
    `;
    const form = overlay.querySelector("form")!;
    const fieldsEl = overlay.querySelector(".modal-fields")!;
    for (const field of fields) {
      const wrap = document.createElement("label");
      wrap.className = "field";
      wrap.innerHTML = `<span>${field.label}</span>`;
      if (field.type === "select") {
        const select = document.createElement("select");
        select.name = field.name;
        for (const option of field.options ?? []) {
          const opt = document.createElement("option");
          opt.value = option.value;
          opt.textContent = option.label;
          if (String(field.value) === option.value) opt.selected = true;
          select.appendChild(opt);
        }
        wrap.appendChild(select);
      } else {
        const input = document.createElement("input");
        input.name = field.name;
        input.type = field.type ?? "text";
        input.value = String(field.value);
        if (field.step !== undefined) input.step = String(field.step);
        wrap.appendChild(input);
      }
      fieldsEl.appendChild(wrap);
    }

    const close = (value: Record<string, string> | null) => {
      overlay.remove();
      resolve(value);
    };

    overlay.querySelector("[data-cancel]")!.addEventListener("click", () => close(null));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close(null);
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const result: Record<string, string> = {};
      for (const field of fields) result[field.name] = String(data.get(field.name) ?? "");
      close(result);
    });
    document.body.appendChild(overlay);
    const first = overlay.querySelector("input, select") as HTMLElement | null;
    first?.focus();
  });
}

export function toast(message: string, kind: "info" | "error" = "info"): void {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}
