/** The example page: the newest items, and a form to add one. */
import { createClient } from "../kit/client.ts";
import type { Api } from "../routes.ts";

const api = createClient<Api>();
const form = document.querySelector("form")!;
const status = document.querySelector("[role=status]")!;

async function show(): Promise<void> {
  const { items } = await api("GET /api/items");
  const rows = items.map(({ name }) => {
    const row = document.createElement("li");
    // As text: a name may hold anything.
    row.textContent = name;
    return row;
  });
  document.querySelector("ul")!.replaceChildren(...rows);
  status.textContent = rows.length === 0 ? "No items yet." : "";
}

const failed = (error: unknown) => void (status.textContent = `That did not work: ${error instanceof Error ? error.message : "unknown error"}`);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = String(new FormData(form).get("name"));
  api("POST /api/items", { body: { name } })
    .then(() => {
      form.reset();
      return show();
    })
    .catch(failed);
});
show().catch(failed);
