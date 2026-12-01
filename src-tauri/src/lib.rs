use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{OnceLock, RwLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

// ---------- 通用序列化结构 ----------

#[derive(Serialize, Deserialize, Clone)]
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
    pub path: String,
    pub size_bytes: u64,
    /// 修改时间(Unix 秒)
    pub mtime: u64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SearchHit {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub is_dir: bool,
    pub mtime: u64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct DirStat {
    pub path: String,
    pub size_bytes: u64,
    /// 距上次修改的天数
    pub last_modified_days_ago: u64,
}

fn day(ts: SystemTime) -> u64 {
    let dur = ts
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 用 86400 秒近似一天(足够用于"几天没动"展示)
    dur / 86_400
}

/// 判断路径大小写不敏感匹配(给搜索用)
fn name_match(name_lower: &str, keyword_lower: &str) -> bool {
    // 支持简单的多关键词 OR：空格分隔，任一命中即算
    keyword_lower.split_whitespace().all(|kw| name_lower.contains(kw))
}

// ---------- 命令：列目录 ----------

#[tauri::command]
fn list_dir(path: String, sort: Option<String>) -> Result<Vec<DirEntry>, String> {
    let p = Path::new(&path);
    let read = std::fs::read_dir(p).map_err(|e| format!("无法读取 {}: {}", p.display(), e))?;
    let mut entries: Vec<DirEntry> = Vec::new();

    for de in read {
        let de = match de {
            Ok(d) => d,
            Err(_) => continue,
        };
        let name = de.file_name().to_string_lossy().into_owned();
        if name == "." || name == ".." {
            continue;
        }

        let is_dir = de.file_type().is_ok_and(|ft| ft.is_dir());
        let mut size_bytes = 0u64;
        if !is_dir {
            match de.metadata() {
                Ok(m) => size_bytes = m.len(),
                Err(_) => {}
            }
        }

        let mtime = de
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .map(day)
            .unwrap_or(0)
            .saturating_mul(86_400);

        entries.push(DirEntry {
            name,
            is_dir,
            path: de.path().display().to_string(),
            size_bytes,
            mtime,
        });
    }

    // 默认：文件夹在前、名称不区分大小写排序；用户可传数值排序
    match sort.as_deref() {
        Some("name") => entries.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase())),
        Some("size") => entries.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes)),
        Some("mtime") => entries.sort_by(|a, b| b.mtime.cmp(&a.mtime)),
        _ => entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        }),
    }

    Ok(entries)
}

// ---------- 命令：递归搜索 ----------

#[tauri::command]
fn search_files(root: String, keyword: String, limit: Option<usize>) -> Vec<SearchHit> {
    let root = PathBuf::from(&root);
    let kw = keyword.to_lowercase();
    let limit = limit.unwrap_or(500);

    WalkDir::new(&root)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_lowercase();
            !name.eq(".") && !name.eq("..") && name_match(&name, &kw)
        })
        .take(limit)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let is_dir = e.file_type().is_dir();
            let size_bytes = if is_dir {
                0
            } else {
                e.metadata().map(|m| m.len()).unwrap_or(0)
            };
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .map(day)
                .unwrap_or(0)
                .saturating_mul(86_400);
            Some(SearchHit {
                name,
                path: e.path().display().to_string(),
                size_bytes,
                is_dir,
                mtime,
            })
        })
        .collect()
}

// ---------- 命令：存储分析 ----------

static STORAGE_CANCELLED: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone)]
struct StorageProgress {
    scanned: usize,
    total: usize,
    current: String,
}

/// 系统/回收站等目录不参与扫描
fn skip_dir(name: &str) -> bool {
    matches!(
        name,
        "Windows"
            | "$Recycle.Bin"
            | "System Volume Information"
            | "Recovery"
            | "$WinREAgent"
            | "Config.Msi"
            | "$SysReset"
    )
}

/// 扫描 root 的直接子目录，统计每个子目录的累计大小和最近修改时间。
/// 异步执行(spawn_blocking)，限制并行度为 4，带进度事件和取消支持。
#[tauri::command]
async fn storage_analysis(
    app: tauri::AppHandle,
    root: String,
    min_size_mb: Option<u64>,
    min_age_days: Option<u64>,
) -> Result<Vec<DirStat>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        storage_analysis_impl(app, root, min_size_mb, min_age_days)
    })
    .await
    .map_err(|e| format!("扫描任务异常: {}", e))?
}

