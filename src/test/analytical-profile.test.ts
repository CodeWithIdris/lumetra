import { describe, expect, it } from "vitest";
import {
  EMPTY_ANALYTICAL_PROFILE,
  getProfileRecommendations,
  mapRoleToPersona,
  type AnalyticalProfile,
} from "@/lib/persistence/analytical-profile";

function profile(
  primaryRole: string,
  overrides: Partial<AnalyticalProfile> = {},
): AnalyticalProfile {
  return {
    ...EMPTY_ANALYTICAL_PROFILE,
    primaryRole,
    experienceLevel: "Intermediate",
    onboardingCompleted: true,
    ...overrides,
  };
}

describe("personalized analytical profile", () => {
  it("keeps the skipped workspace neutral", () => {
    expect(getProfileRecommendations(null).label).toBe("Analytical Workspace");
    expect(
      getProfileRecommendations({ ...EMPTY_ANALYTICAL_PROFILE, onboardingCompleted: true }).label,
    ).toBe("Analytical Workspace");
  });

  it("recommends research workflows for postgraduate researchers", () => {
    const result = getProfileRecommendations(
      profile("Postgraduate student", {
        analyticalObjectives: ["Academic research and thesis analysis"],
      }),
    );
    expect(result.label).toBe("Postgraduate student");
    expect(result.routines.map(({ name }) => name)).toContain("Hypothesis testing and regression");
  });

  it("uses econometric recommendations for an economics student", () => {
    const result = getProfileRecommendations(
      profile("Undergraduate student", { fieldOfStudy: "Economics" }),
    );
    expect(result.routines.map(({ name }) => name)).toContain("Econometric relationship review");
  });

  it("uses business and data science recommendations", () => {
    expect(getProfileRecommendations(profile("Business professional")).routines[0]?.name).toBe(
      "KPI and segment comparison",
    );
    expect(getProfileRecommendations(profile("Data scientist")).routines[0]?.name).toBe(
      "Advanced data exploration",
    );
  });

  it("maps a user role to an existing analytical engine without restricting tools", () => {
    expect(mapRoleToPersona("Economist")).toBe("economist");
    expect(mapRoleToPersona("Government / public sector professional")).toBe("scientist");
  });
});
