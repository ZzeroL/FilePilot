import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openPath as open } from "@tauri-apps/plugin-opener";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  cancelStorageAnalysis,
  commonDirs,
  copyPaths,
  deletePath,
  diskInfo,
  globalIndexStatus,
  globalSearch,
  listDir,
  previewFile,
  rebuildGlobalIndex,
  recentFiles,
  renamePath,
  searchFiles,
  storageAnalysis,
  type DirEntry,
  type DirStat,
  type DriveInfo,
  type FileOpProgress,
  type IndexHit,
  type IndexStatus,
  type Preview,
  type SearchHit,
  type StorageProgress,
} from "./lib/commands";
import { Icon, Icons } from "./components/Icons";
import { QuickLook } from "./components/QuickLook";
import "./App.css";

/* ---------------- 工具 ---------------- */

function fmtSize(bytes: number): string {
  if (!bytes) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < 4) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
}

function fmtTime(secs: number): string {
  if (!secs) return "";
  const d = new Date(secs * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const TYPE_LABEL: Record<string, string> = {
  docx: "Word 文档", doc: "Word 文档", xlsx: "Excel 表格", xls: "Excel 表格",
  pptx: "PowerPoint", ppt: "PowerPoint", pdf: "PDF 文档", md: "Markdown 文档",
  txt: "文本文档", json: "JSON 文件", js: "JavaScript", ts: "TypeScript",
  tsx: "TypeScript", jsx: "JavaScript", html: "HTML 文档", xml: "XML 文件",
  yml: "YAML 配置", yaml: "YAML 配置", toml: "TOML 配置", ini: "配置文件",
  log: "日志文件", csv: "CSV 表格", sql: "SQL 脚本", py: "Python", rs: "Rust",
  png: "PNG 图片", jpg: "JPEG 图片", jpeg: "JPEG 图片", gif: "GIF 图片",
  bmp: "BMP 图片", webp: "WebP 图片", svg: "SVG 矢量图", ico: "图标",
  zip: "ZIP 压缩包", rar: "RAR 压缩包", "7z": "7Z 压缩包", tgz: "TAR 归档",
  gz: "GZ 压缩包", exe: "应用程序", msi: "安装包", bat: "批处理", cmd: "批处理",
  ps1: "PowerShell", mp4: "MP4 视频", mov: "MOV 视频", mkv: "MKV 视频",
  avi: "AVI 视频", mp3: "MP3 音频", wav: "WAV 音频", flac: "FLAC 音频",
  lnk: "快捷方式", jar: "Java 归档",
};

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

function kindOf(entry: { is_dir: boolean; name: string }): string {
  if (entry.is_dir) return "folder";
  const e = extOf(entry.name);
  if (["js", "ts", "tsx", "jsx", "json", "xml", "yml", "yaml", "sql", "html", "jar", "py", "rs", "toml"].includes(e)) return "code";
  if (e === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "svg", "gif", "webp", "bmp", "ico"].includes(e)) return "img";
  if (["zip", "tgz", "rar", "7z", "gz"].includes(e)) return "zip";
  if (["mp4", "mov", "mkv", "avi"].includes(e)) return "video";
  if (["docx", "doc", "xlsx", "xls", "pptx", "ppt", "md", "txt", "csv"].includes(e)) return "doc";
  return "gen";
}

function iconOf(kind: string): string {
  switch (kind) {
    case "folder": return "i-folder";
    case "code": return "i-code";
    case "pdf": return "i-pdf";
    case "img": return "i-img";
    case "zip": return "i-zip";
    case "video": return "i-video";
    case "doc": return "i-doc";
    default: return "i-file";
  }
}

function typeLabel(entry: { is_dir: boolean; name: string }): string {
  if (entry.is_dir) return "文件夹";
  const e = extOf(entry.name);
  return TYPE_LABEL[e] ?? (e ? `${e.toUpperCase()} 文件` : "文件");
}

function segments(path: string): string[] {
  const parts = path.replace(/\//g, "\\").split("\\").filter(Boolean);
  return parts;
}

function baseName(path: string): string {
  const s = segments(path);
  return s.length ? s[s.length - 1] : path;
}

function parentPath(path: string): string | null {
  const s = segments(path);
  if (s.length <= 1) return null;
  s.pop();
  return s.length === 1 ? `${s[0]}\\` : s.join("\\");
}

function normPath(p: string): string {
  return p.replace(/\//g, "\\").replace(/\\+$/, "");
}

/** 计算 path 相对 root 的路径；不在 root 下返回 null，等于 root 返回 "" */
function relPath(path: string, root: string): string | null {
  const p = normPath(path);
  const r = normPath(root);
  if (p.toLowerCase() === r.toLowerCase()) return "";
  if (!p.toLowerCase().startsWith(`${r.toLowerCase()}\\`)) return null;
  return p.slice(r.length + 1);
}

function joinRel(root: string, rel: string): string {
  const r = normPath(root);
  return rel ? `${r}\\${rel}` : r;
}

function sortRows(rows: Row[], key: SortKey, dir: 1 | -1): Row[] {
  const arr = [...rows];
  arr.sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    let cmp = 0;
    if (key === "name") cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "zh-CN");
    else if (key === "type") cmp = extOf(a.name).localeCompare(extOf(b.name));
    else if (key === "size") cmp = a.size_bytes - b.size_bytes;
    else cmp = a.mtime - b.mtime;
    return cmp * dir;
  });
  return arr;
}

/* ---------------- 类型 ---------------- */

interface Tab {
  id: number;
  kind: "dir" | "recent" | "history";
  path: string;
  history: string[];
  histIndex: number;
}

interface SearchHist {
  q: string;
  ts: number;
  scope: string;
}

interface Settings {
  recentCount: number;
  historyCount: number;
}

type Row = DirEntry | SearchHit;
type SortKey = "name" | "type" | "size" | "mtime";
type Theme = "dark" | "light";
type View = "list" | "grid";

interface ContextMenu {
  x: number;
  y: number;
  /** null 表示在空白处右键 */
  entry: Row | null;
}

let tabSeq = 1;

const DENSITY_ROW_H: Record<number, number> = { 1: 32, 2: 42, 3: 52 };

/* ---------------- 应用 ---------------- */