#[tauri::command]
fn cancel_storage_analysis() {
    STORAGE_CANCELLED.store(true, Ordering::Relaxed);
}

fn storage_analysis_impl(
    app: tauri::AppHandle,
    root: String,
    min_size_mb: Option<u64>,
    min_age_days: Option<u64>,
) -> Result<Vec<DirStat>, String> {
    use tauri::Emitter;

    STORAGE_CANCELLED.store(false, Ordering::Relaxed);

    let root = PathBuf::from(&root);
    if !root.is_dir() {
        return Err(format!("根路径不是目录: {}", root.display()));
    }

    let mut children: Vec<PathBuf> = Vec::new();
    match std::fs::read_dir(&root) {
        Ok(rd) => {
            for de in rd.flatten() {
                let p = de.path();
                let name = de.file_name().to_string_lossy().into_owned();
                if p.is_dir() && !skip_dir(&name) {
                    children.push(p);
                }
            }
        }
        Err(e) => return Err(format!("读取失败: {}", e)),
    }

    let total = children.len();
    let scanned = AtomicUsize::new(0);

    // 限制并发为 4，避免把磁盘 IO 打满导致整个系统卡顿
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(4)
        .build()
        .map_err(|e| format!("线程池创建失败: {}", e))?;

    const MAX_DEPTH: usize = 12;
    const MAX_FILES_PER_DIR: usize = 200_000;

    let stats: Vec<DirStat> = pool.install(|| {
        children
            .par_iter()
            .filter_map(|dir| {
                if STORAGE_CANCELLED.load(Ordering::Relaxed) {
                    return None;
                }

                let mut size = 0u64;
                let mut newest = 0u64; // Unix 秒
                let mut files = 0usize;

                let walker = WalkDir::new(dir)
                    .max_depth(MAX_DEPTH)
                    .into_iter()
                    .filter_entry(|e| {
                        if e.depth() == 0 {
                            return true;
                        }
                        e.file_name()
                            .to_str()
                            .map(|n| !skip_dir(n))
                            .unwrap_or(true)
                    });

                for entry in walker.filter_map(Result::ok) {
                    // 每 256 个文件检查一次取消标志，控制开销
                    if files % 256 == 0 && STORAGE_CANCELLED.load(Ordering::Relaxed) {
                        break;
                    }
                    if let Ok(m) = entry.metadata() {
                        if entry.file_type().is_file() {
                            size += m.len();
                            files += 1;
                            if files >= MAX_FILES_PER_DIR {
                                break;
                            }
                        }
                        if let Ok(modified) = m.modified() {
                            let secs = modified
                                .duration_since(UNIX_EPOCH)
                                .map(|d| d.as_secs())
                                .unwrap_or(0);
                            newest = newest.max(secs);
                        }
                    }
                }

                let age_days = if newest == 0 {
                    u64::MAX
                } else {
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_secs().saturating_sub(newest) / 86_400)
                        .unwrap_or(0)
                };

                let done = scanned.fetch_add(1, Ordering::Relaxed) + 1;
                let _ = app.emit(
                    "storage-progress",
                    StorageProgress {
                        scanned: done,
                        total,
                        current: dir
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_else(|| dir.display().to_string()),
                    },
                );

                Some(DirStat {
                    path: dir.display().to_string(),
                    size_bytes: size,
                    last_modified_days_ago: age_days,
                })
            })
            .collect()
    });

    if STORAGE_CANCELLED.load(Ordering::Relaxed) {
        return Err("扫描已取消".into());
    }

    let min_size = min_size_mb.unwrap_or(0) * 1024 * 1024;
    let min_age = min_age_days.unwrap_or(0);

    let mut result: Vec<DirStat> = stats
        .into_iter()
        .filter(|s| s.size_bytes >= min_size && s.last_modified_days_ago >= min_age)
        .collect();
    result.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));

    Ok(result)
}

// ---------- 命令：删除 / 重命名 ----------

