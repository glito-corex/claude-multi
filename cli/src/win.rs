//! Cache les fenêtres d'un processus (Win32), pour que Claude Multi reste vraiment en arrière-plan :
//! sans fenêtre visible, Windows le range dans « Processus en arrière-plan » du Gestionnaire des tâches.

#[cfg(windows)]
mod imp {
    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(cb: extern "system" fn(isize, isize) -> i32, lparam: isize) -> i32;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: isize) -> i32;
        fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
    }

    struct Ctx {
        pid: u32,
        hidden: u32,
    }

    extern "system" fn each(hwnd: isize, lparam: isize) -> i32 {
        unsafe {
            let ctx = &mut *(lparam as *mut Ctx);
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == ctx.pid && IsWindowVisible(hwnd) != 0 {
                ShowWindow(hwnd, 0); // SW_HIDE
                ctx.hidden += 1;
            }
        }
        1
    }

    pub fn hide_windows(pid: u32) -> u32 {
        let mut ctx = Ctx { pid, hidden: 0 };
        unsafe {
            EnumWindows(each, &mut ctx as *mut Ctx as isize);
        }
        ctx.hidden
    }
}

/// Cache toutes les fenêtres visibles du processus `pid` ; renvoie combien ont été cachées.
#[cfg(windows)]
pub fn hide_windows(pid: u32) -> u32 {
    imp::hide_windows(pid)
}

#[cfg(not(windows))]
pub fn hide_windows(_pid: u32) -> u32 {
    0
}
