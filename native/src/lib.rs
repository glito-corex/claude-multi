//! memguard : garde-fou mémoire d'Electron (Windows), chargé comme module N-API (.node).
//!
//! Principe : l'app n'a PAS de limite fixe (ni en Go, ni en nombre de fenêtres). Elle peut grossir
//! tant qu'il reste une RÉSERVE de RAM libre pour Windows et les autres programmes. La réserve et
//! donc le plafond de l'app s'adaptent à ce que l'utilisateur fait tourner à côté :
//!
//! ```text
//! réserve = max(total × fraction, plancher)     (défaut : 15 % de la RAM, au moins 2 Go)
//! plafond = RAM libre + RAM déjà prise par l'app − réserve
//! ```
//!
//! Exemple : 32 Go, 16 Go utilisés par d'autres programmes → réserve ≈ 4,8 Go, plafond ≈ 11,2 Go.
//! Une nouvelle fenêtre n'est ouverte que si, une fois sa part estimée ajoutée, il reste la réserve.
//! Sinon on refuse CETTE fenêtre uniquement : les autres ne sont jamais touchées.

// ───────────── Politique (pur calcul, testable partout) ─────────────
pub mod policy {
    pub const MB: u64 = 1024 * 1024;
    pub const GB: u64 = 1024 * MB;
    /// Part estimée d'une nouvelle fenêtre : moyenne actuelle par fenêtre, bornée.
    pub const EST_MIN: u64 = 300 * MB;
    pub const EST_MAX: u64 = GB;

    #[derive(Clone, Copy, Debug)]
    pub struct Snap {
        pub total: u64,       // RAM physique totale
        pub avail: u64,       // RAM disponible (libre + cache récupérable)
        pub app_private: u64, // mémoire privée de tout l'arbre de processus de l'app
    }

    /// Réserve laissée au système. `frac_pm` en pour-mille (150 = 15 %). Jamais plus de la moitié de la RAM.
    pub fn reserve_of(total: u64, frac_pm: u32, floor: u64) -> u64 {
        (total / 1000 * frac_pm as u64).max(floor).min(total / 2)
    }

    /// Plafond de l'app : ce qu'elle a déjà + ce qui est libre, moins la réserve.
    pub fn budget(s: Snap, reserve: u64) -> u64 {
        (s.avail + s.app_private).saturating_sub(reserve)
    }

    pub fn estimate(app_private: u64, windows: usize) -> u64 {
        (app_private / windows.max(1) as u64).clamp(EST_MIN, EST_MAX)
    }

    /// Peut-on ouvrir une nouvelle fenêtre ? La première est toujours acceptée (l'app doit rester utilisable).
    pub fn can_open(s: Snap, reserve: u64, windows: usize) -> bool {
        if s.total == 0 || windows == 0 {
            return true;
        }
        s.avail >= reserve + estimate(s.app_private, windows)
    }

    /// Une fenêtre déjà créée peut-elle rester ? (mêmes règles, sans ajouter d'estimation)
    pub fn can_keep(s: Snap, reserve: u64, windows: usize) -> bool {
        s.total == 0 || windows == 0 || s.avail >= reserve
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn snap(total: u64, others: u64, app: u64) -> Snap {
            Snap { total: total * GB / 10, avail: (total - others - app) * GB / 10, app_private: app * GB / 10 }
        }

        #[test]
        fn reserve_scales_with_ram() {
            assert_eq!(reserve_of(32 * GB, 150, 2 * GB) / (GB / 100), 480);   // 4,8 Go
            assert_eq!(reserve_of(8 * GB, 150, 2 * GB), 2 * GB);              // plancher
            assert_eq!(reserve_of(2 * GB, 150, 4 * GB), GB);                  // jamais plus de la moitié
        }

        #[test]
        fn budget_matches_the_example() {
            // 32 Go, 16 Go pris par d'autres programmes, l'app à 10,5 Go → plafond ≈ 11,2 Go
            let s = snap(320, 160, 105);
            let r = reserve_of(s.total, 150, 2 * GB);
            let b = budget(s, r) / (GB / 100);
            assert!((1115..=1125).contains(&b), "plafond {b}");
        }

        #[test]
        fn refuses_only_when_the_new_window_would_eat_the_reserve() {
            let r = reserve_of(32 * GB, 150, 2 * GB);
            assert!(!can_open(snap(320, 160, 105), r, 5));   // app à 10,5 Go, 5,5 Go libres : 5,5 < 4,8 + 1
            assert!(can_open(snap(320, 160, 90), r, 5));     // app à 9 Go, 7 Go libres : OK
            assert!(can_open(snap(320, 250, 0), r, 0));      // première fenêtre : toujours
        }

        #[test]
        fn no_fixed_limit_on_window_count() {
            let r = reserve_of(64 * GB, 150, 2 * GB);
            // 500 fenêtres, mais 40 Go libres : rien n'interdit la 501ᵉ
            let s = Snap { total: 64 * GB, avail: 40 * GB, app_private: 10 * GB };
            assert!(can_open(s, r, 500));
        }

        #[test]
        fn unknown_memory_never_blocks() {
            assert!(can_open(Snap { total: 0, avail: 0, app_private: 0 }, 0, 3));
            assert!(can_keep(Snap { total: 0, avail: 0, app_private: 0 }, 0, 3));
        }
    }
}