/// 删除到回收站(可恢复)，不做永久删除
#[tauri::command]
fn delete_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("路径不存在: {}", path));
    }
    trash::delete(&p).map_err(|e| format!("删除失败: {}", e))
}

/// 重命名(同目录内改文件名)，返回新路径
#[tauri::command]
fn rename_path(path: String, new_name: String) -> Result<String, String> {
    let name = new_name.trim();
    if name.is_empty() {
        return Err("名称不能为空".into());
    }
    if name.contains('\\') || name.contains('/') || name.contains(':') || name.contains('*')
        || name.contains('?') || name.contains('"') || name.contains('<') || name.contains('>')
        || name.contains('|')
    {
        return Err("名称包含非法字符".into());
    }

    let old = PathBuf::from(&path);
    let parent = old.parent().ok_or_else(|| "无法获取父目录".to_string())?;
    let new_path = parent.join(name);
    if new_path.exists() {
        return Err(format!("{} 已存在", name));
    }
    std::fs::rename(&old, &new_path).map_err(|e| format!("重命名失败: {}", e))?;
    Ok(new_path.display().to_string())
}

// ---------- 命令：复制 / 剪切（移动） ----------

#[derive(Serialize)]
struct OpFailure {
    source: String,
    error: String,
}

#[derive(Serialize)]
struct OpResult {
    /// 成功生成的目标路径
    ok: Vec<String>,
    failed: Vec<OpFailure>,
}

#[derive(Serialize, Clone)]
struct FileOpProgress {
    /// copy | move
    kind: String,
    /// 已处理的文件数
    done: u64,
    current: String,
}

struct ProgressCtx<'a> {
    app: &'a tauri::AppHandle,
    kind: &'a str,
    done: u64,
    last: Instant,
}

impl<'a> ProgressCtx<'a> {
    fn new(app: &'a tauri::AppHandle, kind: &'a str) -> Self {
        Self {
            app,
            kind,
            done: 0,
            last: Instant::now(),
        }
    }

    /// 每复制一个文件计数一次，节流上报到前端
    fn tick(&mut self, path: &Path) {
        self.done += 1;
        if self.last.elapsed().as_millis() >= 150 {
            self.last = Instant::now();
            let _ = tauri::Emitter::emit(
                self.app,
                "file-op-progress",
                FileOpProgress {
                    kind: self.kind.to_string(),
                    done: self.done,
                    current: path.display().to_string(),
                },
            );
        }
    }
}

/// 目标目录已有同名项时，生成「名称 - 副本.ext」式的唯一路径
fn unique_dest(dir: &Path, name: &str, is_dir: bool) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }

    let (stem, ext) = if is_dir {
        (name.to_string(), String::new())
    } else {
        match name.rfind('.') {
            Some(i) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
            _ => (name.to_string(), String::new()),
        }
    };

    let mut n = 1u32;
    loop {
        let cand = if n == 1 {
            dir.join(format!("{stem} - 副本{ext}"))
        } else {
            dir.join(format!("{stem} - 副本 ({n}){ext}"))
        };
        if !cand.exists() {
            return cand;
        }
        n += 1;
    }
}

fn norm_lower(p: &Path) -> String {
    // 尽量规范化（解析 .. 与符号链接），失败时退回原样字符串比较
    let abs = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    abs.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// candidate 是否等于 ancestor 或位于其下（用于阻止复制文件夹到自身）
fn is_same_or_child(candidate: &Path, ancestor: &Path) -> bool {
    let c = norm_lower(candidate);
    let a = norm_lower(ancestor);
    c == a || c.starts_with(&format!("{a}\\"))
}

/// 跨卷移动时 `rename` 会返回「不同设备」错误，需要走复制+删除
fn crosses_device(e: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        e.raw_os_error() == Some(17) // ERROR_NOT_SAME_DEVICE
    }
    #[cfg(not(windows))]
    {
        e.raw_os_error() == Some(18) // EXDEV
    }
}

