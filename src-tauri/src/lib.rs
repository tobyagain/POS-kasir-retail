use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_updater::UpdaterExt;

const AUTO_BACKUP_PREFIX: &str = "pos-autobackup-";

/// Kembalikan direktori data WebView2 persisten di Windows agar IndexedDB aman dari pembersih browser.
fn resolve_webview_data_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let dir = PathBuf::from(appdata).join("POS-Retail-UMKM").join("WebView2");
        if fs::create_dir_all(&dir).is_ok() {
            return Some(dir);
        }
    }

    let fallback = app.path().app_local_data_dir().ok()?.join("WebView2");
    fs::create_dir_all(&fallback).ok()?;
    Some(fallback)
}

/// Sanitasi nama file backup agar bebas path traversal dan hanya mengizinkan file `.json`.
fn sanitize_backup_filename(filename: &str) -> Result<String, String> {
    let trimmed = filename.trim();
    if trimmed.is_empty() {
        return Err("Nama file backup tidak boleh kosong.".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains(':') {
        return Err("Nama file backup tidak valid.".to_string());
    }
    if !trimmed.to_ascii_lowercase().ends_with(".json") {
        return Err("File backup harus berekstensi .json.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
    {
        return Err("Nama file backup mengandung karakter yang tidak diizinkan.".to_string());
    }
    Ok(trimmed.to_string())
}

/// Hapus auto-backup lama berprefiks `pos-autobackup-` selain `keep_latest` terbaru.
fn prune_old_autobackups(dir: &Path, keep_latest: usize) -> Result<(), String> {
    if keep_latest == 0 {
        return Ok(());
    }
    let mut entries: Vec<(String, SystemTime, PathBuf)> = Vec::new();
    let read_dir = fs::read_dir(dir)
        .map_err(|e| format!("Gagal membaca folder backup: {e}"))?;

    for item in read_dir.flatten() {
        let path = item.path();
        if !path.is_file() {
            continue;
        }
        let name = match item.file_name().into_string() {
            Ok(n) => n,
            Err(_) => continue,
        };
        if name.starts_with(AUTO_BACKUP_PREFIX) && name.to_ascii_lowercase().ends_with(".json") {
            let mtime = item
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            entries.push((name, mtime, path));
        }
    }

    // Urutkan terbaru dulu: nama file YYYY-MM-DD descending, tie-break waktu modifikasi
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    for (_, _, old_path) in entries.into_iter().skip(keep_latest) {
        let _ = fs::remove_file(old_path);
    }
    Ok(())
}

#[cfg(target_os = "windows")]
mod win32_print {
    use std::ffi::OsStr;
    use std::iter::once;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Foundation::{GetLastError, HANDLE};
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, EnumPrintersW, OpenPrinterW,
        StartDocPrinterW, StartPagePrinter, WritePrinter, DOC_INFO_1W,
        PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL, PRINTER_INFO_2W,
    };

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(once(0)).collect()
    }

    unsafe fn wide_ptr_to_string(ptr: *const u16) -> Option<String> {
        if ptr.is_null() {
            return None;
        }
        let mut len = 0usize;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        Some(String::from_utf16_lossy(slice))
    }

    /// RAII guard agar ClosePrinter / EndPagePrinter / EndDocPrinter selalu dipanggil.
    struct PrinterGuard {
        handle: HANDLE,
        doc_started: bool,
        page_started: bool,
    }

    impl Drop for PrinterGuard {
        fn drop(&mut self) {
            unsafe {
                if self.page_started {
                    let _ = EndPagePrinter(self.handle);
                }
                if self.doc_started {
                    let _ = EndDocPrinter(self.handle);
                }
                if !self.handle.is_null() {
                    let _ = ClosePrinter(self.handle);
                }
            }
        }
    }

    pub fn enum_printers() -> Result<Vec<String>, String> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed: u32 = 0;
        let mut returned: u32 = 0;

        unsafe {
            EnumPrintersW(
                flags,
                ptr::null_mut(),
                2,
                ptr::null_mut(),
                0,
                &mut needed,
                &mut returned,
            );

            if needed == 0 {
                return Ok(Vec::new());
            }

            // Gunakan Vec<u64> agar alignment selalu >= 8 byte untuk PRINTER_INFO_2W
            let mut buffer: Vec<u64> = vec![0u64; ((needed as usize) + 7) / 8];
            let ok = EnumPrintersW(
                flags,
                ptr::null_mut(),
                2,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
                &mut needed,
                &mut returned,
            );

            if ok == 0 {
                let err = GetLastError();
                return Err(format!("Gagal membaca daftar printer Windows (Win32 error {err})."));
            }

            let infos = std::slice::from_raw_parts(
                buffer.as_ptr() as *const PRINTER_INFO_2W,
                returned as usize,
            );

            let mut names: Vec<String> = Vec::with_capacity(infos.len());
            for info in infos {
                if let Some(name) = wide_ptr_to_string(info.pPrinterName) {
                    let trimmed = name.trim();
                    if !trimmed.is_empty() && !names.iter().any(|n| n.eq_ignore_ascii_case(trimmed)) {
                        names.push(trimmed.to_string());
                    }
                }
            }

            names.sort_by_key(|a| a.to_ascii_lowercase());
            Ok(names)
        }
    }

    pub fn write_raw_escpos(printer_name: &str, bytes: &[u8]) -> Result<(), String> {
        let wide_printer = to_wide(printer_name);
        let wide_doc_name = to_wide("POS Retail UMKM Receipt");
        let wide_datatype = to_wide("RAW");

        unsafe {
            let mut handle: HANDLE = ptr::null_mut();
            let opened = OpenPrinterW(
                wide_printer.as_ptr().cast_mut(),
                &mut handle,
                ptr::null_mut(),
            );
            if opened == 0 || handle.is_null() {
                let err = GetLastError();
                return Err(format!(
                    "Gagal membuka printer \"{printer_name}\" (Win32 error {err})."
                ));
            }

            let mut guard = PrinterGuard {
                handle,
                doc_started: false,
                page_started: false,
            };

            let doc_info = DOC_INFO_1W {
                pDocName: wide_doc_name.as_ptr().cast_mut(),
                pOutputFile: ptr::null_mut(),
                pDatatype: wide_datatype.as_ptr().cast_mut(),
            };

            let job_id = StartDocPrinterW(
                guard.handle,
                1,
                (&doc_info as *const DOC_INFO_1W).cast_mut().cast(),
            );
            if job_id == 0 {
                let err = GetLastError();
                return Err(format!("StartDocPrinterW gagal (Win32 error {err})."));
            }
            guard.doc_started = true;

            if StartPagePrinter(guard.handle) == 0 {
                let err = GetLastError();
                return Err(format!("StartPagePrinter gagal (Win32 error {err})."));
            }
            guard.page_started = true;

            let mut offset = 0usize;
            while offset < bytes.len() {
                let remaining = &bytes[offset..];
                let chunk_len = remaining.len().min(u32::MAX as usize) as u32;
                let mut written: u32 = 0;

                let ok = WritePrinter(
                    guard.handle,
                    remaining.as_ptr().cast_mut().cast(),
                    chunk_len,
                    &mut written,
                );
                if ok == 0 {
                    let err = GetLastError();
                    return Err(format!("WritePrinter gagal (Win32 error {err})."));
                }
                if written == 0 {
                    return Err("WritePrinter menulis 0 byte ke spooler printer.".to_string());
                }
                offset += written as usize;
            }

            Ok(())
        }
    }
}

#[cfg(target_os = "windows")]
mod win32_shell {
    use std::ptr;

    const SW_SHOWNORMAL: i32 = 1;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut core::ffi::c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn open_url(url: &str) -> Result<(), String> {
        let wide_op = to_wide("open");
        let wide_url = to_wide(url);
        let result = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                wide_op.as_ptr(),
                wide_url.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result > 32 {
            Ok(())
        } else {
            Err(format!(
                "Gagal membuka tautan eksternal via Windows shell (kode {result})."
            ))
        }
    }
}

/// Buka tautan WhatsApp eksternal (strict allowlist `https://wa.me/`) langsung melalui Windows shell API.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://wa.me/")
        || trimmed.len() > 4096
        || trimmed.chars().any(|c| c.is_control())
    {
        return Err("Tautan eksternal tidak valid atau tidak diizinkan.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        win32_shell::open_url(trimmed)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = trimmed;
        Err("Pembukaan tautan eksternal otomatis hanya tersedia di Windows.".to_string())
    }
}

/// Kembalikan daftar printer lokal & jaringan yang terinstal di Windows.
#[tauri::command]
fn list_printers() -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    {
        win32_print::enum_printers()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(Vec::new())
    }
}

