export const PROFESSIONAL_ROLES = [
  "Undergraduate student",
  "Postgraduate student",
  "PhD researcher",
  "Academic / university lecturer",
  "Independent researcher",
  "Data analyst",
  "Data scientist",
  "Business professional",
  "Government / public sector professional",
  "NGO / monitoring and evaluation professional",
  "Other",
] as const;

export const EXPERIENCE_LEVELS = ["Beginner", "Intermediate", "Advanced", "Expert"] as const;

export const ANALYTICAL_OBJECTIVES = [
  "Academic research and thesis analysis",
  "Descriptive statistics",
  "Inferential statistics",
  "Econometric analysis",
  "Regression analysis",
  "Survey and questionnaire analysis",
  "Business and market research",
  "Data visualisation",
  "Predictive analytics and machine learning",
  "Monitoring and evaluation",
  "Impact evaluation",
  "General data exploration",
  "Other",
] as const;

export const ANALYTICAL_TOOLS = [
  "SPSS",
  "Stata",
  "R",
  "Python",
  "Excel",
  "SAS",
  "SQL",
  "Other",
  "None / still learning",
] as const;

export interface AnalyticalProfile {
  primaryRole: string | null;
  additionalRoles: string[];
  otherRoleDescription: string;
  experienceLevel: string | null;
  analyticalObjectives: string[];
  otherObjectiveDescription: string;
  preferredTools: string[];
  otherToolDescription: string;
  fieldOfStudy: string;
  additionalInterests: string;
  analyticalChallenges: string;
  onboardingCompleted: boolean;
}

export const EMPTY_ANALYTICAL_PROFILE: AnalyticalProfile = {
  primaryRole: null,
  additionalRoles: [],
  otherRoleDescription: "",
  experienceLevel: null,
  analyticalObjectives: [],
  otherObjectiveDescription: "",
  preferredTools: [],
  otherToolDescription: "",
  fieldOfStudy: "",
  additionalInterests: "",
  analyticalChallenges: "",
  onboardingCompleted: false,
};

export function mapRoleToPersona(
  role: string | null,
  context = "",
): "engineer" | "economist" | "scientist" | "product" | "clinical" {
  const value = role?.toLowerCase() ?? "";
  const additionalContext = context.toLowerCase();
  const broadResearchRole =
    value.includes("student") ||
    value.includes("research") ||
    value.includes("academic") ||
    value.includes("lecturer");
  if (value.includes("econom") || value.includes("finance")) return "economist";
  if (value.includes("clinical") || value.includes("health") || value.includes("medical"))
    return "clinical";
  if (value.includes("business") || value.includes("product")) return "product";
  if (value.includes("engineer") || value.includes("technology")) return "engineer";
  if (
    broadResearchRole &&
    (additionalContext.includes("econom") || additionalContext.includes("finance"))
  )
    return "economist";
  if (
    broadResearchRole &&
    (additionalContext.includes("clinical") ||
      additionalContext.includes("health") ||
      additionalContext.includes("medical"))
  )
    return "clinical";
  return "scientist";
}

export interface ProfileRecommendations {
  welcome: string;
  label: string;
  routines: { name: string; desc: string; metric: string }[];
  workflows: string[];
  resources: string[];
  nextActions: string[];
}