fn copy_recursive(
    src: &Path,
    dst: &Path,
    depth: usize,
    ctx: &mut ProgressCtx,
) -> Result<(), String> {
    // 防御符号链接造成的环
    if depth > 128 {
        return Err("目录层级过深，已中止".into());
    }

    let meta = std::fs::metadata(src).map_err(|e| format!("读取 {} 失败: {}", src.display(), e))?;
    if meta.is_dir() {
        std::fs::create_dir_all(dst).map_err(|e| format!("创建 {} 失败: {}", dst.display(), e))?;
        let rd = std::fs::read_dir(src).map_err(|e| format!("读取 {} 失败: {}", src.display(), e))?;
        for de in rd {
            let de = de.map_err(|e| format!("读取目录项失败: {}", e))?;
            let name = de.file_name();
            copy_recursive(&src.join(&name), &dst.join(&name), depth + 1, ctx)?;
        }
        Ok(())
    } else {
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建 {} 失败: {}", parent.display(), e))?;
        }
        std::fs::copy(src, dst).map_err(|e| format!("复制 {} 失败: {}", src.display(), e))?;
        ctx.tick(src);
        Ok(())
    }
}

fn move_one(src: &Path, dst: &Path, ctx: &mut ProgressCtx) -> Result<(), String> {
    match std::fs::rename(src, dst) {
        Ok(()) => {
            ctx.done += 1;
            Ok(())
        }
        Err(e) if crosses_device(&e) => {
            // 跨盘：先完整复制，再删除源
            copy_recursive(src, dst, 0, ctx)?;
            let res = if src.is_dir() {
                std::fs::remove_dir_all(src)
            } else {
                std::fs::remove_file(src)
            };
            res.map_err(|e| format!("已复制但删除源失败 {}: {}", src.display(), e))
        }
        Err(e) => Err(format!("移动失败: {}", e)),
    }
}

fn copy_paths_impl(
    app: tauri::AppHandle,
    sources: Vec<String>,
    dest_dir: String,
    cut: bool,
) -> Result<OpResult, String> {
    if sources.is_empty() {
        return Err("没有要操作的项目".into());
    }
    let dest_root = PathBuf::from(&dest_dir);
    if !dest_root.is_dir() {
        return Err(format!("目标不是文件夹: {}", dest_dir));
    }

    let kind = if cut { "move" } else { "copy" };
    let mut ctx = ProgressCtx::new(&app, kind);
    let mut ok: Vec<String> = Vec::new();
    let mut failed: Vec<OpFailure> = Vec::new();

    for s in &sources {
        let src = PathBuf::from(s);
        if !src.exists() {
            failed.push(OpFailure {
                source: s.clone(),
                error: "路径不存在".into(),
            });
            continue;
        }

        let name = match src.file_name() {
            Some(n) => n.to_string_lossy().into_owned(),
            None => {
                failed.push(OpFailure {
                    source: s.clone(),
                    error: "不能操作磁盘根目录".into(),
                });
                continue;
            }
        };

        let is_dir = src.is_dir();
        if is_dir && is_same_or_child(&dest_root, &src) {
            failed.push(OpFailure {
                source: s.clone(),
                error: "不能复制或移动到自身或其子目录".into(),
            });
            continue;
        }

        // 剪切到原目录：无需移动，直接视为成功（与资源管理器一致）
        if cut {
            if let Some(parent) = src.parent() {
                if norm_lower(parent) == norm_lower(&dest_root) {
                    ok.push(src.display().to_string());
                    continue;
                }
            }
        }

        let target = unique_dest(&dest_root, &name, is_dir);
        let res = if cut {
            move_one(&src, &target, &mut ctx)
        } else {
            copy_recursive(&src, &target, 0, &mut ctx)
        };

        match res {
            Ok(()) => ok.push(target.display().to_string()),
            Err(e) => failed.push(OpFailure {
                source: s.clone(),
                error: e,
            }),
        }
    }

    Ok(OpResult { ok, failed })
}

/// 把 sources 复制（cut=false）或移动（cut=true）到 dest_dir。
/// 同名冲突自动生成「副本」名称；文件夹禁止复制到自身子目录。
#[tauri::command]
async fn copy_paths(
    app: tauri::AppHandle,
    sources: Vec<String>,
    dest_dir: String,
    cut: bool,
) -> Result<OpResult, String> {
    tauri::async_runtime::spawn_blocking(move || copy_paths_impl(app, sources, dest_dir, cut))
        .await
        .map_err(|e| format!("操作任务异常: {}", e))?
}

