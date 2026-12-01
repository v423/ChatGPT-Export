#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    env,
    ffi::OsString,
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::Duration,
};
use tauri::{webview::NewWindowResponse, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

struct Reader(Child);

impl Drop for Reader {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn launch_reader(runtime: &Path, data: &Path) -> Result<(Reader, u16), Box<dyn std::error::Error>> {
    let mut command = Command::new(runtime.join("node.exe"));
    command
        .arg(runtime.join("server").join("desktop.js"))
        .current_dir(runtime)
        .env("CHATGPT_EXPORT_DATA_DIR", data)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut reader = Reader(command.spawn()?);
    let stdout = reader.0.stdout.take().ok_or("No archive reader output")?;
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(port) = line.strip_prefix("ARCHIVE_PORT=") {
                let _ = sender.send(port.parse::<u16>().map_err(|_| "Invalid local port".to_owned()));
            } else if let Some(error) = line.strip_prefix("ARCHIVE_ERROR=") {
                let _ = sender.send(Err(error.to_owned()));
            }
        }
    });
    let port = receiver
        .recv_timeout(Duration::from_secs(20))
        .map_err(|_| "The local reader did not start. Check that the ZIP is fully extracted.")??;
    Ok((reader, port))
}

fn data_directory(app: &tauri::App, portable_dir: &Path) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if let Some(directory) = env::var_os("CHATGPT_EXPORT_DATA_DIR") {
        return Ok(PathBuf::from(directory));
    }
    let previous = portable_dir.join("data");
    if previous.join("chatgpt.sqlite").is_file() {
        return Ok(previous);
    }
    Ok(app.path().app_local_data_dir()?)
}

fn run(smoke_file: Option<OsString>) -> tauri::Result<()> {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let executable = env::current_exe()?;
            let directory = executable.parent().ok_or("No program directory")?;
            let data = data_directory(app, directory)?;
            let (reader, port) = launch_reader(&directory.join("reader-runtime"), &data)?;
            let origin = format!("http://127.0.0.1:{port}");
            let external = app.handle().clone();
            let smoke_file = smoke_file.clone();
            let smoke_origin = origin.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(origin.parse()?))
                .title("ChatGPT Archive")
                .inner_size(1120.0, 780.0)
                .min_inner_size(360.0, 440.0)
                .on_navigation(move |url| {
                    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)
                })
                .on_new_window(move |url, _| {
                    if matches!(url.scheme(), "http" | "https" | "mailto") {
                        let _ = external.opener().open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .on_page_load(move |_, event| {
                    if event.event() == tauri::webview::PageLoadEvent::Finished {
                        if let Some(file) = &smoke_file {
                            let _ = fs::write(file, &smoke_origin);
                        }
                    }
                })
                .build()?;
            app.manage(Mutex::new(Some(reader)));
            Ok(())
        })
        .build(tauri::generate_context!())?;
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(reader) = handle.try_state::<Mutex<Option<Reader>>>() {
                if let Ok(mut child) = reader.lock() {
                    drop(child.take());
                }
            }
        }
    });
    Ok(())
}

fn main() {
    let smoke_file = env::var_os("CHATGPT_ARCHIVE_SMOKE_FILE");
    if let Err(error) = run(smoke_file.clone()) {
        let message = format!("Unable to open ChatGPT Archive.\n\n{error}");
        if let Some(file) = smoke_file {
            let _ = fs::write(file, format!("ERROR: {message}"));
        } else {
            #[cfg(windows)]
            {
                use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR};
                let title: Vec<u16> = "ChatGPT Archive\0".encode_utf16().collect();
                let body: Vec<u16> = (message + "\0").encode_utf16().collect();
                unsafe { MessageBoxW(std::ptr::null_mut(), body.as_ptr(), title.as_ptr(), MB_ICONERROR) };
            }
            #[cfg(not(windows))]
            eprintln!("{message}");
        }
        std::process::exit(1);
    }
}
