//! Couleurs ANSI (activées sur la console Windows 10+, coupées si NO_COLOR est défini).

use std::sync::atomic::{AtomicBool, Ordering};

static COLOR: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn GetStdHandle(n: i32) -> isize;
    fn GetConsoleMode(h: isize, mode: *mut u32) -> i32;
    fn SetConsoleMode(h: isize, mode: u32) -> i32;
}

pub fn init() {
    if std::env::var_os("NO_COLOR").is_some() {
        return;
    }
    #[cfg(windows)]
    unsafe {
        let h = GetStdHandle(-11); // STD_OUTPUT_HANDLE
        let mut mode = 0u32;
        if GetConsoleMode(h, &mut mode) != 0 && SetConsoleMode(h, mode | 0x0004) != 0 {
            COLOR.store(true, Ordering::Relaxed);
        }
    }
    #[cfg(not(windows))]
    COLOR.store(true, Ordering::Relaxed);
}

pub fn paint(code: &str, s: &str) -> String {
    if COLOR.load(Ordering::Relaxed) {
        format!("\x1b[{code}m{s}\x1b[0m")
    } else {
        s.to_string()
    }
}

pub fn error(msg: &str) {
    eprintln!("{}", paint("31", msg));
}