// ---------- 命令：文件预览 ----------

#[derive(Serialize)]
pub struct Preview {
    /// image | text | none
    pub kind: String,
    /// 图片为 base64 data URL，文本为文件开头内容
    pub content: String,
}

fn ext_lower(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

#[tauri::command]
fn preview_file(path: String) -> Result<Preview, String> {
    use base64::Engine;

    const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "bmp", "webp", "ico"];
    const TEXT_EXTS: &[&str] = &[
        "txt", "md", "json", "js", "ts", "tsx", "jsx", "css", "html", "xml", "yaml", "yml",
        "toml", "ini", "log", "bat", "cmd", "ps1", "py", "rs", "c", "h", "cpp", "hpp", "java",
        "go", "sql", "csv", "sh", "env", "gitignore",
    ];

    let p = PathBuf::from(&path);
    let ext = ext_lower(&p);

    if IMAGE_EXTS.contains(&ext.as_str()) {
        let meta = std::fs::metadata(&p).map_err(|e| format!("读取失败: {}", e))?;
        if meta.len() > 20 * 1024 * 1024 {
            return Ok(Preview { kind: "none".into(), content: "图片过大，不预览".into() });
        }
        let bytes = std::fs::read(&p).map_err(|e| format!("读取失败: {}", e))?;
        let mime = match ext.as_str() {
            "png" => "image/png",
            "gif" => "image/gif",
            "bmp" => "image/bmp",
            "webp" => "image/webp",
            "ico" => "image/x-icon",
            _ => "image/jpeg",
        };
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(Preview {
            kind: "image".into(),
            content: format!("data:{};base64,{}", mime, b64),
        });
    }

    if ext == "pdf" {
        let meta = std::fs::metadata(&p).map_err(|e| format!("读取失败: {}", e))?;
        if meta.len() > 30 * 1024 * 1024 {
            return Ok(Preview {
                kind: "none".into(),
                content: "PDF 超过 30MB，请双击用系统程序打开".into(),
            });
        }
        let bytes = std::fs::read(&p).map_err(|e| format!("读取失败: {}", e))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(Preview { kind: "pdf".into(), content: b64 });
    }

    if TEXT_EXTS.contains(&ext.as_str()) {
        let bytes = std::fs::read(&p).map_err(|e| format!("读取失败: {}", e))?;
        let head = &bytes[..bytes.len().min(256 * 1024)];
        let text = String::from_utf8_lossy(head).into_owned();
        return Ok(Preview { kind: "text".into(), content: text });
    }

    Ok(Preview { kind: "none".into(), content: String::new() })
}

// ---------- 盘符枚举 ----------

#[derive(Serialize, Clone)]
pub struct DriveInfo {
    pub letter: String,
    pub label: String,
    pub path: String,
    pub total: u64,
    pub free: u64,
}

#[cfg(windows)]
fn drive_letters() -> Vec<char> {
    let mask = unsafe { windows_sys::Win32::Storage::FileSystem::GetLogicalDrives() };
    let mut out = Vec::new();
    for i in 0..26u8 {
        if mask & (1u32 << i) != 0 {
            out.push((b'A' + i) as char);
        }
    }
    out
}

#[cfg(not(windows))]
fn drive_letters() -> Vec<char> {
    vec![]
}

// ---------- 命令：磁盘容量 ----------

#[tauri::command]
fn disk_info() -> Result<Vec<DriveInfo>, String> {
    let mut out = Vec::new();
    for letter in drive_letters() {
        let root = format!("{}:\\", letter);
        let p = PathBuf::from(&root);
        if !p.is_dir() {
            continue;
        }

        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            let wide: Vec<u16> = std::ffi::OsStr::new(&root)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();

            let mut free_caller = 0u64;
            let mut total = 0u64;
            let mut free = 0u64;
            let ok = unsafe {
                windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                    wide.as_ptr(),
                    &mut free_caller,
                    &mut total,
                    &mut free,
                )
            };
            if ok == 0 || total == 0 {
                // 光驱/无介质的驱动器，跳过
                continue;
            }

            let mut vol = [0u16; 64];
            unsafe {
                windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW(
                    wide.as_ptr(),
                    vol.as_mut_ptr(),
                    64,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    0,
                );
            }
            let len = vol.iter().position(|&c| c == 0).unwrap_or(0);
            let label = String::from_utf16_lossy(&vol[..len]);
            let label = if label.trim().is_empty() {
                "本地磁盘".to_string()
            } else {
                label
            };

            out.push(DriveInfo {
                letter: format!("{}:", letter),
                label,
                path: root,
                total,
                free,
            });
        }

        #[cfg(not(windows))]
        {
            out.push(DriveInfo {
                letter: "root".into(),
                label: "根目录".into(),
                path: root,
                total: 0,
                free: 0,
            });
        }
    }

    // 系统盘在前
    out.sort_by(|a, b| a.letter.cmp(&b.letter));
    Ok(out)
}