#[cfg(windows)]
mod win {
    use super::policy::{self, Snap, GB};
    use std::ffi::c_void;
    use std::mem::{size_of, transmute_copy, zeroed};
    use std::ptr::null_mut;
    use std::sync::{Mutex, MutexGuard, OnceLock};

    // ───────────── Win32 (kernel32 / user32) ─────────────
    #[repr(C)]
    struct MemStatusEx {
        length: u32,
        load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page: u64,
        avail_page: u64,
        total_virt: u64,
        avail_virt: u64,
        avail_ext: u64,
    }

    #[repr(C)]
    struct ProcEntry {
        size: u32,
        usage: u32,
        pid: u32,
        heap: usize,
        module: u32,
        threads: u32,
        ppid: u32,
        pri: i32,
        flags: u32,
        exe: [u16; 260],
    }

    #[repr(C)]
    struct ProcMemCounters {
        cb: u32,
        page_faults: u32,
        peak_ws: usize,
        ws: usize,
        q_peak_paged: usize,
        q_paged: usize,
        q_peak_nonpaged: usize,
        q_nonpaged: usize,
        pagefile: usize,
        peak_pagefile: usize,
        private: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(name: *const u8) -> *mut c_void;
        fn GetProcAddress(h: *mut c_void, name: *const u8) -> *mut c_void;
        fn GlobalMemoryStatusEx(s: *mut MemStatusEx) -> i32;
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> isize;
        fn Process32FirstW(snap: isize, e: *mut ProcEntry) -> i32;
        fn Process32NextW(snap: isize, e: *mut ProcEntry) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn K32GetProcessMemoryInfo(h: isize, c: *mut ProcMemCounters, cb: u32) -> i32;
        fn GetCurrentProcessId() -> u32;
        fn CloseHandle(h: isize) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn IsWindow(hwnd: isize) -> i32;
        fn PostMessageW(hwnd: isize, msg: u32, w: usize, l: isize) -> i32;
    }

    const WM_CLOSE: u32 = 0x0010;
    const TH32CS_SNAPPROCESS: u32 = 0x2;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    // ───────────── Lecture mémoire (via Windows) ─────────────
    /// (total, disponible, % utilisé)
    fn system_memory() -> (u64, u64, u32) {
        unsafe {
            let mut s: MemStatusEx = zeroed();
            s.length = size_of::<MemStatusEx>() as u32;
            if GlobalMemoryStatusEx(&mut s) == 0 {
                return (0, 0, 0);
            }
            (s.total_phys, s.avail_phys, s.load)
        }
    }

