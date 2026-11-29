import { createFileRoute } from "@tanstack/react-router";
import { handleAccountDeletion } from "@/lib/account-deletion.server";

export const Route = createFileRoute("/api/account/delete")({
  server: { handlers: { POST: ({ request }) => handleAccountDeletion(request) } },
});