// ---------- 全局文件索引（Everything 风格） ----------

#[derive(Serialize, Deserialize, Clone)]
pub struct IndexEntry {
    pub path: String,
    pub name_lower: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub mtime: u64,
}

struct GlobalIndex {
    entries: RwLock<Vec<IndexEntry>>,
    scanning: AtomicBool,
    scanned: AtomicUsize,
}

static GLOBAL_INDEX: OnceLock<GlobalIndex> = OnceLock::new();

fn global_index() -> &'static GlobalIndex {
    GLOBAL_INDEX.get_or_init(|| GlobalIndex {
        entries: RwLock::new(Vec::new()),
        scanning: AtomicBool::new(false),
        scanned: AtomicUsize::new(0),
    })
}

#[derive(Serialize, Clone)]
struct IndexProgress {
    scanned: usize,
    current: String,
}

#[derive(Serialize, Clone)]
struct IndexStatus {
    count: usize,
    scanning: bool,
    scanned: usize,
}

fn index_cache_path() -> Option<PathBuf> {
    let base = std::env::var("LOCALAPPDATA").ok()?;
    Some(PathBuf::from(base).join("filepilot").join("global-index.v1.bin"))
}

fn load_index_cache() {
    if let Some(p) = index_cache_path() {
        if let Ok(bytes) = std::fs::read(&p) {
            if let Some(v) = decode_index(&bytes) {
                if let Ok(mut w) = global_index().entries.write() {
                    *w = v;
                }
            }
        }
    }
}

fn save_index_cache(v: &[IndexEntry]) {
    if let Some(p) = index_cache_path() {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let mut out: Vec<u8> = Vec::with_capacity(v.len() * 72);
        out.extend_from_slice(&(v.len() as u64).to_le_bytes());
        for e in v {
            write_str(&mut out, &e.path);
            write_str(&mut out, &e.name_lower);
            out.push(if e.is_dir { 1 } else { 0 });
            out.extend_from_slice(&e.size_bytes.to_le_bytes());
            out.extend_from_slice(&e.mtime.to_le_bytes());
        }
        let _ = std::fs::write(&p, out);
    }
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&(s.len() as u32).to_le_bytes());
    out.extend_from_slice(s.as_bytes());
}

fn read_u64(bytes: &[u8], pos: &mut usize) -> Option<u64> {
    let end = pos.checked_add(8)?;
    let slice = bytes.get(*pos..end)?;
    *pos = end;
    Some(u64::from_le_bytes(slice.try_into().ok()?))
}

fn read_str(bytes: &[u8], pos: &mut usize) -> Option<String> {
    let end = pos.checked_add(4)?;
    let len = u32::from_le_bytes(bytes.get(*pos..end)?.try_into().ok()?) as usize;
    *pos = end;
    let end = pos.checked_add(len)?;
    let s = std::str::from_utf8(bytes.get(*pos..end)?).ok()?.to_string();
    *pos = end;
    Some(s)
}

fn decode_index(bytes: &[u8]) -> Option<Vec<IndexEntry>> {
    let mut pos = 0usize;
    let n = read_u64(bytes, &mut pos)? as usize;
    if n > 50_000_000 {
        return None;
    }
    let mut v = Vec::with_capacity(n);
    for _ in 0..n {
        let path = read_str(bytes, &mut pos)?;
        let name_lower = read_str(bytes, &mut pos)?;
        let is_dir = *bytes.get(pos)? != 0;
        pos += 1;
        let size_bytes = read_u64(bytes, &mut pos)?;
        let mtime = read_u64(bytes, &mut pos)?;
        v.push(IndexEntry {
            path,
            name_lower,
            is_dir,
            size_bytes,
            mtime,
        });
    }
    Some(v)
}

