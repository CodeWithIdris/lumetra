import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useStore } from "@/lib/store";
import {
  ANALYTICAL_OBJECTIVES,
  ANALYTICAL_TOOLS,
  EMPTY_ANALYTICAL_PROFILE,
  EXPERIENCE_LEVELS,
  PROFESSIONAL_ROLES,
  type AnalyticalProfile,
} from "@/lib/persistence/analytical-profile";
import { toast } from "sonner";

const steps = ["Your background", "Your goals", "Your toolkit"];

export function AnalyticalProfileForm({
  mode = "onboarding",
  onDone,
}: {
  mode?: "onboarding" | "settings";
  onDone?: () => void;
}) {
  const {
    analyticalProfile,
    analyticalProfileLoading,
    analyticalProfileError,
    refreshAnalyticalProfile,
    saveAnalyticalProfile,
  } = useStore();
  const [profile, setProfile] = useState<AnalyticalProfile>(EMPTY_ANALYTICAL_PROFILE);
  const [step, setStep] = useState(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setProfile(analyticalProfile ? { ...analyticalProfile } : { ...EMPTY_ANALYTICAL_PROFILE });
  }, [analyticalProfile]);

  const update = (patch: Partial<AnalyticalProfile>) =>
    setProfile((current) => ({ ...current, ...patch }));
  const toggle = (
    field: "additionalRoles" | "analyticalObjectives" | "preferredTools",
    value: string,
  ) => {
    const current = profile[field];
    if (field === "preferredTools" && value === "None / still learning") {
      update({ preferredTools: current.includes(value) ? [] : [value] });
      return;
    }
    if (field === "preferredTools" && current.includes("None / still learning")) {
      update({
        preferredTools: current.filter((item) => item !== "None / still learning").concat(value),
      });
      return;
    }
    update({
      [field]: current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value],
    });
  };

  async function save(completed: boolean, neutral = false) {
    setSaving(true);
    setError("");
    const source = neutral ? EMPTY_ANALYTICAL_PROFILE : profile;
    try {
      const result = await saveAnalyticalProfile({ ...source, onboardingCompleted: completed });
      if (!result.ok) {
        setError(result.error ?? "Your profile could not be saved. Please try again.");
        return;
      }
      toast.success(
        neutral
          ? "You can personalize your workspace later in Settings."
          : completed
            ? "Your analytical profile is saved."
            : "You can personalize your workspace later in Settings.",
      );
      onDone?.();
    } catch {
      setError("Your profile could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  function continueStep() {
    if (step === 0 && !profile.primaryRole) {
      setError("Choose your primary role to continue, or skip setup for a neutral workspace.");
      return;
    }
    if (step === 0 && profile.primaryRole === "Other" && !profile.otherRoleDescription.trim()) {
      setError("Add a short description of your role.");
      return;
    }
    if (step === 1 && !profile.experienceLevel) {
      setError("Choose the experience level that best fits you.");
      return;
    }
    setError("");
    setStep((value) => Math.min(value + 1, steps.length - 1));
  }

  if (analyticalProfileLoading) {
    return (
      <div className="mx-auto max-w-3xl animate-pulse rounded-xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
        Loading your profile…
      </div>
    );
  }
  if (analyticalProfileError) {
    return (
      <section
        role="alert"
        className="mx-auto max-w-3xl rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900"
      >
        <p>{analyticalProfileError}</p>
        <Button
          type="button"
          variant="outline"
          className="mt-3"
          onClick={() => void refreshAnalyticalProfile()}
        >
          Retry
        </Button>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-3xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      {mode === "onboarding" && (
        <div className="border-b border-slate-100 bg-gradient-to-r from-blue-50 via-white to-indigo-50 px-6 py-6 sm:px-8">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-blue-700">
            <Sparkles className="size-4" /> Personalise your workspace
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-950">
            Make Lumetra work for you
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
            A few details help us suggest useful workflows. Your profile never limits which tools or
            analyses you can use.
          </p>
          <div
            className="mt-6 flex items-center gap-2"
            aria-label={`Step ${step + 1} of ${steps.length}`}
          >
            {steps.map((label, index) => (
              <div key={label} className="flex flex-1 items-center gap-2">
                <span
                  className={`flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${index <= step ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500"}`}
                >
                  {index < step ? <Check className="size-4" /> : index + 1}
                </span>
                <span
                  className={`hidden text-xs sm:block ${index === step ? "font-semibold text-slate-900" : "text-slate-500"}`}
                >
                  {label}
                </span>
                {index < steps.length - 1 && <span className="h-px flex-1 bg-slate-200" />}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-6 p-6 sm:p-8">
        {mode === "settings" && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
              Analytical profile
            </p>
            <h2 className="mt-1 text-lg font-semibold text-slate-950">Your professional context</h2>
            <p className="mt-1 text-sm text-slate-600">
              Update your profile any time. Recommendations adjust while all tools remain available.
            </p>
          </div>
        )}

        {(mode === "settings" || step === 0) && (
          <div className="space-y-5">
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-slate-900">
                What best describes your primary role?
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {PROFESSIONAL_ROLES.map((role) => (
                  <label
                    key={role}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm transition-colors ${profile.primaryRole === role ? "border-blue-500 bg-blue-50 text-slate-950 ring-1 ring-blue-500" : "border-slate-200 hover:border-slate-300 hover:bg-slate-50"}`}
                  >
                    <input
                      type="radio"
                      name="primaryRole"
                      value={role}
                      checked={profile.primaryRole === role}
                      onChange={() =>
                        update({
                          primaryRole: role,
                          additionalRoles: profile.additionalRoles.filter((item) => item !== role),
                        })
                      }
                      className="accent-blue-600"
                    />
                    {role}
                  </label>
                ))}
              </div>
            </fieldset>
            {profile.primaryRole === "Other" && (
              <div className="space-y-2">
                <Label htmlFor="other-role">Describe your role</Label>
                <Input
                  id="other-role"
                  value={profile.otherRoleDescription}
                  maxLength={120}
                  onChange={(event) => update({ otherRoleDescription: event.target.value })}
                />
              </div>
            )}
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-slate-900">
                Additional roles <span className="font-normal text-slate-500">(optional)</span>
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {PROFESSIONAL_ROLES.filter((role) => role !== profile.primaryRole).map((role) => (
                  <label
                    key={role}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 p-3 text-sm hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={profile.additionalRoles.includes(role)}
                      onChange={() => toggle("additionalRoles", role)}
                      className="size-4 accent-blue-600"
                    />
                    {role}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="space-y-2">
              <Label htmlFor="field-study">
                Field of study or professional discipline{" "}
                <span className="font-normal text-slate-500">(optional)</span>
              </Label>
              <Input
                id="field-study"
                value={profile.fieldOfStudy}
                maxLength={120}
                placeholder="e.g. economics, public health, marketing"
                onChange={(event) => update({ fieldOfStudy: event.target.value })}
              />
            </div>
          </div>
        )}

        {(mode === "settings" || step === 1) && (
          <div className="space-y-5">
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-slate-900">
                How would you describe your analytical experience?
              </legend>
              <div className="grid gap-2 sm:grid-cols-4">
                {EXPERIENCE_LEVELS.map((level) => (
                  <label
                    key={level}
                    className={`flex cursor-pointer items-center justify-center rounded-lg border p-3 text-sm font-medium ${profile.experienceLevel === level ? "border-blue-500 bg-blue-50 text-blue-800 ring-1 ring-blue-500" : "border-slate-200 hover:bg-slate-50"}`}
                  >
                    <input
                      type="radio"
                      name="experience"
                      className="sr-only"
                      checked={profile.experienceLevel === level}
                      onChange={() => update({ experienceLevel: level })}
                    />
                    {level}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-slate-900">
                What would you like to work on?{" "}
                <span className="font-normal text-slate-500">(select any)</span>
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {ANALYTICAL_OBJECTIVES.map((objective) => (
                  <label
                    key={objective}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 p-3 text-sm hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={profile.analyticalObjectives.includes(objective)}
                      onChange={() => toggle("analyticalObjectives", objective)}
                      className="size-4 accent-blue-600"
                    />
                    {objective}
                  </label>
                ))}
              </div>
            </fieldset>
            {profile.analyticalObjectives.includes("Other") && (
              <div className="space-y-2">
                <Label htmlFor="other-objective">Describe another objective</Label>
                <Input
                  id="other-objective"
                  value={profile.otherObjectiveDescription}
                  maxLength={160}
                  onChange={(event) => update({ otherObjectiveDescription: event.target.value })}
                />
              </div>
            )}
          </div>
        )}

        {(mode === "settings" || step === 2) && (
          <div className="space-y-5">
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-slate-900">
                Which tools do you prefer?{" "}
                <span className="font-normal text-slate-500">(optional)</span>
              </legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {ANALYTICAL_TOOLS.map((tool) => (
                  <label
                    key={tool}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 p-3 text-sm hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={profile.preferredTools.includes(tool)}
                      onChange={() => toggle("preferredTools", tool)}
                      className="size-4 accent-blue-600"
                    />
                    {tool}
                  </label>
                ))}
              </div>
            </fieldset>
            {profile.preferredTools.includes("Other") && (
              <div className="space-y-2">
                <Label htmlFor="other-tool">Other tool</Label>
                <Input
                  id="other-tool"
                  value={profile.otherToolDescription}
                  maxLength={100}
                  onChange={(event) => update({ otherToolDescription: event.target.value })}
                />
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="interests">
                  Research or analytical interests{" "}
                  <span className="font-normal text-slate-500">(optional)</span>
                </Label>
                <Textarea
                  id="interests"
                  value={profile.additionalInterests}
                  maxLength={500}
                  rows={4}
                  onChange={(event) => update({ additionalInterests: event.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="challenges">
                  Specific analytical challenges{" "}
                  <span className="font-normal text-slate-500">(optional)</span>
                </Label>
                <Textarea
                  id="challenges"
                  value={profile.analyticalChallenges}
                  maxLength={500}
                  rows={4}
                  onChange={(event) => update({ analyticalChallenges: event.target.value })}
                />
              </div>
            </div>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-5 sm:flex-row sm:items-center sm:justify-between">
          {mode === "onboarding" ? (
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => void save(true, true)}
              className="text-slate-600"
            >
              Skip for now
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2 sm:ml-auto">
            {mode === "onboarding" && step > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setError("");
                  setStep((value) => value - 1);
                }}
              >
                <ArrowLeft className="mr-2 size-4" />
                Back
              </Button>
            )}
            {mode === "settings" ? (
              <Button
                type="button"
                disabled={saving || analyticalProfileLoading}
                onClick={() => void save(true)}
              >
                {saving ? "Saving…" : "Save profile"}
              </Button>
            ) : step < steps.length - 1 ? (
              <Button type="button" onClick={continueStep}>
                Continue
                <ArrowRight className="ml-2 size-4" />
              </Button>
            ) : (
              <Button type="button" disabled={saving} onClick={() => void save(true)}>
                {saving ? "Saving…" : "Finish setup"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