    /// Somme sur tout l'arbre de processus d'Electron (main + GPU + renderers + utility)
    /// -> (working set, mémoire privée, nb de processus)
    fn electron_memory() -> (u64, u64, u32) {
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == -1 {
                return (0, 0, 0);
            }
            let mut e: ProcEntry = zeroed();
            e.size = size_of::<ProcEntry>() as u32;
            let mut procs: Vec<(u32, u32)> = Vec::with_capacity(256);
            if Process32FirstW(snap, &mut e) != 0 {
                loop {
                    procs.push((e.pid, e.ppid));
                    if Process32NextW(snap, &mut e) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);

            let me = GetCurrentProcessId();
            let mut tree = vec![me];
            let mut i = 0;
            while i < tree.len() {
                let parent = tree[i];
                for &(pid, ppid) in &procs {
                    if ppid == parent && pid != me && !tree.contains(&pid) {
                        tree.push(pid);
                    }
                }
                i += 1;
            }

            let (mut ws, mut private, mut count) = (0u64, 0u64, 0u32);
            for pid in tree {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if h == 0 {
                    continue;
                }
                let mut c: ProcMemCounters = zeroed();
                c.cb = size_of::<ProcMemCounters>() as u32;
                if K32GetProcessMemoryInfo(h, &mut c, c.cb) != 0 {
                    ws += c.ws as u64;
                    private += c.private as u64;
                    count += 1;
                }
                CloseHandle(h);
            }
            (ws, private, count)
        }
    }

    // ───────────── État du garde-fou ─────────────
    struct State {
        frac_pm: u32,        // réserve, en pour-mille de la RAM totale
        floor: u64,          // réserve minimale (octets)
        windows: Vec<isize>, // HWND suivis (fenêtres de l'app, hors popups)
    }

    static STATE: Mutex<State> = Mutex::new(State { frac_pm: 150, floor: 2 * GB, windows: Vec::new() });

    /// Un panic dans un callback N-API ferait tomber toute l'app : on ignore l'empoisonnement du verrou.
    fn state() -> MutexGuard<'static, State> {
        STATE.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn prune(w: &mut Vec<isize>) {
        // fenêtres déjà fermées -> on les oublie (pas besoin de "release" côté JS)
        w.retain(|&h| unsafe { IsWindow(h) } != 0);
    }

    struct Eval {
        snap: Snap,
        reserve: u64,
        budget: u64,
        estimate: u64,
        windows: usize,
        ok: bool,
    }

    fn evaluate(st: &State) -> Eval {
        let (total, avail, _) = system_memory();
        let (_, private, _) = electron_memory();
        let snap = Snap { total, avail, app_private: private };
        let reserve = policy::reserve_of(total, st.frac_pm, st.floor);
        let windows = st.windows.len();
        Eval {
            snap,
            reserve,
            budget: policy::budget(snap, reserve),
            estimate: policy::estimate(private, windows),
            windows,
            ok: policy::can_open(snap, reserve, windows),
        }
    }

    // ───────────── N-API chargée dynamiquement ─────────────
    type Env = *mut c_void;
    type Val = *mut c_void;
    type Info = *mut c_void;
    type Cb = unsafe extern "C" fn(Env, Info) -> Val;

    struct Api {
        create_object: unsafe extern "C" fn(Env, *mut Val) -> i32,
        create_double: unsafe extern "C" fn(Env, f64, *mut Val) -> i32,
        create_function: unsafe extern "C" fn(Env, *const u8, usize, Cb, *mut c_void, *mut Val) -> i32,
        set_named: unsafe extern "C" fn(Env, Val, *const u8, Val) -> i32,
        get_cb_info: unsafe extern "C" fn(Env, Info, *mut usize, *mut Val, *mut Val, *mut *mut c_void) -> i32,
        get_double: unsafe extern "C" fn(Env, Val, *mut f64) -> i32,
        get_buffer_info: unsafe extern "C" fn(Env, Val, *mut *mut c_void, *mut usize) -> i32,
        get_boolean: unsafe extern "C" fn(Env, bool, *mut Val) -> i32,
    }

    unsafe fn sym<T: Copy>(h: *mut c_void, name: &[u8]) -> Option<T> {
        let p = GetProcAddress(h, name.as_ptr());
        if p.is_null() { None } else { Some(transmute_copy(&p)) }
    }