fn cache_recent(max_age_secs: u64) -> bool {
    index_cache_path()
        .and_then(|p| std::fs::metadata(p).ok())
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.elapsed().ok())
        .map(|e| e.as_secs() < max_age_secs)
        .unwrap_or(false)
}

/// 全盘扫描构建索引。force=false 时若缓存足够新则跳过。
fn build_index(app: &tauri::AppHandle, force: bool) {
    use tauri::Emitter;

    let idx = global_index();
    if idx.scanning.swap(true, Ordering::SeqCst) {
        return; // 已有扫描在跑
    }

    if !force && cache_recent(1800) {
        idx.scanning.store(false, Ordering::SeqCst);
        return;
    }

    // 以各盘顶层子目录为并行任务，负载更均衡
    let mut tasks: Vec<PathBuf> = Vec::new();
    for letter in drive_letters() {
        let root = PathBuf::from(format!("{}:\\", letter));
        if !root.is_dir() {
            continue;
        }
        if let Ok(rd) = std::fs::read_dir(&root) {
            for de in rd.flatten() {
                let p = de.path();
                let name = de.file_name().to_string_lossy().into_owned();
                if p.is_dir() && !skip_dir(&name) {
                    tasks.push(p);
                }
            }
        }
    }

    let scanned = AtomicUsize::new(0);
    idx.scanned.store(0, Ordering::Relaxed);

    let collected: Vec<IndexEntry> = match rayon::ThreadPoolBuilder::new().num_threads(6).build() {
        Ok(pool) => pool.install(|| {
            tasks
                .par_iter()
                .map(|task| {
                    let mut local: Vec<IndexEntry> = Vec::new();
                    let walker = WalkDir::new(task).max_depth(20).into_iter().filter_entry(|e| {
                        if e.depth() == 0 {
                            return true;
                        }
                        e.file_name()
                            .to_str()
                            .map(|n| !skip_dir(n))
                            .unwrap_or(true)
                    });
                    for entry in walker.filter_map(Result::ok) {
                        let name = entry.file_name().to_string_lossy().into_owned();
                        let is_dir = entry.file_type().is_dir();
                        let (size_bytes, mtime) = if is_dir {
                            (0u64, 0u64)
                        } else {
                            match entry.metadata() {
                                Ok(m) => {
                                    let mt = m
                                        .modified()
                                        .ok()
                                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                        .map(|d| d.as_secs())
                                        .unwrap_or(0);
                                    (m.len(), mt)
                                }
                                Err(_) => (0, 0),
                            }
                        };
                        local.push(IndexEntry {
                            path: entry.path().display().to_string(),
                            name_lower: name.to_lowercase(),
                            is_dir,
                            size_bytes,
                            mtime,
                        });
                        let s = scanned.fetch_add(1, Ordering::Relaxed) + 1;
                        if s % 5000 == 0 {
                            let _ = app.emit(
                                "global-index-progress",
                                IndexProgress {
                                    scanned: s,
                                    current: entry.path().display().to_string(),
                                },
                            );
                            idx.scanned.store(s, Ordering::Relaxed);
                        }
                    }
                    local
                })
                .flatten()
                .collect()
        }),
        Err(_) => Vec::new(),
    };

    idx.scanned.store(scanned.load(Ordering::Relaxed), Ordering::Relaxed);
    if let Ok(mut w) = idx.entries.write() {
        *w = collected;
    }
    if let Ok(guard) = idx.entries.read() {
        save_index_cache(&guard);
    }
    let _ = app.emit("global-index-done", scanned.load(Ordering::Relaxed));
    idx.scanning.store(false, Ordering::SeqCst);
}