export function getProfileRecommendations(
  profile: AnalyticalProfile | null,
): ProfileRecommendations {
  if (!profile?.onboardingCompleted || !profile.primaryRole) {
    return {
      welcome:
        "Your analytical workspace is ready. Explore any tool and workflow at your own pace.",
      label: "Analytical Workspace",
      routines: [
        {
          name: "Explore your dataset",
          desc: "Review column types, missing values, and distributions.",
          metric: "Schema and data quality",
        },
        {
          name: "Describe the data",
          desc: "Summarise numeric and categorical fields before deeper analysis.",
          metric: "Descriptive statistics",
        },
      ],
      workflows: [
        "Import a CSV and review its schema",
        "Summarise key variables",
        "Create a report from your findings",
      ],
      resources: ["Getting started with data exploration", "Understanding missing values"],
      nextActions: ["Upload a CSV dataset", "Try a sample dataset", "Explore the analysis toolkit"],
    };
  }

  const text = [
    profile.primaryRole,
    ...profile.additionalRoles,
    profile.fieldOfStudy,
    ...profile.analyticalObjectives,
  ]
    .join(" ")
    .toLowerCase();
  const student =
    text.includes("student") ||
    text.includes("research") ||
    text.includes("academic") ||
    text.includes("phd") ||
    text.includes("thesis");
  const economist = text.includes("econom") || text.includes("finance");
  const business = text.includes("business") || text.includes("market") || text.includes("product");
  const scientist =
    text.includes("data scientist") ||
    text.includes("machine learning") ||
    text.includes("predictive");
  const evaluation =
    text.includes("monitoring and evaluation") ||
    text.includes("impact evaluation") ||
    text.includes("ngo") ||
    text.includes("public sector");

  let routines = [
    {
      name: "Descriptive analysis",
      desc: "Summarise distributions, central tendency, and missingness.",
      metric: "Summary statistics",
    },
    {
      name: "Relationship exploration",
      desc: "Compare variables and inspect associations before drawing conclusions.",
      metric: "Correlation and group comparisons",
    },
  ];
  let workflows = [
    "Audit and profile a dataset",
    "Explore distributions and relationships",
    "Document results in a report",
  ];
  let resources = [
    "Choosing an appropriate statistical method",
    "Interpreting data quality and missingness",
  ];
  if (student) {
    routines = [
      {
        name: "Research data profile",
        desc: "Review descriptive statistics, distributions, and missing observations.",
        metric: "Research-ready summaries",
      },
      {
        name: "Hypothesis testing and regression",
        desc: "Explore inferential tests and regression with assumptions clearly documented.",
        metric: "Effect estimates and p-values",
      },
    ];
    workflows = [
      "Prepare a thesis dataset",
      "Run descriptive and reliability checks",
      "Test hypotheses and document limitations",
    ];
    resources = [
      "Descriptive analysis for research",
      "Hypothesis testing and regression assumptions",
    ];
  }
  if (economist) {
    routines = [
      {
        name: "Econometric relationship review",
        desc: "Explore regression relationships and compare model fit.",
        metric: "Regression coefficients and R²",
      },
      {
        name: "Economic distribution summary",
        desc: "Review concentration, inequality, and trends in numeric measures.",
        metric: "Distribution and inequality measures",
      },
    ];
    workflows = [
      "Review economic indicators",
      "Explore regression relationships",
      "Summarise distributional patterns",
    ];
    resources = ["Interpreting regression results", "Working with economic indicators"];
  }
  if (business) {
    routines = [
      {
        name: "KPI and segment comparison",
        desc: "Summarise performance measures and compare relevant groups.",
        metric: "Group differences and trends",
      },
      {
        name: "Market and survey analysis",
        desc: "Explore customer responses, segments, and outcome relationships.",
        metric: "Survey summaries",
      },
    ];
    workflows = [
      "Profile KPIs and customer segments",
      "Compare performance across groups",
      "Prepare a concise decision report",
    ];
    resources = ["KPI analysis fundamentals", "Comparing customer and market segments"];
  }
  if (scientist) {
    routines = [
      {
        name: "Advanced data exploration",
        desc: "Inspect feature distributions, outliers, correlations, and missingness.",
        metric: "Feature diagnostics",
      },
      {
        name: "Predictive analysis preparation",
        desc: "Review variable relationships and data quality before modelling.",
        metric: "Model-ready diagnostics",
      },
    ];
    workflows = [
      "Profile features and missing values",
      "Inspect correlations and outliers",
      "Prepare a reproducible modelling dataset",
    ];
    resources = ["Feature exploration and diagnostics", "Preparing data for predictive modelling"];
  }
  if (evaluation) {
    routines = [
      {
        name: "Monitoring indicator review",
        desc: "Summarise outcome indicators, missingness, and changes across groups or periods.",
        metric: "Indicator summaries",
      },
      {
        name: "Impact evaluation exploration",
        desc: "Compare relevant groups and inspect outcome differences with clear limitations.",
        metric: "Group differences",
      },
    ];
    workflows = [
      "Audit programme and survey indicators",
      "Compare outcomes across groups or periods",
      "Document evaluation findings and caveats",
    ];
    resources = ["Monitoring indicator analysis", "Interpreting impact evaluation comparisons"];
  }
  const displayRole =
    profile.primaryRole === "Other"
      ? profile.otherRoleDescription || "Other role"
      : profile.primaryRole;
  return {
    welcome: `Welcome. Your workspace is tailored for ${displayRole.toLowerCase()}${profile.fieldOfStudy ? ` in ${profile.fieldOfStudy}` : ""}.`,
    label: displayRole,
    routines,
    workflows,
    resources,
    nextActions: [
      "Upload your own dataset",
      "Explore a sample dataset",
      "Open all analytical tools",
    ],
  };
}