function App() {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("fp-theme") as Theme) || "dark");
  const [view, setView] = useState<View>(() => (localStorage.getItem("fp-view") as View) || "list");
  const [density, setDensity] = useState<number>(() => Number(localStorage.getItem("fp-density")) || 2);
  const rowH = DENSITY_ROW_H[density] ?? 42;

  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [entries, setEntries] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Row[] | null>(null);
  const [globalHits, setGlobalHits] = useState<IndexHit[] | null>(null);
  const [globalActive, setGlobalActive] = useState(0);
  const [showGlobal, setShowGlobal] = useState(false);
  const [indexStatus, setIndexStatus] = useState<IndexStatus>({ count: 0, scanning: false, scanned: 0 });
  const [sidebarDirs, setSidebarDirs] = useState<{ label: string; icon: string; path: string }[]>([]);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [editPath, setEditPath] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [lastIndex, setLastIndex] = useState(0);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [detailOpen, setDetailOpen] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  // 文件剪贴板：cut=true 表示剪切（移动），粘贴后清空
  const [clip, setClip] = useState<{ paths: string[]; cut: boolean } | null>(null);
  const [opProgress, setOpProgress] = useState<FileOpProgress | null>(null);

  // 存储清理
  const [showStorage, setShowStorage] = useState(false);
  const [storageStats, setStorageStats] = useState<DirStat[] | null>(null);
  const [storageRoot, setStorageRoot] = useState("");
  const [storageScanning, setStorageScanning] = useState(false);
  const [storageProgress, setStorageProgress] = useState<StorageProgress | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  const [settings, setSettings] = useState<Settings>(() => {
    try {
      const s = JSON.parse(localStorage.getItem("fp-settings") || "{}");
      return {
        recentCount: Number(s.recentCount) || 20,
        historyCount: Number(s.historyCount) || 15,
      };
    } catch {
      return { recentCount: 20, historyCount: 15 };
    }
  });
  const [showSettings, setShowSettings] = useState(false);
  const [searchHistory, setSearchHistory] = useState<SearchHist[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("fp-search-history") || "[]");
    } catch {
      return [];
    }
  });
  const [recentRows, setRecentRows] = useState<Row[]>([]);
  const [quickLook, setQuickLook] = useState(false);

  // 双窗格
  const [split, setSplit] = useState(false);
  const [activePane, setActivePane] = useState<"left" | "right">("left");
  const [rightPath, setRightPath] = useState("");
  const [rightDraft, setRightDraft] = useState("");
  const [rightEntries, setRightEntries] = useState<Row[]>([]);
  const [rightSelected, setRightSelected] = useState<string[]>([]);
  const [rightLoading, setRightLoading] = useState(false);
  const [rightScrollTop, setRightScrollTop] = useState(0);
  const [syncOn, setSyncOn] = useState(false);
  const [syncRoots, setSyncRoots] = useState<{ left: string; right: string } | null>(null);
  const rightContentRef = useRef<HTMLDivElement | null>(null);

  const contentRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const scrollSyncLock = useRef(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  // 防止操作完成后仍有滞后的进度事件把浮层重新点亮
  const opRunning = useRef(false);

  const activeTab = useMemo(() => tabs.find((t) => t.id === activeId) ?? null, [tabs, activeId]);
  const currentPath = activeTab?.path ?? "";

  /* ---------- 主题/视图/密度持久化 ---------- */

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("fp-theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("fp-view", view);
  }, [view]);

  useEffect(() => {
    localStorage.setItem("fp-density", String(density));
  }, [density]);

  /* ---------- toast ---------- */

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.clearTimeout((toast as unknown as { t?: number }).t);
    (toast as unknown as { t?: number }).t = window.setTimeout(() => setToastMsg(null), 2200);
  }, []);

  /* ---------- 数据加载 ---------- */

  const loadDirectory = useCallback((path: string) => {
    setLoading(true);
    listDir(path)
      .then((list) => {
        setEntries(list);
        setSelected([]);
        setSearchResults(null);
        setQuery("");
        setScrollTop(0);
        if (contentRef.current) contentRef.current.scrollTop = 0;
      })
      .catch((e) => {
        setEntries([]);
        console.error(e);
      })
      .finally(() => setLoading(false));
  }, []);

  const loadRecent = useCallback(() => {
    setLoading(true);
    setSelected([]);
    recentFiles(settings.recentCount)
      .then((list) => {
        setRecentRows(
          list.map(
            (h) =>
              ({
                name: baseName(h.path),
                is_dir: h.is_dir,
                path: h.path,
                size_bytes: h.size_bytes,
                mtime: h.mtime,
              } as Row)
          )
        );
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [settings.recentCount]);

  const addHistory = useCallback((q: string, scope: string) => {
    const kw = q.trim();
    if (!kw) return;
    setSearchHistory((prev) => {
      const next = [{ q: kw, ts: Date.now(), scope }, ...prev.filter((h) => h.q !== kw)].slice(0, 50);
      localStorage.setItem("fp-search-history", JSON.stringify(next));
      return next;
    });
  }, []);

  useEffect(() => {
    localStorage.setItem("fp-settings", JSON.stringify(settings));
  }, [settings]);

  const refreshDrives = useCallback(() => {
    diskInfo().then(setDrives).catch(console.error);
  }, []);

  useEffect(() => {
    commonDirs()
      .then((dirs) => {
        const map: Record<string, { label: string; icon: string }> = {
          home: { label: "主目录", icon: "i-home" },
          desktop: { label: "桌面", icon: "i-desktop" },
          documents: { label: "文档", icon: "i-doc" },
          downloads: { label: "下载", icon: "i-download" },
          pictures: { label: "图片", icon: "i-img" },
          music: { label: "音乐", icon: "i-music" },
          videos: { label: "视频", icon: "i-video" },
        };
        const items = dirs
          .filter((d) => map[d.name])
          .map((d) => ({ label: map[d.name].label, icon: map[d.name].icon, path: d.path }));
        setSidebarDirs(items);
        const first = dirs.find((d) => d.name === "home") ?? dirs[0];
        if (first) addTab(first.path);
      })
      .catch(console.error);
    refreshDrives();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- 标签 ---------- */

  const addTab = useCallback((path: string) => {
    const tab: Tab = { id: tabSeq++, kind: "dir", path, history: [path], histIndex: 0 };
    setTabs((prev) => [...prev, tab]);
    setActiveId(tab.id);
  }, []);

  const openSmartTab = useCallback(
    (kind: "recent" | "history") => {
      const existing = tabs.find((t) => t.kind === kind);
      if (existing) {
        setActiveId(existing.id);
        return;
      }
      const tab: Tab = { id: tabSeq++, kind, path: "", history: [], histIndex: 0 };
      setTabs((prev) => [...prev, tab]);
      setActiveId(tab.id);
      if (kind === "recent") {
        setSortKey("mtime");
        setSortDir(-1);
      }
    },
    [tabs]
  );

  const closeTab = useCallback((id: number) => {
    setTabs((prev) => {
      if (prev.length <= 1) {
        toast("至少保留一个标签");
        return prev;
      }
      const next = prev.filter((t) => t.id !== id);
      setActiveId((cur) => {
        if (cur !== id) return cur;
        const idx = prev.findIndex((t) => t.id === id);
        return (next[idx] ?? next[idx - 1] ?? next[0]).id;
      });
      return next;
    });
  }, [toast]);

  useEffect(() => {
    if (!activeTab) return;
    if (activeTab.kind === "dir") loadDirectory(activeTab.path);
    else if (activeTab.kind === "recent") loadRecent();
    else setSelected([]);
  }, [activeTab, loadDirectory, loadRecent]);

  const navigateCore = useCallback(
    (path: string) => {
      if (!path) return;
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeId) return t;
          return {
            ...t,
            path,
            history: [...t.history.slice(0, t.histIndex + 1), path],
            histIndex: t.histIndex + 1,
          };
        })
      );
    },
    [activeId]
  );

  // 相对路径镜像：一侧导航时，另一侧跳到 rootTo + 相对路径
  const syncFrom = useCallback(
    (from: "left" | "right", p: string) => {
      if (!split || !syncOn || !syncRoots) return;
      const rootFrom = from === "left" ? syncRoots.left : syncRoots.right;
      const rootTo = from === "left" ? syncRoots.right : syncRoots.left;
      const rel = relPath(p, rootFrom);
      if (rel === null) return;
      const target = joinRel(rootTo, rel);
      if (from === "left") {
        setRightPath(target);
      } else {
        navigateCore(target);
      }
    },
    [split, syncOn, syncRoots, navigateCore]
  );

  const navigate = useCallback(
    (path: string) => {
      navigateCore(path);
      syncFrom("left", path);
    },
    [navigateCore, syncFrom]
  );

  const navigateRight = useCallback(
    (path: string) => {
      if (!path) return;
      setRightPath(path);
      syncFrom("right", path);
    },
    [syncFrom]
  );

  // 右窗格加载
  const loadRightPath = useCallback((path: string) => {
    if (!path) return;
    setRightLoading(true);
    setRightSelected([]);
    listDir(path)
      .then((list) => {
        setRightEntries(list);
        setRightScrollTop(0);
        if (rightContentRef.current) rightContentRef.current.scrollTop = 0;
      })
      .catch(() => setRightEntries([]))
      .finally(() => setRightLoading(false));
  }, []);

  useEffect(() => {
    loadRightPath(rightPath);
  }, [rightPath, loadRightPath]);

  useEffect(() => {
    setRightDraft(rightPath);
  }, [rightPath]);

  const toggleSplit = useCallback(() => {
    setSplit((s) => {
      if (!s) {
        setDetailOpen(false);
        if (!rightPath) setRightPath(currentPath);
        return true;
      }
      setSyncOn(false);
      setSyncRoots(null);
      return false;
    });
  }, [rightPath, currentPath]);

  const toggleSync = useCallback(() => {
    if (syncOn) {
      setSyncOn(false);
      setSyncRoots(null);
      toast("已关闭同步浏览");
      return;
    }
    if (!rightPath) {
      toast("请先在右侧选择目录");
      return;
    }
    setSyncRoots({ left: currentPath, right: rightPath });
    setSyncOn(true);
    toast("同步已开启：以当前两侧路径为根，按相对路径镜像");
  }, [syncOn, rightPath, currentPath, toast]);

  const goBack = useCallback(() => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== activeId || t.histIndex === 0) return t;
        const histIndex = t.histIndex - 1;
        return { ...t, histIndex, path: t.history[histIndex] };
      })
    );
  }, [activeId]);

  const goForward = useCallback(() => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== activeId || t.histIndex >= t.history.length - 1) return t;
        const histIndex = t.histIndex + 1;
        return { ...t, histIndex, path: t.history[histIndex] };
      })
    );
  }, [activeId]);

  const goUp = useCallback(() => {
    const p = parentPath(currentPath);
    if (p) navigate(p);
  }, [currentPath, navigate]);

  const goUpActive = useCallback(() => {
    if (split && activePane === "right") {
      const p = parentPath(rightPath);
      if (p) navigateRight(p);
      return;
    }
    goUp();
  }, [split, activePane, rightPath, navigateRight, goUp]);

  const refresh = useCallback(() => {
    if (!activeTab) return;
    if (activeTab.kind === "dir") loadDirectory(activeTab.path);
    else if (activeTab.kind === "recent") loadRecent();
    else {
      try {
        setSearchHistory(JSON.parse(localStorage.getItem("fp-search-history") || "[]"));
      } catch {
        /* ignore */
      }
    }
    refreshDrives();
  }, [activeTab, loadDirectory, loadRecent, refreshDrives]);

  const refreshActive = useCallback(() => {
    if (split && activePane === "right") {
      loadRightPath(rightPath);
      return;
    }
    refresh();
  }, [split, activePane, rightPath, loadRightPath, refresh]);

  // 侧栏/驱动器点击：作用于当前活动窗格
  const sidebarNavigate = useCallback(
    (path: string) => {
      if (split && activePane === "right") {
        navigateRight(path);
        return;
      }
      if (activeTab?.kind === "dir") navigate(path);
      else addTab(path);
    },
    [split, activePane, navigateRight, activeTab, navigate, addTab]
  );

  /* ---------- 排序与过滤 ---------- */

  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<1 | -1>(1);

  const isRecent = activeTab?.kind === "recent";
  const isHistory = activeTab?.kind === "history";

  const historyRows = useMemo<Row[]>(
    () =>
      searchHistory.slice(0, settings.historyCount).map(
        (h) =>
          ({
            name: h.q,
            is_dir: false,
            path: h.q,
            size_bytes: 0,
            mtime: Math.floor(h.ts / 1000),
          } as Row)
      ),
    [searchHistory, settings.historyCount]
  );

  const sourceRows = isRecent ? recentRows : isHistory ? historyRows : entries;

  const baseList = useMemo<Row[]>(() => {
    if (searchResults && !isRecent && !isHistory) return searchResults;
    const q = query.trim().toLowerCase();
    if (!q) return sourceRows;
    return sourceRows.filter((e) => e.name.toLowerCase().includes(q));
  }, [searchResults, sourceRows, query, isRecent, isHistory]);

  const displayList = useMemo(() => {
    if (isHistory) return [...baseList];
    return sortRows(baseList, sortKey, sortDir);
  }, [baseList, sortKey, sortDir, isHistory]);

  const rightDisplay = useMemo(
    () => sortRows(rightEntries, sortKey, sortDir),
    [rightEntries, sortKey, sortDir]
  );

  const rightVisible = useMemo(() => {
    const total = rightDisplay.length;
    const start = Math.max(0, Math.floor((rightScrollTop - 34) / rowH) - 10);
    const end = Math.min(total, start + Math.ceil(900 / rowH) + 24);
    return { total, start, end };
  }, [rightDisplay.length, rightScrollTop, rowH]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 1 ? -1 : 1));
    else {
      setSortKey(key);
      setSortDir(1);
    }
  };

  /* ---------- 搜索 ---------- */

  const runRecursiveSearch = useCallback(async () => {
    const kw = query.trim();
    if (!kw || !activeTab || activeTab.kind !== "dir") return;
    try {
      const hits = await searchFiles(activeTab.path, kw, 500);
      setSearchResults(hits);
      setSelected([]);
      addHistory(kw, "当前目录");
      toast(`递归搜索到 ${hits.length} 项`);
    } catch (e) {
      toast(String(e));
    }
  }, [query, activeTab, toast, addHistory]);

  useEffect(() => {
    if (query === "" && searchResults) setSearchResults(null);
  }, [query, searchResults]);

  /* ---------- 全局索引搜索 ---------- */

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setGlobalHits(null);
      setShowGlobal(false);
      return;
    }
    const t = window.setTimeout(() => {
      globalSearch(q, 30)
        .then((hits) => {
          setGlobalHits(hits);
          setGlobalActive(0);
          setShowGlobal(true);
        })
        .catch(() => {});
    }, 160);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    globalIndexStatus().then(setIndexStatus).catch(() => {});
    const p1 = listen<{ scanned: number; current: string }>("global-index-progress", (e) => {
      setIndexStatus((prev) => ({ ...prev, scanning: true, scanned: e.payload.scanned }));
    });
    const p2 = listen<number>("global-index-done", () => {
      globalIndexStatus()
        .then((s) => {
          setIndexStatus(s);
          toast(`索引已更新，共 ${s.count.toLocaleString()} 条`);
        })
        .catch(() => {});
    });
    return () => {
      p1.then((f) => f());
      p2.then((f) => f());
    };
  }, [toast]);

  // 点击搜索框外部关闭全局下拉
  useEffect(() => {
    if (!showGlobal) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest(".searchwrap")) setShowGlobal(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [showGlobal]);

  const openGlobalHit = useCallback(
    async (hit: IndexHit) => {
      addHistory(query, "全局");
      setShowGlobal(false);
      setQuery("");
      setGlobalHits(null);
      if (hit.is_dir) {
        if (activeTab?.kind === "dir") navigate(hit.path);
        else addTab(hit.path);
      } else {
        try {
          await open(hit.path);
        } catch (e) {
          toast(String(e));
        }
      }
    },
    [navigate, toast, addHistory, query, activeTab, addTab]
  );

  // 从搜索历史重放：填入关键词并弹出全局结果
  const replaySearch = useCallback((kw: string) => {
    setQuery(kw);
    setSearchResults(null);
    globalSearch(kw, 30)
      .then((hits) => {
        setGlobalHits(hits);
        setGlobalActive(0);
        setShowGlobal(true);
      })
      .catch(() => {});
  }, []);

  const rebuildIndex = useCallback(async () => {
    toast("开始重建索引…");
    try {
      await rebuildGlobalIndex();
    } catch (e) {
      toast(String(e));
    }
  }, [toast]);

  /* ---------- 选择 ---------- */

  const selectedEntries = useMemo(
    () => displayList.filter((e) => selected.includes(e.path)),
    [displayList, selected]
  );
  const singleSelected = selectedEntries.length === 1 ? selectedEntries[0] : null;

  const handleRowClick = (entry: Row, index: number, e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      setSelected((prev) => (prev.includes(entry.path) ? prev.filter((p) => p !== entry.path) : [...prev, entry.path]));
    } else if (e.shiftKey) {
      const a = Math.min(lastIndex, index);
      const b = Math.max(lastIndex, index);
      setSelected(displayList.slice(a, b + 1).map((x) => x.path));
    } else {
      setSelected([entry.path]);
      setLastIndex(index);
    }
  };

  /* ---------- 打开 ---------- */

  const openItem = useCallback(
    async (entry: Row) => {
      if (isHistory) {
        replaySearch(entry.name);
        return;
      }
      if (entry.is_dir) {
        if (activeTab?.kind === "dir") navigate(entry.path);
        else addTab(entry.path);
      } else {
        try {
          await open(entry.path);
        } catch (e) {
          toast(String(e));
        }
      }
    },
    [navigate, toast, isHistory, replaySearch, activeTab, addTab]
  );

  const openSelected = useCallback(() => {
    if (singleSelected) {
      openItem(singleSelected);
    } else if (selectedEntries.length > 1) {
      toast(`已选择 ${selectedEntries.length} 项，双击可单独打开`);
    }
  }, [singleSelected, selectedEntries, openItem, toast]);

  const openRightItem = useCallback(
    async (entry: Row) => {
      if (entry.is_dir) {
        navigateRight(entry.path);
      } else {
        try {
          await open(entry.path);
        } catch (e) {
          toast(String(e));
        }
      }
    },
    [navigateRight, toast]
  );

  /* ---------- 预览 ---------- */

  useEffect(() => {
    // 详情面板只展示图片预览；PDF 等文件不再拉整份内容，避免无谓的 IPC/内存开销
    if (!singleSelected || singleSelected.is_dir || kindOf(singleSelected) !== "img") {
      setPreview(null);
      return;
    }
    let cancelled = false;
    previewFile(singleSelected.path)
      .then((p) => {
        if (!cancelled) setPreview(p.kind === "none" ? null : p);
      })
      .catch(() => {
        if (!cancelled) setPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [singleSelected]);

  /* ---------- 重命名 ---------- */

  const startRename = useCallback((entry: Row) => {
    setRenamingPath(entry.path);
    setRenameDraft(entry.name);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renamingPath) return;
    const name = renameDraft.trim();
    if (!name) {
      setRenamingPath(null);
      return;
    }
    try {
      const newPath = await renamePath(renamingPath, name);
      setRenamingPath(null);
      if (activeTab) loadDirectory(activeTab.path);
      toast(`已重命名`);
      void newPath;
    } catch (e) {
      toast(String(e));
    }
  }, [renamingPath, renameDraft, activeTab, loadDirectory, toast]);

  /* ---------- 删除 ---------- */

  const doDelete = useCallback(async () => {
    if (!confirmDelete) return;
    try {
      for (const p of confirmDelete) {
        await deletePath(p);
      }
      toast(`已删除 ${confirmDelete.length} 项（回收站）`);
      setConfirmDelete(null);
      setSelected([]);
      if (activeTab) loadDirectory(activeTab.path);
    } catch (e) {
      toast(String(e));
    }
  }, [confirmDelete, activeTab, loadDirectory, toast]);

  /* ---------- 复制路径 ---------- */

  const copyPath = useCallback(async () => {
    const p = selectedEntries.length ? selectedEntries[0].path : currentPath;
    try {
      await navigator.clipboard.writeText(p);
      toast(`已复制路径：${p}`);
    } catch {
      toast(`路径：${p}`);
    }
  }, [selectedEntries, currentPath, toast]);

  /* ---------- 复制 / 剪切 / 粘贴 ---------- */

  const copySelection = useCallback(
    (cut: boolean) => {
      if (isHistory) {
        toast("搜索历史不支持复制");
        return;
      }
      const paths = split && activePane === "right" ? rightSelected : selected;
      if (paths.length === 0) {
        toast("请先选择文件");
        return;
      }
      setClip({ paths: [...paths], cut });
      toast(
        cut ? `已剪切 ${paths.length} 项，Ctrl+V 粘贴` : `已复制 ${paths.length} 项，Ctrl+V 粘贴`
      );
    },
    [isHistory, split, activePane, rightSelected, selected, toast]
  );

  // 只刷新受影响的窗格，避免无关窗格被重置
  const refreshAfterOp = useCallback(
    (dirs: string[]) => {
      const set = new Set(dirs.filter(Boolean).map((d) => normPath(d).toLowerCase()));
      if (activeTab?.kind === "dir" && set.has(normPath(activeTab.path).toLowerCase())) {
        loadDirectory(activeTab.path);
      }
      if (split && rightPath && set.has(normPath(rightPath).toLowerCase())) {
        loadRightPath(rightPath);
      }
    },
    [activeTab, split, rightPath, loadDirectory, loadRightPath]
  );

  const pasteInto = useCallback(
    async (destDir: string) => {
      if (!clip || clip.paths.length === 0) {
        toast("剪贴板为空");
        return;
      }
      if (!destDir) {
        toast("请先打开一个文件夹");
        return;
      }
      const cutting = clip.cut;
      const paths = clip.paths;
      opRunning.current = true;
      setOpProgress({ kind: cutting ? "move" : "copy", done: 0, current: paths[0] ?? "" });
      try {
        const res = await copyPaths(paths, destDir, cutting);
        const okN = res.ok.length;
        const failN = res.failed.length;
        const affected = [
          destDir,
          ...(cutting ? paths.map((p) => parentPath(p) ?? "") : []),
        ];
        refreshAfterOp(affected);

        if (cutting) {
          // 失败的项留在剪贴板里，方便重试
          const remain = res.failed.map((f) => f.source);
          setClip(remain.length ? { paths: remain, cut: true } : null);
        }

        if (failN === 0) {
          toast(cutting ? `已移动 ${okN} 项` : `已复制 ${okN} 项`);
        } else if (okN === 0) {
          toast(`${cutting ? "移动" : "复制"}失败：${res.failed[0].error}`);
        } else {
          toast(
            `${cutting ? "移动" : "复制"} ${okN} 项，${failN} 项失败：${res.failed[0].error}`
          );
        }
      } catch (e) {
        toast(String(e));
      } finally {
        opRunning.current = false;
        setOpProgress(null);
      }
    },
    [clip, refreshAfterOp, toast]
  );

  const pasteActive = useCallback(() => {
    void pasteInto(split && activePane === "right" ? rightPath : currentPath);
  }, [pasteInto, split, activePane, rightPath, currentPath]);

  // 右键菜单的粘贴目标：文件夹自身，文件则其父目录，空白处则当前窗格目录
  const pasteRelativeTo = useCallback(
    (entry: Row | null) => {
      if (!entry) {
        pasteActive();
        return;
      }
      void pasteInto(entry.is_dir ? entry.path : parentPath(entry.path) ?? currentPath);
    },
    [pasteActive, pasteInto, currentPath]
  );

  /* ---------- 存储清理 ---------- */

  const runStorage = useCallback(async () => {
    setStorageStats(null);
    setStorageProgress(null);
    setStorageError(null);
    setStorageScanning(true);
    try {
      const stats = await storageAnalysis(storageRoot || currentPath, 0, 0);
      setStorageStats(stats);
    } catch (e) {
      setStorageError(String(e));
    } finally {
      setStorageScanning(false);
    }
  }, [storageRoot, currentPath]);

  const cancelStorage = useCallback(async () => {
    try {
      await cancelStorageAnalysis();
    } catch {
      /* ignore */
    }
    setStorageScanning(false);
  }, []);

  useEffect(() => {
    const un = listen<StorageProgress>("storage-progress", (e) => setStorageProgress(e.payload));
    return () => {
      un.then((f) => f());
    };
  }, []);

  useEffect(() => {
    const un = listen<FileOpProgress>("file-op-progress", (e) => {
      if (opRunning.current) setOpProgress(e.payload);
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  /* ---------- 右键菜单 ---------- */

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [contextMenu]);

  /* ---------- 路径编辑 ---------- */

  const startEditPath = useCallback(() => {
    setPathDraft(currentPath);
    setEditPath(true);
    requestAnimationFrame(() => {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    });
  }, [currentPath]);

  const commitPath = useCallback(() => {
    const v = pathDraft.trim();
    setEditPath(false);
    if (v) navigate(v);
  }, [pathDraft, navigate]);

  /* ---------- 键盘 ---------- */

  useEffect(() => {
    const handler = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      const mod = ev.ctrlKey || ev.metaKey;

      // Quick Look 打开时优先处理
      if (quickLook) {
        if (ev.key === "Escape" || ev.key === " ") {
          ev.preventDefault();
          setQuickLook(false);
          return;
        }
        if (ev.key === "Enter" && singleSelected) {
          ev.preventDefault();
          setQuickLook(false);
          void openItem(singleSelected);
          return;
        }
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key)) {
          ev.preventDefault();
          const idx = displayList.findIndex((x) => x.path === singleSelected?.path);
          if (idx >= 0) {
            const delta = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1;
            const nextIdx = Math.max(0, Math.min(displayList.length - 1, idx + delta));
            const next = displayList[nextIdx];
            setSelected([next.path]);
            setLastIndex(nextIdx);
          }
          return;
        }
        if (!mod) return;
      }

      if (mod && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (mod && ev.key.toLowerCase() === "l") {
        ev.preventDefault();
        startEditPath();
        return;
      }
      if (mod && ev.key.toLowerCase() === "t") {
        ev.preventDefault();
        addTab(currentPath || "C:\\");
        return;
      }
      if (mod && ev.key.toLowerCase() === "w") {
        ev.preventDefault();
        if (activeId != null) closeTab(activeId);
        return;
      }
      if (ev.altKey && ev.key === "ArrowLeft") {
        ev.preventDefault();
        goBack();
        return;
      }
      if (ev.altKey && ev.key === "ArrowRight") {
        ev.preventDefault();
        goForward();
        return;
      }
      if (typing) return;
      if (mod && ev.key.toLowerCase() === "c") {
        ev.preventDefault();
        copySelection(false);
        return;
      }
      if (mod && ev.key.toLowerCase() === "x") {
        ev.preventDefault();
        copySelection(true);
        return;
      }
      if (mod && ev.key.toLowerCase() === "v") {
        ev.preventDefault();
        pasteActive();
        return;
      }
      if (ev.key === " " && singleSelected && !isHistory) {
        ev.preventDefault();
        setQuickLook(true);
        return;
      }
      if (ev.key === "F5") {
        ev.preventDefault();
        refreshActive();
        return;
      }
      if (ev.key === "Backspace") {
        ev.preventDefault();
        goUpActive();
        return;
      }
      if (ev.key === "Escape") {
        setContextMenu(null);
        setSelected([]);
        setQuery("");
        return;
      }
      if (ev.key === "F2" && singleSelected) {
        ev.preventDefault();
        startRename(singleSelected);
        return;
      }
      if (ev.key === "Delete" && selected.length > 0) {
        ev.preventDefault();
        setConfirmDelete(selected);
        return;
      }
      if (ev.key === "Enter") {
        if (singleSelected) {
          ev.preventDefault();
          openItem(singleSelected);
        }
        return;
      }
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        if (!displayList.length) return;
        ev.preventDefault();
        const curIdx = singleSelected ? displayList.findIndex((e) => e.path === singleSelected.path) : -1;
        const next =
          ev.key === "ArrowDown"
            ? Math.min(displayList.length - 1, curIdx + 1)
            : Math.max(0, curIdx < 0 ? 0 : curIdx - 1);
        setSelected([displayList[next].path]);
        setLastIndex(next);
        const el = contentRef.current;
        if (el) {
          const top = next * rowH + 34;
          if (top < el.scrollTop + 34) el.scrollTop = top - 34;
          else if (top + rowH > el.scrollTop + el.clientHeight) el.scrollTop = top + rowH - el.clientHeight;
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    displayList, singleSelected, selected, currentPath, activeId, rowH,
    goBack, goForward, goUpActive, refreshActive, startEditPath, addTab, closeTab,
    startRename, openItem, quickLook, isHistory, copySelection, pasteActive,
  ]);

  /* ---------- 虚拟滚动 ---------- */

  // 同步滚动：按滚动比例映射到另一窗格
  const handleLeftScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    if (!split || !syncOn || scrollSyncLock.current) return;
    const r = rightContentRef.current;
    if (!r) return;
    const maxL = el.scrollHeight - el.clientHeight;
    const maxR = r.scrollHeight - r.clientHeight;
    if (maxL <= 0 || maxR <= 0) return;
    scrollSyncLock.current = true;
    r.scrollTop = Math.round((el.scrollTop / maxL) * maxR);
    window.setTimeout(() => {
      scrollSyncLock.current = false;
    }, 60);
  };

  const handleRightScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setRightScrollTop(el.scrollTop);
    if (!split || !syncOn || scrollSyncLock.current) return;
    const l = contentRef.current;
    if (!l) return;
    const maxR = el.scrollHeight - el.clientHeight;
    const maxL = l.scrollHeight - l.clientHeight;
    if (maxL <= 0 || maxR <= 0) return;
    scrollSyncLock.current = true;
    l.scrollTop = Math.round((el.scrollTop / maxR) * maxL);
    window.setTimeout(() => {
      scrollSyncLock.current = false;
    }, 60);
  };

  const visible = useMemo(() => {
    const total = displayList.length;
    const start = Math.max(0, Math.floor((scrollTop - 34) / rowH) - 10);
    const end = Math.min(total, start + Math.ceil(900 / rowH) + 24);
    return { total, start, end };
  }, [displayList.length, scrollTop, rowH]);

  /* ---------- 窗口控制 ---------- */

  const win = getCurrentWindow();
  const onMin = () => win.minimize();
  const onMax = () => win.toggleMaximize();
  const onClose = () => win.close();

  /* ---------- 派生显示 ---------- */

  const curDrive = drives.find((d) => currentPath.startsWith(d.letter));
  const crumbs = useMemo(() => {
    const s = segments(currentPath);
    return s.map((part, i) => ({
      label: part,
      path: i === 0 ? `${part}\\` : `${s.slice(0, i + 1).join("\\")}`,
    }));
  }, [currentPath]);

  const sortLabel = { name: "名称", type: "类型", size: "大小", mtime: "修改时间" }[sortKey];

  const selectedPaths = new Set(selected);
  const clipPaths = useMemo(() => new Set(clip?.paths ?? []), [clip]);
  const isCutRow = (path: string) => !!clip?.cut && clipPaths.has(path);

  return (
    <>
      <Icons />
      <div className="app">
        {/* 标题栏 */}
        <header className="titlebar" data-tauri-drag-region>
          <div className="brand" data-tauri-drag-region>
            <svg className="mark" viewBox="0 0 24 24" fill="none">
              <defs>
                <linearGradient id="gm" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#8B7CF0" />
                  <stop offset="1" stopColor="#5B4BD8" />
                </linearGradient>
              </defs>
              <path d="M2.5 7.6A2.2 2.2 0 0 1 4.7 5.4h4.4l2.2 2.4h7.9a2.2 2.2 0 0 1 2.2 2.2v9.6a2.2 2.2 0 0 1-2.2 2.2H4.7a2.2 2.2 0 0 1-2.2-2.2z" fill="url(#gm)" />
              <path d="M2.5 10.6h19" stroke="#fff" strokeOpacity=".55" strokeWidth="1.1" />
              <circle cx="17.2" cy="15.4" r="1.5" fill="#fff" fillOpacity=".9" />
            </svg>
            <span>filepilot</span>
            <span className="badge">BETA</span>
          </div>

          <div className="searchwrap">
            <div className="searchbox">
              <Icon id="i-search" size={14} />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.currentTarget.value);
                  setSearchResults(null);
                }}
                onKeyDown={(e) => {
                  if (showGlobal && globalHits && globalHits.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setGlobalActive((i) => Math.min(globalHits.length - 1, i + 1));
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setGlobalActive((i) => Math.max(0, i - 1));
                      return;
                    }
                    if (e.key === "Enter") {
                      e.preventDefault();
                      openGlobalHit(globalHits[globalActive]);
                      return;
                    }
                  }
                  if (e.key === "Enter" && e.shiftKey) {
                    e.preventDefault();
                    runRecursiveSearch();
                  }
                  if (e.key === "Escape") {
                    setShowGlobal(false);
                    setQuery("");
                    setSearchResults(null);
                  }
                }}
                placeholder="全局搜索文件…（Enter 打开，Shift+Enter 递归搜索当前目录）"
                spellCheck={false}
              />
              <span className="kbd">Ctrl K</span>
            </div>

            {showGlobal && globalHits && (
              <div className="gsearch">
                <div className="gsearch-head">
                  <span>
                    {globalHits.length} 个结果
                    {indexStatus.scanning ? " · 重建中…" : ""}
                  </span>
                  <span className="gs-idx">索引 {indexStatus.count.toLocaleString()} 条</span>
                  <button
                    className="gs-rebuild"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      rebuildIndex();
                    }}
                    title="重建全盘索引"
                  >
                    重建索引
                  </button>
                </div>
                {globalHits.map((h, i) => {
                  const kind = kindOf({ is_dir: h.is_dir, name: h.name_lower });
                  return (
                    <div
                      key={h.path}
                      className={`gs-item ${i === globalActive ? "on" : ""}`}
                      onMouseEnter={() => setGlobalActive(i)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        openGlobalHit(h);
                      }}
                      title={h.path}
                    >
                      <span className={`ico small ${h.is_dir ? "folder" : `t-${kind}`}`}>
                        <Icon id={iconOf(kind)} size={13} />
                      </span>
                      <div className="gs-main">
                        <div className="gs-name">{baseName(h.path)}</div>
                        <div className="gs-path">{h.path}</div>
                      </div>
                      <div className="gs-size">{h.is_dir ? "" : fmtSize(h.size_bytes)}</div>
                    </div>
                  );
                })}
                {globalHits.length === 0 && (
                  <div className="gs-empty">
                    {indexStatus.scanning
                      ? `索引构建中（已扫描 ${indexStatus.scanned.toLocaleString()} 个文件），稍后再试…`
                      : "没有匹配的文件"}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="win-actions">
            <button className="win-btn" title="最小化" onClick={onMin}>
              <Icon id="i-min" size={13} />
            </button>
            <button className="win-btn" title="最大化" onClick={onMax}>
              <Icon id="i-max" size={12} />
            </button>
            <button className="win-btn danger" title="关闭" onClick={onClose}>
              <Icon id="i-close" size={13} />
            </button>
          </div>
        </header>

        <div className="body">
          {/* 侧栏 */}
          <aside className="sidebar">
            <div className="side-scroll">
              <div className="side-group">
                <div className="side-label">快捷位置</div>
                {sidebarDirs.map((d) => (
                  <button
                    key={d.path}
                    className={`nav-item ${activePane !== "right" && currentPath === d.path ? "on" : ""}`}
                    onClick={() => sidebarNavigate(d.path)}
                  >
                    <Icon id={d.icon} size={15} />
                    <span>{d.label}</span>
                  </button>
                ))}
              </div>

              <div className="side-group">
                <div className="side-label">智能文件夹</div>
                <button className={`nav-item ${isRecent ? "on" : ""}`} onClick={() => openSmartTab("recent")}>
                  <Icon id="i-clock" size={15} />
                  <span>最近保存</span>
                </button>
                <button className={`nav-item ${isHistory ? "on" : ""}`} onClick={() => openSmartTab("history")}>
                  <Icon id="i-search" size={15} />
                  <span>最近搜索</span>
                </button>
              </div>

              <div className="side-group">
                <div className="side-label">驱动器</div>
                {drives.map((d) => {
                  const used = d.total - d.free;
                  const pct = d.total ? Math.round((used / d.total) * 100) : 0;
                  return (
                    <div
                      key={d.letter}
                      className={`drive ${activePane !== "right" && currentPath.startsWith(d.letter) ? "on" : ""}`}
                      onClick={() => sidebarNavigate(d.path)}
                    >
                      <div className="drive-top">
                        <Icon id="i-drive" size={14} />
                        <b>{d.label}</b>
                        <span className="dletter">{d.letter}</span>
                      </div>
                      <div className="meter">
                        <i style={{ width: `${pct}%` }} />
                      </div>
                      <div className="drive-meta">
                        已用 {fmtSize(used)} / {fmtSize(d.total)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="side-foot">
              <div className="theme-switch">
                <button className={theme === "dark" ? "on" : ""} title="深色" onClick={() => setTheme("dark")}>
                  <Icon id="i-moon" size={13} />
                </button>
                <button className={theme === "light" ? "on" : ""} title="浅色" onClick={() => setTheme("light")}>
                  <Icon id="i-sun" size={13} />
                </button>
              </div>
              <button className="nav-item" title="设置" onClick={() => setShowSettings(true)}>
                <Icon id="i-settings" size={15} />
                <span>设置</span>
              </button>
            </div>
          </aside>

          {/* 工作区 */}
          <main className="workspace">
            <div className="toolbar">
              <button className="icon-btn" title="后退 (Alt+←)" onClick={goBack} disabled={!activeTab || activeTab.histIndex === 0}>
                <Icon id="i-chevron-left" />
              </button>
              <button className="icon-btn" title="前进 (Alt+→)" onClick={goForward} disabled={!activeTab || activeTab.histIndex >= (activeTab?.history.length ?? 0) - 1}>
                <Icon id="i-chevron-right" />
              </button>
              <button
                className="icon-btn"
                title="上一级 (Backspace)"
                onClick={goUpActive}
                disabled={split && activePane === "right" ? !parentPath(rightPath) : !parentPath(currentPath)}
              >
                <Icon id="i-arrow-up" />
              </button>
              <button className="icon-btn" title="刷新 (F5)" onClick={refreshActive}>
                <Icon id="i-refresh" />
              </button>

              <div className="address">
                <Icon id="i-drive" size={14} className="lead" />
                {editPath ? (
                  <input
                    ref={pathInputRef}
                    value={pathDraft}
                    onChange={(e) => setPathDraft(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitPath();
                      if (e.key === "Escape") setEditPath(false);
                    }}
                    onBlur={() => setEditPath(false)}
                    spellCheck={false}
                  />
                ) : (
                  <div className="crumbs">
                    {isRecent || isHistory ? (
                      <span className="crumb last">
                        <Icon id={isRecent ? "i-clock" : "i-search"} size={12} />
                        <span>{isRecent ? "最近保存" : "最近搜索"}</span>
                      </span>
                    ) : (
                      crumbs.map((c, i) => (
                        <span key={c.path} style={{ display: "inline-flex", alignItems: "center" }}>
                          <button className={`crumb ${i === crumbs.length - 1 ? "last" : ""}`} onClick={() => navigate(c.path)} title={c.path}>
                            {i === 0 && <Icon id="i-drive" size={12} />}
                            <span>{c.label}</span>
                          </button>
                          {i < crumbs.length - 1 && <Icon id="i-chevron-right" size={12} className="csep" />}
                        </span>
                      ))
                    )}
                  </div>
                )}
                <button className="addr-edit" title="编辑路径 (Ctrl+L)" onClick={startEditPath} disabled={isRecent || isHistory}>
                  <Icon id="i-edit" size={13} />
                </button>
              </div>

              <div className="toolbar-right">
                <div className="seg">
                  <button className={view === "list" ? "on" : ""} title="列表视图" onClick={() => setView("list")}>
                    <Icon id="i-list" size={14} />
                  </button>
                  <button className={view === "grid" ? "on" : ""} title="网格视图" onClick={() => setView("grid")}>
                    <Icon id="i-grid" size={14} />
                  </button>
                </div>
                <button
                  className="btn ghost"
                  title="扫描并清理磁盘空间"
                  onClick={() => {
                    setShowStorage((s) => {
                      if (!s) runStorage();
                      return !s;
                    });
                  }}
                >
                  <Icon id="i-broom" size={14} />
                  存储清理
                </button>
                <button
                  className={`icon-btn ${split ? "on" : ""}`}
                  title="分屏浏览（双窗格）"
                  onClick={toggleSplit}
                >
                  <Icon id="i-split" />
                </button>
                <button
                  className={`icon-btn ${detailOpen ? "on" : ""}`}
                  title="显示/隐藏详情面板"
                  onClick={() => setDetailOpen((v) => !v)}
                >
                  <Icon id="i-panel" />
                </button>
              </div>
            </div>

            {/* 标签栏 */}
            <div className="tabbar">
              {tabs.map((t) => {
                const s = segments(t.path);
                const title =
                  t.kind === "recent" ? "最近保存" : t.kind === "history" ? "最近搜索" : s.length ? s[s.length - 1] : t.path;
                return (
                  <div
                    key={t.id}
                    className={`tab ${t.id === activeId ? "on" : ""}`}
                    title={t.kind === "dir" ? t.path : title}
                    onClick={() => {
                      setActiveId(t.id);
                      setSelected([]);
                      setQuery("");
                      setSearchResults(null);
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        closeTab(t.id);
                      }
                    }}
                  >
                    <Icon id={t.kind === "recent" ? "i-clock" : t.kind === "history" ? "i-search" : "i-folder"} size={13} className="t-ic" />
                    <span className="t-name">{title}</span>
                    <button
                      className="t-x"
                      title="关闭标签"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(t.id);
                      }}
                    >
                      <Icon id="i-close" size={11} />
                    </button>
                  </div>
                );
              })}
              <button className="icon-btn tab-new" title="新标签 (Ctrl+T)" onClick={() => addTab(currentPath || (sidebarDirs[0]?.path ?? "C:\\"))}>
                <Icon id="i-plus" />
              </button>
              <span className="tab-count">{tabs.length} 个标签</span>
            </div>

            {/* 内容区 */}
            <div className={`panes ${split ? "split" : ""}`}>
              <div
                className={`pane ${split && activePane === "left" ? "active" : ""}`}
                onMouseDownCapture={() => setActivePane("left")}
              >
                <div
                  className="content"
                  ref={contentRef}
                  onScroll={handleLeftScroll}
                  onClick={(e) => {
                    const target = e.target as HTMLElement;
                    if (target === contentRef.current || target.classList.contains("list-inner") || target.classList.contains("grid-view")) {
                      setSelected([]);
                    }
                  }}
                  onContextMenu={(e) => {
                    const t = e.target as HTMLElement;
                    if (
                      t === contentRef.current ||
                      t.classList.contains("list-inner") ||
                      t.classList.contains("grid-view")
                    ) {
                      e.preventDefault();
                      setContextMenu({ x: e.clientX, y: e.clientY, entry: null });
                    }
                  }}
                >
              {view === "list" && (
                <div className="list-head">
                  {(
                    [
                      ["name", "名称"],
                      ["type", "类型"],
                      ["size", "大小"],
                      ["mtime", "修改时间"],
                    ] as [SortKey, string][]
                  ).map(([key, label]) => (
                    <div key={key} className={`th ${sortKey === key ? "on" : ""}`} onClick={() => toggleSort(key)}>
                      <span className="th-lbl">{label}</span>
                      {sortKey === key && (
                        <Icon id="i-arrow-up" size={11} className={`th-arr ${sortDir === -1 ? "desc" : ""}`} />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {displayList.length === 0 && !loading ? (
                <div className="empty">
                  <div className="e-ico">
                    <Icon id="i-inbox" size={28} />
                  </div>
                  <div className="e-title">{query ? "没有匹配的项目" : "这里还没有内容"}</div>
                  <div className="e-desc">
                    {query ? `未找到与「${query}」相关的文件或文件夹。` : "当前目录为空，或该路径无法访问。"}
                  </div>
                </div>
              ) : view === "list" ? (
                <div className="list-inner" style={{ height: visible.total * rowH, position: "relative" }}>
                  {displayList.slice(visible.start, visible.end).map((entry, i) => {
                    const idx = visible.start + i;
                    const isSel = selectedPaths.has(entry.path);
                    const kind = kindOf(entry);
                    const isRenaming = renamingPath === entry.path;
                    return (
                      <div
                        key={entry.path}
                        className={`row ${isSel ? "on" : ""} ${isCutRow(entry.path) ? "cut" : ""}`}
                        style={{ position: "absolute", left: 0, right: 0, top: idx * rowH, height: rowH }}
                        title={isHistory ? `搜索：${entry.name}` : entry.path}
                        onClick={(e) => handleRowClick(entry, idx, e)}
                        onDoubleClick={() => openItem(entry)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          if (isHistory) return;
                          if (!selectedPaths.has(entry.path)) {
                            setSelected([entry.path]);
                            setLastIndex(idx);
                          }
                          setContextMenu({ x: e.clientX, y: e.clientY, entry });
                        }}
                      >
                        <div className="c-name">
                          <span className={`ico ${isHistory ? "t-code" : kind === "folder" ? "folder" : `t-${kind}`}`}>
                            <Icon id={isHistory ? "i-search" : iconOf(kind)} size={15} />
                          </span>
                          {isRenaming ? (
                            <input
                              className="rename-input"
                              autoFocus
                              value={renameDraft}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setRenameDraft(e.currentTarget.value)}
                              onBlur={commitRename}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") commitRename();
                                if (e.key === "Escape") setRenamingPath(null);
                              }}
                            />
                          ) : (
                            <span className="nm">{entry.name}</span>
                          )}
                        </div>
                        <div className="c-type">{isHistory ? "搜索历史" : typeLabel(entry)}</div>
                        <div className="c-size">{isHistory || entry.is_dir ? "—" : fmtSize(entry.size_bytes)}</div>
                        <div className="c-time">{fmtTime(entry.mtime)}</div>
                      </div>
                    );
                  })}
                  {loading && <div className="loading-bar">加载中…</div>}
                </div>
              ) : (
                <div className="grid-view">
                  {displayList.map((entry, idx) => {
                    const kind = kindOf(entry);
                    const isSel = selectedPaths.has(entry.path);
                    return (
                      <div
                        key={entry.path}
                        className={`card ${isSel ? "on" : ""} ${isCutRow(entry.path) ? "cut" : ""}`}
                        title={isHistory ? `搜索：${entry.name}` : entry.path}
                        onClick={(e) => handleRowClick(entry, idx, e)}
                        onDoubleClick={() => openItem(entry)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          if (isHistory) return;
                          if (!selectedPaths.has(entry.path)) {
                            setSelected([entry.path]);
                            setLastIndex(idx);
                          }
                          setContextMenu({ x: e.clientX, y: e.clientY, entry });
                        }}
                      >
                        <span className={`ico ${isHistory ? "t-code" : kind === "folder" ? "folder" : `t-${kind}`}`}>
                          <Icon id={isHistory ? "i-search" : iconOf(kind)} size={23} />
                        </span>
                        <div className="card-name">{entry.name}</div>
                        <div className="card-meta">
                          {isHistory ? "搜索历史" : entry.is_dir ? "文件夹" : fmtSize(entry.size_bytes)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
                </div>
              </div>

              {split && (
                <div
                  className={`pane right-pane ${activePane === "right" ? "active" : ""}`}
                  onMouseDownCapture={() => setActivePane("right")}
                >
                  <div className="pane-head">
                    <Icon id="i-split" size={13} className="pane-ic" />
                    <button
                      className="icon-btn"
                      title="上一级"
                      disabled={!parentPath(rightPath)}
                      onClick={() => {
                        const p = parentPath(rightPath);
                        if (p) navigateRight(p);
                      }}
                    >
                      <Icon id="i-arrow-up" size={14} />
                    </button>
                    <input
                      className="pane-path"
                      value={rightDraft}
                      onChange={(e) => setRightDraft(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") navigateRight(rightDraft.trim());
                        if (e.key === "Escape") setRightDraft(rightPath);
                      }}
                      onBlur={() => {
                        if (rightDraft.trim() && rightDraft.trim() !== rightPath) navigateRight(rightDraft.trim());
                      }}
                      placeholder="输入路径，Enter 跳转"
                      spellCheck={false}
                    />
                    <button
                      className={`btn ghost sync-btn ${syncOn ? "on" : ""}`}
                      title={syncOn ? "关闭同步浏览" : "开启同步浏览（相对路径镜像）"}
                      onClick={toggleSync}
                    >
                      <Icon id="i-split" size={13} />
                      {syncOn ? "同步中" : "同步"}
                    </button>
                    <button className="icon-btn" title="关闭分屏" onClick={toggleSplit}>
                      <Icon id="i-close" size={14} />
                    </button>
                  </div>

                  {syncOn && syncRoots && (
                    <div className="pane-sync" title={`${syncRoots.left} ↔ ${syncRoots.right}`}>
                      镜像 {baseName(syncRoots.left)} ↔ {baseName(syncRoots.right)}
                    </div>
                  )}

                  {view === "list" && (
                    <div className="list-head">
                      {(
                        [
                          ["name", "名称"],
                          ["type", "类型"],
                          ["size", "大小"],
                          ["mtime", "修改时间"],
                        ] as [SortKey, string][]
                      ).map(([key, label]) => (
                        <div key={key} className={`th ${sortKey === key ? "on" : ""}`} onClick={() => toggleSort(key)}>
                          <span className="th-lbl">{label}</span>
                          {sortKey === key && (
                            <Icon id="i-arrow-up" size={11} className={`th-arr ${sortDir === -1 ? "desc" : ""}`} />
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  <div
                    className="content"
                    ref={rightContentRef}
                    onScroll={handleRightScroll}
                    onClick={(e) => {
                      const t = e.target as HTMLElement;
                      if (t === rightContentRef.current || t.classList.contains("list-inner") || t.classList.contains("grid-view")) {
                        setRightSelected([]);
                      }
                    }}
                    onContextMenu={(e) => {
                      const t = e.target as HTMLElement;
                      if (
                        t === rightContentRef.current ||
                        t.classList.contains("list-inner") ||
                        t.classList.contains("grid-view")
                      ) {
                        e.preventDefault();
                        setActivePane("right");
                        setContextMenu({ x: e.clientX, y: e.clientY, entry: null });
                      }
                    }}
                  >
                    {rightDisplay.length === 0 && !rightLoading ? (
                      <div className="empty">
                        <div className="e-ico">
                          <Icon id="i-inbox" size={28} />
                        </div>
                        <div className="e-title">{rightPath ? "目录为空或无法访问" : "未选择目录"}</div>
                        <div className="e-desc">{rightPath || "在上方输入路径"}</div>
                      </div>
                    ) : view === "list" ? (
                      <div className="list-inner" style={{ height: rightVisible.total * rowH, position: "relative" }}>
                        {rightDisplay.slice(rightVisible.start, rightVisible.end).map((entry, i) => {
                          const idx = rightVisible.start + i;
                          const isSel = rightSelected.includes(entry.path);
                          const kind = kindOf(entry);
                          return (
                            <div
                              key={entry.path}
                              className={`row ${isSel ? "on" : ""} ${isCutRow(entry.path) ? "cut" : ""}`}
                              style={{ position: "absolute", left: 0, right: 0, top: idx * rowH, height: rowH }}
                              title={entry.path}
                              onClick={() => setRightSelected([entry.path])}
                              onDoubleClick={() => openRightItem(entry)}
                            >
                              <div className="c-name">
                                <span className={`ico ${kind === "folder" ? "folder" : `t-${kind}`}`}>
                                  <Icon id={iconOf(kind)} size={15} />
                                </span>
                                <span className="nm">{entry.name}</span>
                              </div>
                              <div className="c-type">{typeLabel(entry)}</div>
                              <div className="c-size">{entry.is_dir ? "—" : fmtSize(entry.size_bytes)}</div>
                              <div className="c-time">{fmtTime(entry.mtime)}</div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="grid-view">
                        {rightDisplay.map((entry) => {
                          const kind = kindOf(entry);
                          const isSel = rightSelected.includes(entry.path);
                          return (
                            <div
                              key={entry.path}
                              className={`card ${isSel ? "on" : ""} ${isCutRow(entry.path) ? "cut" : ""}`}
                              title={entry.path}
                              onClick={() => setRightSelected([entry.path])}
                              onDoubleClick={() => openRightItem(entry)}
                            >
                              <span className={`ico ${kind === "folder" ? "folder" : `t-${kind}`}`}>
                                <Icon id={iconOf(kind)} size={23} />
                              </span>
                              <div className="card-name">{entry.name}</div>
                              <div className="card-meta">
                                {entry.is_dir ? "文件夹" : fmtSize(entry.size_bytes)}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="pane-foot">
                    <span>{rightDisplay.length} 项</span>
                    <span className="grow" />
                    <span>{syncOn ? "同步中" : "独立浏览"}</span>
                  </div>
                </div>
              )}
            </div>
          </main>

          {/* 详情面板 */}
          {detailOpen && (
            <aside className="detail">
              <div className="detail-head">
                <span>详细信息</span>
                <button className="icon-btn" title="关闭" onClick={() => setDetailOpen(false)}>
                  <Icon id="i-close" size={13} />
                </button>
              </div>

              {singleSelected ? (
                <>
                  <div className="preview">
                    <div className={`ico ${singleSelected.is_dir ? "folder" : `t-${kindOf(singleSelected)}`}`}>
                      {preview?.kind === "image" ? (
                        <img src={preview.content} alt={singleSelected.name} />
                      ) : (
                        <Icon id={iconOf(kindOf(singleSelected))} size={31} />
                      )}
                    </div>
                    <div className="p-name">{singleSelected.name}</div>
                    <div className="p-type">{typeLabel(singleSelected)}</div>
                  </div>
                  <div className="kv">
                    <div className="kv-row"><div className="kv-k">大小</div><div className="kv-v">{singleSelected.is_dir ? "—" : `${fmtSize(singleSelected.size_bytes)}（${singleSelected.size_bytes.toLocaleString()} 字节）`}</div></div>
                    <div className="kv-row"><div className="kv-k">修改</div><div className="kv-v">{fmtTime(singleSelected.mtime) || "—"}</div></div>
                    <div className="kv-row"><div className="kv-k">位置</div><div className="kv-v">{currentPath}</div></div>
                    <div className="kv-row"><div className="kv-k">完整路径</div><div className="kv-v">{singleSelected.path}</div></div>
                  </div>
                </>
              ) : selectedEntries.length > 1 ? (
                <>
                  <div className="preview">
                    <div className="ico">
                      <Icon id="i-grid" size={31} />
                    </div>
                    <div className="p-name">已选择 {selectedEntries.length} 个项目</div>
                    <div className="p-type">批量操作</div>
                  </div>
                  <div className="kv">
                    <div className="kv-row"><div className="kv-k">数量</div><div className="kv-v">{selectedEntries.length} 项</div></div>
                    <div className="kv-row"><div className="kv-k">总大小</div><div className="kv-v">{fmtSize(selectedEntries.reduce((s, e) => s + e.size_bytes, 0))}</div></div>
                    <div className="kv-row"><div className="kv-k">位置</div><div className="kv-v">{currentPath}</div></div>
                  </div>
                </>
              ) : (
                <>
                  <div className="preview">
                    <div className="ico folder">
                      <Icon id="i-folder" size={31} />
                    </div>
                    <div className="p-name">
                      {isRecent ? "最近保存" : isHistory ? "最近搜索" : segments(currentPath).pop() || currentPath}
                    </div>
                    <div className="p-type">
                      {isRecent || isHistory ? "智能文件夹" : segments(currentPath).length <= 1 ? "本地磁盘" : "文件夹"}
                    </div>
                  </div>
                  <div className="kv">
                    <div className="kv-row"><div className="kv-k">位置</div><div className="kv-v">{isRecent ? "全局索引 · 最近保存" : isHistory ? "搜索历史" : currentPath}</div></div>
                    <div className="kv-row"><div className="kv-k">项目</div><div className="kv-v">{displayList.length} 项</div></div>
                    <div className="kv-row"><div className="kv-k">文件夹</div><div className="kv-v">{displayList.filter((e) => e.is_dir).length} 个</div></div>
                    <div className="kv-row"><div className="kv-k">文件</div><div className="kv-v">{displayList.filter((e) => !e.is_dir).length} 个</div></div>
                    <div className="kv-row"><div className="kv-k">排序</div><div className="kv-v">{sortLabel} · {sortDir === 1 ? "升序" : "降序"}</div></div>
                    <div className="kv-row"><div className="kv-k">视图</div><div className="kv-v">{view === "list" ? "列表" : "网格"}</div></div>
                  </div>
                </>
              )}

              <div className="detail-tip">
                Enter 打开 · F2 重命名 · Del 删除 · Ctrl+C/X/V 复制/剪切/粘贴 · 空格 快速预览 · Esc 关闭预览
              </div>
              <div className="detail-foot">
                <button className="btn primary" onClick={openSelected} disabled={!singleSelected}>
                  <Icon id="i-external" size={14} />
                  打开
                </button>
                <button className="btn" onClick={copyPath}>
                  <Icon id="i-copy" size={14} />
                  复制路径
                </button>
              </div>
            </aside>
          )}
        </div>

        {/* 状态栏 */}
        <div className="statusbar">
          <span className="path-chip" title={currentPath}>
            {isRecent ? "最近保存" : isHistory ? "最近搜索" : currentPath}
          </span>
          <span className="sep" />
          <span><b>{displayList.length}</b> 项</span>
          <span className="sep" />
          <span>{selected.length ? `已选择 ${selected.length} 项` : "未选择"}</span>
          {clip && (
            <>
              <span className="sep" />
              <span className="clip-chip" title={clip.paths.join("\n")}>
                {clip.cut ? "剪切" : "复制"} {clip.paths.length} 项
              </span>
            </>
          )}
          <span className="grow" />
          <span>按{sortLabel} {sortDir === 1 ? "↑" : "↓"}</span>
          <span className="sep" />
          <span>可用 {curDrive ? fmtSize(curDrive.free) : "—"}</span>
          <span className="sep" />
          <span className="dens">
            紧凑
            <input
              type="range"
              min={1}
              max={3}
              step={1}
              value={density}
              onChange={(e) => setDensity(Number(e.currentTarget.value))}
            />
            宽松
          </span>
        </div>
      </div>

      {/* 右键菜单 */}
      {contextMenu && (
        <div
          className="ctx show"
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 230), top: Math.min(contextMenu.y, window.innerHeight - 360) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="ctx-title">
            {contextMenu.entry ? contextMenu.entry.name : baseName(currentPath) || currentPath}
          </div>

          {clip && (
            <div className="ctx-item" onClick={() => { pasteRelativeTo(contextMenu.entry); setContextMenu(null); }}>
              <Icon id="i-paste" size={14} />
              粘贴{contextMenu.entry?.is_dir ? `到「${contextMenu.entry.name}」` : "到此文件夹"}
              <span className="shortcut">Ctrl+V</span>
            </div>
          )}

          {!contextMenu.entry && (
            <div className="ctx-item" onClick={() => { refreshActive(); setContextMenu(null); }}>
              <Icon id="i-refresh" size={14} />
              刷新
              <span className="shortcut">F5</span>
            </div>
          )}

          {contextMenu.entry && (
            <>
              <div className="ctx-item" onClick={() => { openItem(contextMenu.entry!); setContextMenu(null); }}>
                <Icon id="i-external" size={14} />
                打开
                <span className="shortcut">Enter</span>
              </div>
              {contextMenu.entry.is_dir && (
                <div className="ctx-item" onClick={() => { addTab(contextMenu.entry!.path); setContextMenu(null); }}>
                  <Icon id="i-folder" size={14} />
                  在新标签页打开
                </div>
              )}
              <div className="ctx-sep" />
              <div className="ctx-item" onClick={() => { copySelection(false); setContextMenu(null); }}>
                <Icon id="i-copy" size={14} />
                复制
                <span className="shortcut">Ctrl+C</span>
              </div>
              <div className="ctx-item" onClick={() => { copySelection(true); setContextMenu(null); }}>
                <Icon id="i-cut" size={14} />
                剪切
                <span className="shortcut">Ctrl+X</span>
              </div>
              <div className="ctx-item" onClick={() => { void copyPath(); setContextMenu(null); }}>
                <Icon id="i-copy" size={14} />
                复制路径
              </div>
              <div className="ctx-item" onClick={() => { startRename(contextMenu.entry!); setContextMenu(null); }}>
                <Icon id="i-edit" size={14} />
                重命名
                <span className="shortcut">F2</span>
              </div>
              <div className="ctx-item" onClick={() => { setDetailOpen(true); setContextMenu(null); }}>
                <Icon id="i-info" size={14} />
                属性
                <span className="shortcut">Alt+Enter</span>
              </div>
              <div className="ctx-sep" />
              <div className="ctx-item danger" onClick={() => { setConfirmDelete([contextMenu.entry!.path]); setContextMenu(null); }}>
                <Icon id="i-trash" size={14} />
                删除
                <span className="shortcut">Del</span>
              </div>
            </>
          )}
        </div>
      )}

      {/* 删除确认 */}
      {confirmDelete && (
        <div className="modal-mask">
          <div className="modal">
            <div className="modal-title">删除确认</div>
            <div className="modal-body">
              将 {confirmDelete.length} 个项目移入回收站？
              <div className="modal-sub">
                {confirmDelete.length === 1 ? confirmDelete[0] : confirmDelete.slice(0, 3).join("\n")}
                {confirmDelete.length > 3 ? `\n… 等 ${confirmDelete.length} 项` : ""}
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => setConfirmDelete(null)}>取消</button>
              <button className="danger" onClick={doDelete}>删除</button>
            </div>
          </div>
        </div>
      )}

      {/* 设置 */}
      {showSettings && (
        <div className="modal-mask">
          <div className="modal settings-modal">
            <div className="modal-title">设置</div>
            <label className="set-row">
              <span>「最近保存」显示条数</span>
              <input
                type="number"
                min={1}
                max={50}
                value={settings.recentCount}
                onChange={(e) => setSettings((s) => ({ ...s, recentCount: Number(e.currentTarget.value) || 1 }))}
              />
            </label>
            <label className="set-row">
              <span>「最近搜索」显示条数</span>
              <input
                type="number"
                min={1}
                max={50}
                value={settings.historyCount}
                onChange={(e) => setSettings((s) => ({ ...s, historyCount: Number(e.currentTarget.value) || 1 }))}
              />
            </label>
            <div className="set-row">
              <span>搜索历史（{searchHistory.length} 条）</span>
              <button
                className="btn"
                onClick={() => {
                  setSearchHistory([]);
                  localStorage.setItem("fp-search-history", "[]");
                  toast("已清空搜索历史");
                }}
              >
                清空
              </button>
            </div>
            <div className="modal-actions">
              <button onClick={() => setShowSettings(false)}>完成</button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Look 预览 */}
      {quickLook && singleSelected && !isHistory && (
        <QuickLook entry={singleSelected} onClose={() => setQuickLook(false)} />
      )}

      {/* 存储清理面板 */}
      {showStorage && (
        <div className="storage-panel">
          <div className="storage-header">
            <h3>存储清理</h3>
            <button onClick={() => setShowStorage(false)}>
              <Icon id="i-close" size={14} />
            </button>
          </div>
          <div className="storage-controls">
            <label>
              根目录
              <input
                value={storageRoot}
                onChange={(e) => setStorageRoot(e.currentTarget.value)}
                placeholder={currentPath}
              />
            </label>
            <button onClick={runStorage}>重新扫描</button>
          </div>
          <p className="storage-hint">按大小排序，同时显示多久没动过。只读分析，删除前请自行确认。</p>
          <div className="storage-list">
            {storageScanning && (
              <div className="storage-progress">
                <div className="storage-progress-line">
                  扫描中{storageProgress ? ` ${storageProgress.scanned}/${storageProgress.total}` : "…"}
                </div>
                {storageProgress && (
                  <div className="storage-current" title={storageProgress.current}>
                    {storageProgress.current}
                  </div>
                )}
                <button className="cancel-btn" onClick={cancelStorage}>取消扫描</button>
              </div>
            )}
            {storageError && <div className="loading">{storageError}</div>}
            {storageStats?.map((s) => (
              <div key={s.path} className="storage-row">
                <div className="storage-info">
                  <div className="storage-name">{segments(s.path).pop()}</div>
                  <div className="storage-path">{s.path}</div>
                </div>
                <div className="storage-meta">
                  <div className="storage-size">{fmtSize(s.size_bytes)}</div>
                  <div className={`storage-age ${s.last_modified_days_ago >= 180 ? "stale" : ""}`}>
                    {s.last_modified_days_ago >= 365
                      ? `${Math.floor(s.last_modified_days_ago / 365)} 年`
                      : `${s.last_modified_days_ago} 天`}
                    未动
                  </div>
                </div>
              </div>
            ))}
            {storageStats && storageStats.length === 0 && <div className="loading">没有符合条件的文件夹</div>}
            {!storageStats && !storageScanning && !storageError && <div className="loading">点击「重新扫描」开始分析</div>}
          </div>
        </div>
      )}

      {/* 复制/移动进度 */}
      {opProgress && (
        <div className="op-progress">
          <Icon id={opProgress.kind === "move" ? "i-cut" : "i-copy"} size={14} />
          <div className="op-main">
            <div className="op-line">
              {opProgress.kind === "move" ? "正在移动" : "正在复制"} · 已处理{" "}
              {opProgress.done.toLocaleString()} 个文件
            </div>
            <div className="op-current" title={opProgress.current}>
              {opProgress.current}
            </div>
          </div>
        </div>
      )}

      {/* toast */}
      <div className={`toast ${toastMsg ? "show" : ""}`}>{toastMsg}</div>
    </>
  );
}

export default App;