#[tauri::command]
fn global_search(query: String, limit: Option<usize>) -> Vec<IndexEntry> {
    let q = query.trim().to_lowercase();
    let limit = limit.unwrap_or(50);
    if q.is_empty() {
        return Vec::new();
    }

    let idx = global_index();
    let guard = match idx.entries.read() {
        Ok(g) => g,
        Err(_) => return Vec::new(),
    };

    let mut scored: Vec<(u8, &IndexEntry)> = Vec::new();
    for e in guard.iter() {
        if e.name_lower.contains(&q) {
            let score = if e.name_lower.starts_with(&q) { 0 } else { 1 };
            scored.push((score, e));
        }
    }
    scored.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| b.1.is_dir.cmp(&a.1.is_dir))
            .then_with(|| a.1.name_lower.len().cmp(&b.1.name_lower.len()))
            .then_with(|| a.1.name_lower.cmp(&b.1.name_lower))
    });

    scored.into_iter().take(limit).map(|(_, e)| e.clone()).collect()
}

#[tauri::command]
fn global_index_status() -> IndexStatus {
    let idx = global_index();
    IndexStatus {
        count: idx.entries.read().map(|g| g.len()).unwrap_or(0),
        scanning: idx.scanning.load(Ordering::Relaxed),
        scanned: idx.scanned.load(Ordering::Relaxed),
    }
}

/// 最近修改的文件（来自全局索引）
#[tauri::command]
fn recent_files(limit: Option<usize>) -> Vec<IndexEntry> {
    let limit = limit.unwrap_or(20);
    let idx = global_index();
    let guard = match idx.entries.read() {
        Ok(g) => g,
        Err(_) => return Vec::new(),
    };
    let mut files: Vec<&IndexEntry> = guard.iter().filter(|e| !e.is_dir && e.mtime > 0).collect();
    if files.len() > limit {
        files.select_nth_unstable_by(limit, |a, b| b.mtime.cmp(&a.mtime));
        files.truncate(limit);
    }
    files.sort_by(|a, b| b.mtime.cmp(&a.mtime));
    files.into_iter().cloned().collect()
}

#[tauri::command]
async fn rebuild_global_index(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || build_index(&app, true))
        .await
        .map_err(|e| format!("索引任务异常: {}", e))
}

// ---------- 命令：常用路径 ----------

#[tauri::command]
fn common_dirs() -> Result<Vec<DirEntry>, String> {
    let user_home = std::env::var("USERPROFILE").unwrap_or_default();
    let base = PathBuf::from(&user_home);
    let mut map: HashMap<String, String> = HashMap::new();

    let mut push = |key: &str, path: PathBuf| {
        if path.is_dir() {
            map.insert(key.to_string(), path.display().to_string());
        }
    };

    // 主目录
    push("home", base.clone());

    // 用户文件夹：优先 OneDrive 重定向后的路径
    let candidates = [
        ("desktop", "Desktop"),
        ("documents", "Documents"),
        ("downloads", "Downloads"),
        ("pictures", "Pictures"),
        ("music", "Music"),
        ("videos", "Videos"),
    ];
    for (key, sub) in candidates {
        let onedrive = base.join("OneDrive").join(sub);
        if onedrive.is_dir() {
            push(key, onedrive);
        } else {
            push(key, base.join(sub));
        }
    }

    // 所有可用盘符
    for letter in drive_letters() {
        let drive = format!("{}:\\", letter);
        let p = PathBuf::from(&drive);
        if p.is_dir() {
            map.insert(format!("{}:", letter), p.display().to_string());
        }
    }

    Ok(map
        .into_iter()
        .map(|(name, path)| DirEntry {
            name,
            is_dir: true,
            path,
            size_bytes: 0,
            mtime: 0,
        })
        .collect())
}

// ---------- 应用入口 ----------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // 启动后：只加载缓存即用。没有缓存（首次运行）时才自动建索引，
            // 其余情况由用户点「重建索引」手动刷新。
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                load_index_cache();
                let empty = global_index()
                    .entries
                    .read()
                    .map(|e| e.is_empty())
                    .unwrap_or(true);
                if empty {
                    build_index(&handle, true);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_dir,
            search_files,
            storage_analysis,
            cancel_storage_analysis,
            common_dirs,
            disk_info,
            delete_path,
            rename_path,
            copy_paths,
            preview_file,
            global_search,
            global_index_status,
            rebuild_global_index,
            recent_files
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
