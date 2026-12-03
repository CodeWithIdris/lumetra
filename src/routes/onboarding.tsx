import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AnalyticalProfileForm } from "@/components/AnalyticalProfileForm";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { pageMeta } from "@/lib/meta";

export const Route = createFileRoute("/onboarding")({
  head: () =>
    pageMeta("Personalize your workspace", "Tell Lumetra how to tailor your analytical workspace."),
  component: Onboarding,
});

function Onboarding() {
  const navigate = useNavigate();
  return (
    <ProtectedRoute title="Sign in to set up your workspace">
      <div className="min-h-[calc(100vh-2rem)] bg-slate-50 px-4 py-8 sm:py-12">
        <AnalyticalProfileForm
          mode="onboarding"
          onDone={() => void navigate({ to: "/app", replace: true })}
        />
      </div>
    </ProtectedRoute>
  );
}