    fn load_api() -> Option<Api> {
        unsafe {
            let h = GetModuleHandleA(std::ptr::null()); // electron.exe / node.exe
            Some(Api {
                create_object: sym(h, b"napi_create_object\0")?,
                create_double: sym(h, b"napi_create_double\0")?,
                create_function: sym(h, b"napi_create_function\0")?,
                set_named: sym(h, b"napi_set_named_property\0")?,
                get_cb_info: sym(h, b"napi_get_cb_info\0")?,
                get_double: sym(h, b"napi_get_value_double\0")?,
                get_buffer_info: sym(h, b"napi_get_buffer_info\0")?,
                get_boolean: sym(h, b"napi_get_boolean\0")?,
            })
        }
    }

    fn api() -> Option<&'static Api> {
        static API: OnceLock<Option<Api>> = OnceLock::new();
        API.get_or_init(load_api).as_ref()
    }

    unsafe fn args(a: &Api, env: Env, info: Info) -> [Val; 2] {
        let mut argc = 2usize;
        let mut argv: [Val; 2] = [null_mut(); 2];
        (a.get_cb_info)(env, info, &mut argc, argv.as_mut_ptr(), null_mut(), null_mut());
        argv
    }

    unsafe fn num(a: &Api, env: Env, v: f64) -> Val {
        let mut out = null_mut();
        (a.create_double)(env, v, &mut out);
        out
    }

    unsafe fn boolean(a: &Api, env: Env, v: bool) -> Val {
        let mut out = null_mut();
        (a.get_boolean)(env, v, &mut out);
        out
    }

    unsafe fn set(a: &Api, env: Env, obj: Val, name: &[u8], v: f64) {
        let val = num(a, env, v);
        (a.set_named)(env, obj, name.as_ptr(), val);
    }

    unsafe fn set_bool(a: &Api, env: Env, obj: Val, name: &[u8], v: bool) {
        let val = boolean(a, env, v);
        (a.set_named)(env, obj, name.as_ptr(), val);
    }

    unsafe fn fill(a: &Api, env: Env, o: Val, e: &Eval) {
        set(a, env, o, b"totalRam\0", e.snap.total as f64);
        set(a, env, o, b"availRam\0", e.snap.avail as f64);
        set(a, env, o, b"appPrivate\0", e.snap.app_private as f64);
        set(a, env, o, b"reserve\0", e.reserve as f64);
        set(a, env, o, b"budget\0", e.budget as f64);
        set(a, env, o, b"estimate\0", e.estimate as f64);
        set(a, env, o, b"windows\0", e.windows as f64);
    }

    // ───────────── Fonctions exposées à JS ─────────────

    /// getMemory() -> { totalRam, availRam, usedRam, loadPercent, electronWorkingSet, electronPrivate,
    ///                  electronProcesses, windows, reserve, budget, estimate }
    unsafe extern "C" fn js_get_memory(env: Env, _info: Info) -> Val {
        let Some(a) = api() else { return null_mut() };
        let (total, avail, load) = system_memory();
        let (ws, private, count) = electron_memory();
        let (reserve, wins) = {
            let mut st = state();
            prune(&mut st.windows);
            (policy::reserve_of(total, st.frac_pm, st.floor), st.windows.len())
        };
        let snap = Snap { total, avail, app_private: private };
        let mut o = null_mut();
        (a.create_object)(env, &mut o);
        set(a, env, o, b"totalRam\0", total as f64);
        set(a, env, o, b"availRam\0", avail as f64);
        set(a, env, o, b"usedRam\0", total.saturating_sub(avail) as f64);
        set(a, env, o, b"loadPercent\0", load as f64);
        set(a, env, o, b"electronWorkingSet\0", ws as f64);
        set(a, env, o, b"electronPrivate\0", private as f64);
        set(a, env, o, b"electronProcesses\0", count as f64);
        set(a, env, o, b"windows\0", wins as f64);
        set(a, env, o, b"reserve\0", reserve as f64);
        set(a, env, o, b"budget\0", policy::budget(snap, reserve) as f64);
        set(a, env, o, b"estimate\0", policy::estimate(private, wins) as f64);
        o
    }

    /// setLimits(reserveFraction, reserveFloorBytes)
    ///   reserveFraction : part de la RAM totale laissée au système (0.15 = 15 %), entre 0 et 0.9
    ///   reserveFloorBytes : réserve minimale en octets (ignoré si absent)
    /// Aucune limite de nombre de fenêtres ni de Go fixe : la limite suit la RAM de l'utilisateur.
    unsafe extern "C" fn js_set_limits(env: Env, info: Info) -> Val {
        let Some(a) = api() else { return null_mut() };
        let argv = args(a, env, info);
        let (mut frac, mut floor) = (0f64, 0f64);
        let ok1 = (a.get_double)(env, argv[0], &mut frac) == 0;
        let ok2 = (a.get_double)(env, argv[1], &mut floor) == 0;
        let mut st = state();
        if ok1 && (0.0..=0.9).contains(&frac) {
            st.frac_pm = (frac * 1000.0).round() as u32;
        }
        if ok2 && floor >= 0.0 {
            st.floor = floor as u64;
        }
        boolean(a, env, true)
    }

    /// check() -> { ok, totalRam, availRam, appPrivate, reserve, budget, estimate, windows }
    /// ok = on peut ouvrir une nouvelle fenêtre sans entamer la réserve (à appeler AVANT new BrowserWindow)
    unsafe extern "C" fn js_check(env: Env, _info: Info) -> Val {
        let Some(a) = api() else { return null_mut() };
        let e = {
            let mut st = state();
            prune(&mut st.windows);
            evaluate(&st)
        };
        let mut o = null_mut();
        (a.create_object)(env, &mut o);
        set_bool(a, env, o, b"ok\0", e.ok);
        fill(a, env, o, &e);
        o
    }

    /// canOpen() -> bool
    unsafe extern "C" fn js_can_open(env: Env, _info: Info) -> Val {
        let Some(a) = api() else { return null_mut() };
        let mut st = state();
        prune(&mut st.windows);
        boolean(a, env, evaluate(&st).ok)
    }

    /// guard(hwndBuffer) -> bool
    /// true  = fenêtre acceptée et suivie
    /// false = refusée (la RAM libre est passée sous la réserve) : WM_CLOSE n'est envoyé qu'à CETTE
    ///         fenêtre, toutes les autres restent intactes. La première fenêtre est toujours acceptée.
    unsafe extern "C" fn js_guard(env: Env, info: Info) -> Val {
        let Some(a) = api() else { return null_mut() };
        let argv = args(a, env, info);
        let mut data: *mut c_void = null_mut();
        let mut len = 0usize;
        if (a.get_buffer_info)(env, argv[0], &mut data, &mut len) != 0 || data.is_null() || len < size_of::<usize>() {
            return boolean(a, env, false);
        }
        let hwnd = (data as *const isize).read_unaligned();

        let mut st = state();
        prune(&mut st.windows);
        if st.windows.contains(&hwnd) {
            return boolean(a, env, true);
        }
        let (total, avail, _) = system_memory();
        let reserve = policy::reserve_of(total, st.frac_pm, st.floor);
        let snap = Snap { total, avail, app_private: 0 };
        if policy::can_keep(snap, reserve, st.windows.len()) {
            st.windows.push(hwnd);
            boolean(a, env, true)
        } else {
            PostMessageW(hwnd, WM_CLOSE, 0, 0);
            boolean(a, env, false)
        }
    }

    // ───────────── Point d'entrée du .node ─────────────
    unsafe fn export(a: &Api, env: Env, exports: Val, name: &[u8], f: Cb) {
        let mut func = null_mut();
        (a.create_function)(env, name.as_ptr(), name.len() - 1, f, null_mut(), &mut func);
        (a.set_named)(env, exports, name.as_ptr(), func);
    }

    #[no_mangle]
    pub unsafe extern "C" fn napi_register_module_v1(env: Env, exports: Val) -> Val {
        if let Some(a) = api() {
            export(a, env, exports, b"getMemory\0", js_get_memory);
            export(a, env, exports, b"setLimits\0", js_set_limits);
            export(a, env, exports, b"check\0", js_check);
            export(a, env, exports, b"canOpen\0", js_can_open);
            export(a, env, exports, b"guard\0", js_guard);
        }
        exports
    }
}
