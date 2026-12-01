export interface DirEntry {
  name: string;
  is_dir: boolean;
  path: string;
  size_bytes: number;
  mtime: number;
}

export interface SearchHit {
  name: string;
  path: string;
  size_bytes: number;
  is_dir: boolean;
  mtime: number;
}

export interface DirStat {
  path: string;
  size_bytes: number;
  last_modified_days_ago: number;
}

export interface Preview {
  kind: "image" | "text" | "pdf" | "none";
  content: string;
}

import { invoke } from "@tauri-apps/api/core";

export const listDir = (path: string, sort?: string) =>
  invoke<DirEntry[]>("list_dir", { path, sort });

export const searchFiles = (root: string, keyword: string, limit?: number) =>
  invoke<SearchHit[]>("search_files", { root, keyword, limit });

export const storageAnalysis = (root: string, minSizeMb?: number, minAgeDays?: number) =>
  invoke<DirStat[]>("storage_analysis", { root, minSizeMb, minAgeDays });

export const cancelStorageAnalysis = () => invoke<void>("cancel_storage_analysis");

export interface StorageProgress {
  scanned: number;
  total: number;
  current: string;
}

export const commonDirs = () => invoke<DirEntry[]>("common_dirs");

export interface DriveInfo {
  letter: string;
  label: string;
  path: string;
  total: number;
  free: number;
}

export const diskInfo = () => invoke<DriveInfo[]>("disk_info");

export interface IndexHit {
  path: string;
  name_lower: string;
  is_dir: boolean;
  size_bytes: number;
  mtime: number;
}

export interface IndexStatus {
  count: number;
  scanning: boolean;
  scanned: number;
}

export const globalSearch = (query: string, limit?: number) =>
  invoke<IndexHit[]>("global_search", { query, limit });

export const globalIndexStatus = () => invoke<IndexStatus>("global_index_status");

export const rebuildGlobalIndex = () => invoke<void>("rebuild_global_index");

export const recentFiles = (limit?: number) => invoke<IndexHit[]>("recent_files", { limit });

export const deletePath = (path: string) => invoke<void>("delete_path", { path });

export const renamePath = (path: string, newName: string) =>
  invoke<string>("rename_path", { path, newName });

export interface OpFailure {
  source: string;
  error: string;
}

export interface OpResult {
  ok: string[];
  failed: OpFailure[];
}

/** 复制或移动（cut=true）多个路径到目标文件夹，同名自动改名 */
export const copyPaths = (sources: string[], destDir: string, cut: boolean) =>
  invoke<OpResult>("copy_paths", { sources, destDir, cut });

export interface FileOpProgress {
  kind: "copy" | "move";
  done: number;
  current: string;
}

export const previewFile = (path: string) => invoke<Preview>("preview_file", { path });
