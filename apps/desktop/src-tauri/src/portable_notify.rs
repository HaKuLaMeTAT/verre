//! 免安装版没有开始菜单中的 AUMID，使用 Windows Shell 的通知区气泡。
//! 不在用户配置目录写快捷方式，不更改通知策略，也不借用其他应用的身份。
use std::{cell::RefCell, collections::HashMap, sync::Weak};

use tauri::{AppHandle, Manager, UserAttentionType};
use verre_core::Core;
use verre_proto::rpc::NotifyParams;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::*,
        WindowsAndMessaging::{
            KillTimer, SendMessageW, SetTimer, HICON, ICON_SMALL, WM_APP, WM_GETICON,
            WM_LBUTTONUP, WM_NCDESTROY, WM_TIMER,
        },
    },
};

use super::{show_main_window, MAIN_WINDOW};

const CALLBACK: u32 = WM_APP + 0x564;

struct Target {
    app: AppHandle,
    core: Weak<Core>,
    thread: Option<String>,
}

// 回调和 Shell 图标都归主窗口线程持有。每条提醒用独立 ID，避免点击时跳错会话。
thread_local! {
    static TARGETS: RefCell<HashMap<u32, Target>> = RefCell::default();
}

pub fn is_portable() -> bool {
    !["APPDATA", "ProgramData"].iter().filter_map(std::env::var_os).any(|root| {
        std::path::PathBuf::from(root)
            .join(r"Microsoft\Windows\Start Menu\Programs\Vedex.lnk")
            .is_file()
    })
}

fn icon(hwnd: HWND, id: u32) -> NOTIFYICONDATAW {
    NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: id,
        ..Default::default()
    }
}

fn write_text(dest: &mut [u16], text: &str) {
    let mut used = 0;
    for ch in text.chars() {
        if used + ch.len_utf16() >= dest.len() {
            break;
        }
        used += ch.encode_utf16(&mut dest[used..]).len();
    }
}

fn dismiss(hwnd: HWND, id: u32) -> Option<Target> {
    let target = TARGETS.with_borrow_mut(|targets| targets.remove(&id))?;
    unsafe {
        let _ = KillTimer(Some(hwnd), id as usize);
        let _ = Shell_NotifyIconW(NIM_DELETE, &icon(hwnd, id));
    }
    Some(target)
}

unsafe extern "system" fn callback(
    hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM, subclass: usize, _: usize,
) -> LRESULT {
    let id = w.0 as u32;
    if msg == CALLBACK {
        match l.0 as u32 {
            NIN_BALLOONUSERCLICK | WM_LBUTTONUP => {
                if let Some(target) = dismiss(hwnd, id) {
                    show_main_window(&target.app);
                    if let (Some(core), Some(thread)) = (target.core.upgrade(), target.thread) {
                        core.emit_navigate(thread);
                    }
                }
            }
            NIN_BALLOONHIDE | NIN_BALLOONTIMEOUT => { dismiss(hwnd, id); }
            _ => {}
        }
        return LRESULT(0);
    }
    if msg == WM_TIMER && w.0 == id as usize && dismiss(hwnd, id).is_some() {
        return LRESULT(0);
    }
    if msg == WM_NCDESTROY {
        let ids: Vec<_> = TARGETS.with_borrow(|targets| targets.keys().copied().collect());
        for id in ids {
            dismiss(hwnd, id);
        }
        let _ = unsafe { RemoveWindowSubclass(hwnd, Some(callback), subclass) };
    }
    unsafe { DefSubclassProc(hwnd, msg, w, l) }
}

pub fn show(app: &AppHandle, core: Weak<Core>, params: NotifyParams) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else { return };
    let app_handle = app.clone();
    let result = app.run_on_main_thread(move || {
        let Ok(hwnd) = window.hwnd() else { return };
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0x5645_0000);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut data = icon(hwnd, id);
        data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        data.uCallbackMessage = CALLBACK;
        write_text(&mut data.szTip, "Vedex");
        // 使用主窗口自己的图标。消息钩子必须安装在创建窗口的线程。
        let added = unsafe {
            data.hIcon = HICON(SendMessageW(hwnd, WM_GETICON, Some(WPARAM(ICON_SMALL as usize)), None).0 as _);
            SetWindowSubclass(hwnd, Some(callback), CALLBACK as usize, 0).as_bool()
                && Shell_NotifyIconW(NIM_ADD, &data).as_bool()
        };
        if added {
            TARGETS.with_borrow_mut(|targets| targets.insert(id, Target {
                app: app_handle, core, thread: params.thread_id,
            }));
            data.uFlags = NIF_INFO;
            data.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
            write_text(&mut data.szInfoTitle, &params.title);
            write_text(&mut data.szInfo, &params.body);
            // 免打扰等模式可能不回传关闭事件，限时清理临时图标。
            if unsafe {
                SetTimer(Some(hwnd), id as usize, 60_000, None) != 0
                    && Shell_NotifyIconW(NIM_MODIFY, &data).as_bool()
            } {
                return;
            }
            dismiss(hwnd, id);
        }
        eprintln!("Vedex: Windows notification area unavailable");
        let _ = window.request_user_attention(Some(UserAttentionType::Informational));
    });
    if let Err(error) = result {
        eprintln!("Could not dispatch desktop notification: {error}");
    }
}
