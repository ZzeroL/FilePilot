import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { previewFile, type Preview } from "../lib/commands";
import { renderMarkdown } from "../lib/markdown";
import { Icon } from "./Icons";

export interface QuickLookEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  mtime: number;
}

const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "bmp", "webp", "ico", "svg"];
const VIDEO_EXTS = ["mp4", "mov", "mkv", "avi", "webm", "wmv", "flv"];
const TEXT_EXTS = [
  "txt", "md", "json", "js", "ts", "tsx", "jsx", "css", "html", "xml", "yaml", "yml",
  "toml", "ini", "log", "bat", "cmd", "ps1", "py", "rs", "c", "h", "cpp", "hpp", "java",
  "go", "sql", "csv", "sh", "env", "gitignore",
];

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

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
  if (!secs) return "—";
  const d = new Date(secs * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

type Kind = "dir" | "image" | "video" | "pdf" | "md" | "text" | "other";

function detect(entry: QuickLookEntry): Kind {
  if (entry.is_dir) return "dir";
  const e = extOf(entry.name);
  if (IMAGE_EXTS.includes(e)) return "image";
  if (VIDEO_EXTS.includes(e)) return "video";
  if (e === "pdf") return "pdf";
  if (e === "md" || e === "markdown") return "md";
  if (TEXT_EXTS.includes(e)) return "text";
  return "other";
}

const KIND_LABEL: Record<Kind, string> = {
  dir: "文件夹",
  image: "图片",
  video: "视频",
  pdf: "PDF 文档",
  md: "Markdown 文档",
  text: "文本文件",
  other: "文件",
};

export function QuickLook({ entry, onClose }: { entry: QuickLookEntry; onClose: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const kind = detect(entry);

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (kind !== "image" && kind !== "text" && kind !== "md" && kind !== "pdf") return;
    let cancelled = false;
    setLoading(true);
    previewFile(entry.path)
      .then((p) => {
        if (cancelled) return;
        if (p.kind === "none") {
          setPreview(null);
          if (p.content) setError(p.content);
        } else {
          setPreview(p);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entry.path, kind]);

  // PDF：base64 -> Blob URL（比 asset 协议 iframe 兼容性更好）
  useEffect(() => {
    if (preview?.kind !== "pdf") {
      setPdfUrl(null);
      return;
    }
    try {
      const bin = atob(preview.content);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([arr], { type: "application/pdf" }));
      setPdfUrl(url);
      return () => URL.revokeObjectURL(url);
    } catch {
      setPdfUrl(null);
    }
  }, [preview]);

  const assetUrl = kind === "video" ? convertFileSrc(entry.path) : "";
  const textLines = preview?.kind === "text" ? preview.content.split("\n") : [];

  return (
    <div className="ql-mask" onMouseDown={onClose}>
      <div className="ql" onMouseDown={(e) => e.stopPropagation()}>
        <div className="ql-head">
          <div className="ql-title" title={entry.path}>{entry.name}</div>
          <div className="ql-sub">
            {KIND_LABEL[kind]} · {entry.is_dir ? "—" : fmtSize(entry.size_bytes)} · {fmtTime(entry.mtime)}
          </div>
          <span style={{ flex: 1 }} />
          <button className="icon-btn" title="关闭 (Esc)" onClick={onClose}>
            <Icon id="i-close" size={14} />
          </button>
        </div>

        <div className="ql-body">
          {kind === "image" && (
            loading ? (
              <div className="ql-empty">加载中…</div>
            ) : preview?.kind === "image" ? (
              <img className="ql-media" src={preview.content} alt={entry.name} />
            ) : (
              <div className="ql-empty">{error ?? "无法预览此图片"}</div>
            )
          )}

          {kind === "video" && (
            <video className="ql-media" src={assetUrl} controls autoPlay onError={() => setError("视频无法播放")} />
          )}

          {kind === "pdf" && (
            loading ? (
              <div className="ql-empty">加载中…</div>
            ) : pdfUrl ? (
              <iframe className="ql-frame" src={pdfUrl} title={entry.name} />
            ) : (
              <div className="ql-empty">{error ?? "无法预览此 PDF"}</div>
            )
          )}

          {kind === "md" && (
            loading ? (
              <div className="ql-empty">加载中…</div>
            ) : preview?.kind === "text" ? (
              <div
                className="ql-markdown"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(preview.content) }}
              />
            ) : (
              <div className="ql-empty">{error ?? "无法读取文件"}</div>
            )
          )}

          {kind === "text" && (
            loading ? (
              <div className="ql-empty">加载中…</div>
            ) : preview?.kind === "text" ? (
              textLines.length <= 3000 ? (
                <div className="ql-code">
                  {textLines.map((line, i) => (
                    <div className="ql-line-row" key={i}>
                      <span className="ln">{i + 1}</span>
                      {line || " "}
                    </div>
                  ))}
                </div>
              ) : (
                <pre className="ql-text">{preview.content}</pre>
              )
            ) : (
              <div className="ql-empty">{error ?? "无法读取文件"}</div>
            )
          )}

          {kind === "dir" && (
            <div className="ql-empty">
              <Icon id="i-folder" size={44} />
              <div>文件夹</div>
              <div className="ql-sub">{entry.path}</div>
            </div>
          )}

          {kind === "other" && (
            <div className="ql-empty">
              <Icon id="i-file" size={44} />
              <div>{KIND_LABEL[kind]}</div>
              <div className="ql-sub">{error ?? "此格式暂不支持预览"}</div>
              <div className="ql-sub">{entry.path}</div>
            </div>
          )}
        </div>

        <div className="ql-foot">
          <span>空格 关闭</span>
          <span>↑ ↓ 切换预览</span>
          <span>Enter 打开</span>
          <span className="grow" />
          <span>Quick Look</span>
        </div>
      </div>
    </div>
  );
}