/// Kirim byte mentah ESC/POS langsung ke spooler Windows di background thread agar UI tidak freeze.
#[tauri::command]
async fn print_raw_escpos(printer_name: String, bytes: Vec<u8>) -> Result<(), String> {
    let trimmed_name = printer_name.trim().to_string();
    if trimmed_name.is_empty() {
        return Err("Nama printer Windows belum dipilih.".to_string());
    }
    if bytes.is_empty() {
        return Err("Data ESC/POS kosong.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            win32_print::write_raw_escpos(&trimmed_name, &bytes)
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (&trimmed_name, &bytes);
            Err("Silent ESC/POS Win32 hanya tersedia di Windows.".to_string())
        }
    })
    .await
    .map_err(|e| format!("Spooler task gagal: {e}"))?
}

/// Tulis file backup JSON secara atomic (tmp + rename) dan opsional pangkas auto-backup lama.
#[tauri::command]
fn write_backup_file(
    folder_path: String,
    filename: String,
    content: String,
    keep_latest: Option<usize>,
) -> Result<String, String> {
    let dir_trimmed = folder_path.trim();
    if dir_trimmed.is_empty() {
        return Err("Folder backup belum dipilih.".to_string());
    }
    let safe_name = sanitize_backup_filename(&filename)?;
    let dir = PathBuf::from(dir_trimmed);
    if !dir.is_absolute()
        || dir
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Folder backup harus berupa path absolut tanpa '..'.".to_string());
    }
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Gagal membuat folder backup: {e}"))?;

    let target_path = dir.join(&safe_name);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = dir.join(format!(".{safe_name}.{}.{stamp}.tmp", std::process::id()));

    if let Err(e) = fs::write(&tmp_path, content.as_bytes()) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Gagal menulis file sementara backup: {e}"));
    }

    if let Err(e) = fs::rename(&tmp_path, &target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Gagal memindahkan file backup: {e}"));
    }

    if let Some(limit) = keep_latest {
        prune_old_autobackups(&dir, limit)?;
    }

    Ok(target_path.to_string_lossy().into_owned())
}

