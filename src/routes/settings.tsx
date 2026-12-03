import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PageHeader } from "@/components/AppShell";
import { useStore } from "@/lib/store";
import { pageMeta } from "@/lib/meta";
import { PERSONAS, type PersonaId } from "@/lib/stats/personas";
import {
  deleteLocalProjectRecoveryData,
  deleteDatasetByProject,
  getStorageEstimate,
  type StorageEstimateInfo,
} from "@/lib/persistence/indexeddb";
import { clearUserProjectCache } from "@/lib/persistence/projects";
import { deleteChat } from "@/lib/persistence/chats";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { AnalyticalProfileForm } from "@/components/AnalyticalProfileForm";
import {
  ShieldCheck,
  Check,
  HardDrive,
  Cpu,
  TrendingUp,
  Boxes,
  Target,
  HeartPulse,
  Trash2,
} from "lucide-react";

export const Route = createFileRoute("/settings")({
  head: () => pageMeta("Settings", "Account, persistence, and analytical preferences for Lumetra."),
  component: Settings,
});

const ROLE_ICONS: Record<PersonaId, typeof Cpu> = {
  engineer: Cpu,
  economist: TrendingUp,
  scientist: Boxes,
  product: Target,
  clinical: HeartPulse,
};

function Settings() {
  const { resetAll, projects, persona, setPersona, user, persistenceState } = useStore();
  const [confirm, setConfirm] = useState(false);
  const [deleteAccountConfirm, setDeleteAccountConfirm] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimateInfo | null>(null);

  const deleteAccount = async () => {
    if (!user || user.provider !== "supabase") return;
    setDeletingAccount(true);
    try {
      const { data, error } = await supabase.auth.getSession();
      const accessToken = data.session?.access_token;
      if (error || !accessToken) {
        throw new Error("Your session could not be verified. Sign in again and retry.");
      }

      const response = await fetch("/api/account/delete", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const result: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          typeof result === "object" &&
          result !== null &&
          "error" in result &&
          typeof result.error === "string"
            ? result.error
            : "Account deletion could not be completed. Retry while signed in.";
        throw new Error(message);
      }

      const localProjects = projects.filter((project) => project.userId === user.id);
      const localCleanup = await Promise.allSettled(
        localProjects.map(async (project) => {
          deleteChat(project.id);
          await deleteLocalProjectRecoveryData(project.id, user.id);
          await deleteDatasetByProject(project.id);
        }),
      );
      clearUserProjectCache(user.id);
      await supabase.auth.signOut();
      setDeleteAccountConfirm(false);
      if (localCleanup.some((result) => result.status === "rejected")) {
        toast.success("Your account and cloud data were deleted. Some device cache may remain.");
      } else {
        toast.success("Your account and cloud data were deleted.");
      }
      window.location.assign("/");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Account deletion could not be completed.",
      );
    } finally {
      setDeletingAccount(false);
    }
  };

  useEffect(() => {
    getStorageEstimate()
      .then((est) => setStorageEstimate(est))
      .catch(() => {});
  }, [projects]);

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Personalize your analytical recommendations and manage this device's stored work."
      />

      <div className="max-w-4xl space-y-6">
        <AnalyticalProfileForm mode="settings" />

        {/* Section 1: Professional Persona */}
        <section className="rounded-md border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Default analytical engine</h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Adapts available statistical toolkits, default parameter presets, and interpretation
              guidance to your domain.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
            {(Object.keys(PERSONAS) as PersonaId[]).map((pId) => {
              const p = PERSONAS[pId];
              const Icon = ROLE_ICONS[pId];
              const isSelected = pId === persona;
              return (
                <button
                  key={pId}
                  onClick={() => {
                    setPersona(pId);
                    toast.success(`Active context updated to ${p.title}.`);
                  }}
                  className={`rounded border p-3.5 text-left transition-colors flex flex-col justify-between ${
                    isSelected
                      ? "border-blue-600 bg-blue-50/50 text-slate-900 ring-1 ring-blue-600"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Icon
                          className={`size-4 ${isSelected ? "text-blue-600" : "text-slate-400"}`}
                        />
                        <span className="font-semibold text-xs text-slate-900">{p.shortRole}</span>
                      </div>
                      {isSelected && <Check className="size-3.5 text-blue-600 shrink-0" />}
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-500 leading-snug line-clamp-2">
                      {p.tagline}
                    </p>
                  </div>
                  <div className="mt-3 border-t border-slate-100 pt-2 font-mono text-[10px] text-slate-400 truncate">
                    {p.keyMetrics.slice(0, 2).join(" • ")}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 2: Saved work */}
        <section className="rounded-md border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2">
                <HardDrive className="size-4 text-blue-600" />
                <h2 className="text-sm font-semibold text-slate-900">Your work & storage</h2>
              </div>
              <p className="mt-0.5 text-xs text-slate-600">
                Your work is saved as you go. When offline, changes remain on this device and will
                be saved to your account when the connection returns.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-mono text-emerald-800">
                {persistenceState.status === "saved"
                  ? user
                    ? "All changes saved"
                    : "Saved on this device"
                  : persistenceState.statusText}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="rounded border border-slate-200 bg-slate-50/70 p-3 space-y-1">
              <div className="text-[11px] text-slate-500 font-sans">Storage on this device</div>
              <div className="text-base font-bold text-slate-900 font-mono">
                {storageEstimate ? formatBytes(storageEstimate.usage) : "—"}
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                {storageEstimate
                  ? `${storageEstimate.percentUsed.toFixed(2)}% used`
                  : "Calculating..."}
              </div>
            </div>

            <div className="rounded border border-slate-200 bg-slate-50/70 p-3 space-y-1">
              <div className="text-[11px] text-slate-500 font-sans">Active Projects</div>
              <div className="text-base font-bold text-slate-900 font-mono">{projects.length}</div>
              <div className="text-[10px] text-slate-400 font-mono">
                {persistenceState.statusText}
              </div>
            </div>

            <div className="rounded border border-slate-200 bg-slate-50/70 p-3 space-y-1">
              <div className="text-[11px] text-slate-500 font-sans">Account</div>
              <div className="text-sm font-bold text-slate-900 truncate">
                {user ? user.email : "Local Guest"}
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                {user ? "Available across your devices" : "This device only"}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirm(true)}
              className="h-8 border-red-200 text-xs text-red-600 hover:bg-red-50"
            >
              <Trash2 className="mr-1.5 size-3.5" />
              Clear this device
            </Button>
          </div>
          {user?.provider === "supabase" && (
            <div className="border-t border-slate-100 pt-4">
              <h3 className="text-sm font-semibold text-slate-900">Delete account</h3>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-600">
                Permanently delete your account, cloud projects, datasets, recovery files, and
                account preferences. This cannot be undone.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDeleteAccountConfirm(true)}
                className="mt-3 h-8 border-red-300 text-xs text-red-700 hover:bg-red-50"
              >
                <Trash2 className="mr-1.5 size-3.5" />
                Delete account and cloud data
              </Button>
            </div>
          )}
        </section>

        {/* Section 3: Privacy & Computation Architecture */}
        <section className="rounded-md border border-slate-200 bg-white p-5 shadow-2xs space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-emerald-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              Computational Model & Privacy Guarantees
            </h2>
          </div>
          <div className="text-xs text-slate-600 leading-relaxed space-y-2">
            <p>
              • <strong>Deterministic Client-Side Execution:</strong> All CSV parsing, statistical
              metrics, and regressions execute locally in your web browser. Mathematical outputs are
              computed by verifiable algorithms, never hallucinated by an AI language model.
            </p>
            <p>
              • <strong>Missing Value Correctness:</strong> Blank cells and missing records are
              retained strictly as <code className="font-mono text-slate-800">null</code> and are
              excluded from calculations. They are never coerced to zero.
            </p>
            <p>
              • <strong>Seamless Persistence:</strong> Your projects, datasets, and analysis
              projects are automatically saved to your account. Account-level access controls keep
              each person's work private. All computation remains client-side.
            </p>
          </div>
        </section>
      </div>

      {/* Reset Confirmation Dialog */}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent className="bg-white text-slate-900 border-slate-200">
          <AlertDialogHeader>
            <AlertDialogTitle>Reset local working storage?</AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-slate-600">
              This removes projects and datasets stored on this device. Your account copy remains
              available when you sign in again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-slate-300 text-xs text-slate-700 hover:bg-slate-50">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 text-xs text-white hover:bg-red-700"
              onClick={async () => {
                await resetAll();
                toast.success("This device's stored work was cleared.");
              }}
            >
              Reset Storage
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteAccountConfirm} onOpenChange={setDeleteAccountConfirm}>
        <AlertDialogContent className="bg-white text-slate-900 border-slate-200">
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete your account?</AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed text-slate-600">
              Your account, projects, datasets, saved analyses, reports, recovery files, and account
              preferences will be deleted. Deletion may take a short time; if cleanup fails, your
              account remains available so you can retry.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingAccount}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deletingAccount}
              className="bg-red-700 text-xs text-white hover:bg-red-800"
              onClick={(event) => {
                event.preventDefault();
                void deleteAccount();
              }}
            >
              {deletingAccount ? "Deleting…" : "Permanently delete account"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
