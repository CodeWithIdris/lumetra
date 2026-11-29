/** Local-only persistence (browser localStorage). Nothing leaves the device. */
import type { CleaningStep } from "../data/clean";
import type { SavedAnalysis } from "../stats/analysis";
import { generateUuid } from "./supabase";

export type ProjectStatus = "no-data" | "data-loaded" | "analysed";

export interface ProjectMeta {
  id: string;
  userId?: string;
  revision?: number;
  datasetRevision?: number;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  status: ProjectStatus;
  dataset: {
    id?: string;
    name: string;
    rows: number;
    columns: number;
    source: "upload" | "sample";
    stored: boolean;
  } | null;
  objective?: string;
  cleaningSteps?: CleaningStep[];
  savedAnalyses?: SavedAnalysis[];
  isCloudSynced?: boolean;
  cloudSyncedAt?: string;
  cloudSyncError?: string;
}

const KEY = "lumetra.projects.v1";
const DATA_PREFIX = "lumetra.data.v1.";
export const MAX_STORED_CSV_BYTES = 2 * 1024 * 1024;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isProject(x: unknown): x is ProjectMeta {
  const p = x as ProjectMeta;
  return (
    !!p && typeof p.id === "string" && typeof p.name === "string" && typeof p.createdAt === "string"
  );
}

export function loadProjects(): ProjectMeta[] {
  const raw = storage()?.getItem(KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isProject) : [];
  } catch {
    return [];
  }
}

export function saveProjects(list: ProjectMeta[]): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads projects filtered for a specific user ID.
 * Prevents one signed-in user from seeing another user's cached projects.
 * - If userId is a string, returns projects belonging to that user.
 * - If userId is null, returns only unauthenticated guest projects.
 */
export function loadProjectsForUser(userId: string | null): ProjectMeta[] {
  const all = loadProjects();
  if (userId) {
    return all.filter((p) => p.userId === userId);
  }
  return all.filter((p) => !p.userId);
}

export function updateProjectRevision(
  projectId: string,
  userId: string,
  entity: "project" | "dataset" | "analysis" | "report",
  revision: number,
  entityId?: string,
): void {
  const projects = loadProjects();
  const updated = projects.map((project) => {
    if (project.id !== projectId || project.userId !== userId) return project;
    if (entity === "project") return { ...project, revision, isCloudSynced: true };
    if (entity === "dataset") return { ...project, datasetRevision: revision };
    if (entity === "report") return project;
    if (!entityId) return project;
    return {
      ...project,
      savedAnalyses: (project.savedAnalyses ?? []).map((analysis) =>
        analysis.id === entityId ? { ...analysis, revision } : analysis,
      ),
    };
  });
  saveProjects(updated);
}

/**
 * Removes cached projects for a specific user upon sign-out or account deletion.
 */
export function clearUserProjectCache(userId: string): void {
  const all = loadProjects();
  for (const project of all) {
    if (project.userId === userId) deleteCsv(project.id);
  }
  const filtered = all.filter((p) => p.userId !== userId);
  saveProjects(filtered);
}

/** Store raw CSV for a project if small enough. Returns whether it was stored. */
export function storeCsv(projectId: string, csv: string): boolean {
  const s = storage();
  if (!s || new Blob([csv]).size > MAX_STORED_CSV_BYTES) return false;
  try {
    s.setItem(DATA_PREFIX + projectId, csv);
    return true;
  } catch {
    return false;
  }
}

export function loadCsv(projectId: string): string | null {
  return storage()?.getItem(DATA_PREFIX + projectId) ?? null;
}

export function deleteCsv(projectId: string) {
  storage()?.removeItem(DATA_PREFIX + projectId);
}

export function clearAll() {
  const s = storage();
  if (!s) return;
  for (const k of Object.keys(s)) if (k.startsWith("lumetra.")) s.removeItem(k);
}

/**
 * Replace a project's stored CSV. The previous copy is always removed first, so a
 * failed write can never leave stale data that no longer matches the metadata.
 */
export function replaceCsv(projectId: string, csv: string): boolean {
  deleteCsv(projectId);
  return storeCsv(projectId, csv);
}

/**
 * Duplicate a project without sharing any mutable analysis state or data references.
 */
export function duplicateProject(projectId: string): ProjectMeta | null {
  const projects = loadProjects();
  const source = projects.find((p) => p.id === projectId);
  if (!source) return null;

  const newId = generateUuid();
  const now = new Date().toISOString();
  const newDatasetId = source.dataset ? generateUuid() : undefined;

  // Deep clone metadata, cleaning steps, and saved analyses
  const copy: ProjectMeta = {
    ...JSON.parse(JSON.stringify(source)),
    id: newId,
    revision: 0,
    datasetRevision: 0,
    isCloudSynced: false,
    name: `${source.name} (Copy)`,
    createdAt: now,
    updatedAt: now,
    cleaningSteps: source.cleaningSteps ? JSON.parse(JSON.stringify(source.cleaningSteps)) : [],
    savedAnalyses: (source.savedAnalyses ?? []).map((analysis) => {
      const {
        revision: _revision,
        datasetVersion: _datasetVersion,
        datasetVersionId: _datasetVersionId,
        ...snapshot
      } = JSON.parse(JSON.stringify(analysis)) as SavedAnalysis;
      return {
        ...snapshot,
        id: generateUuid(),
        revision: 0,
      };
    }),
    dataset: source.dataset
      ? {
          ...JSON.parse(JSON.stringify(source.dataset)),
          id: newDatasetId,
        }
      : null,
  };

  // Clone stored CSV data under the new ID if it exists
  const existingCsv = loadCsv(projectId);
  if (existingCsv) {
    storeCsv(newId, existingCsv);
  }

  const updatedProjects = [copy, ...projects];
  saveProjects(updatedProjects);
  return copy;
}