/// Kembalikan folder auto-backup default di `<Documents>/POS-Retail-Backup`.
#[tauri::command]
fn get_default_backup_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .document_dir()
        .map(|d| d.join("POS-Retail-Backup"))
        .or_else(|_| app.path().app_data_dir().map(|d| d.join("backups")))
        .map_err(|e| format!("Gagal menentukan folder backup default: {e}"))?;

    Ok(dir.to_string_lossy().into_owned())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    current_version: String,
    version: String,
    notes: String,
    pub_date: Option<String>,
}

/// Kembalikan versi aplikasi desktop yang sedang terpasang.
#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Cek apakah ada rilis terbaru di GitHub Releases (Tauri v2 official updater).
#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    let updater = app
        .updater()
        .map_err(|e| format!("Updater tidak siap: {e}"))?;
    let found = updater
        .check()
        .await
        .map_err(|e| format!("Gagal mengecek update: {e}"))?;

    if let Some(update) = found {
        Ok(Some(UpdateInfo {
            current_version: app.package_info().version.to_string(),
            version: update.version,
            notes: update.body.unwrap_or_default(),
            pub_date: update.date.map(|d| d.to_string()),
        }))
    } else {
        Ok(None)
    }
}

/// Unduh, verifikasi tanda tangan, pasang update, lalu restart otomatis.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app
        .updater()
        .map_err(|e| format!("Updater tidak siap: {e}"))?;
    let found = updater
        .check()
        .await
        .map_err(|e| format!("Gagal mengecek update: {e}"))?;

    if let Some(update) = found {
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|e| format!("Gagal mengunduh/memasang update: {e}"))?;
        app.restart();
        #[allow(unreachable_code)]
        Ok(())
    } else {
        Err("Aplikasi sudah versi terbaru.".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let mut builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("POS Retail UMKM")
            .inner_size(1366.0, 800.0)
            .min_inner_size(1024.0, 680.0)
            .maximized(true);

            if let Some(data_dir) = resolve_webview_data_dir(app.handle()) {
                builder = builder.data_directory(data_dir);
            }

            builder.build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_printers,
            print_raw_escpos,
            write_backup_file,
            get_default_backup_dir,
            get_app_version,
            check_for_update,
            install_update,
            open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
