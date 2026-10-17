use crate::repository::git;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};
static NEXT: AtomicU64 = AtomicU64::new(0);
pub struct Fixture(pub PathBuf);
impl Fixture {
    pub fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "gitilla-{label}-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        let f = Self(path);
        f.run(&["init", "--initial-branch=main"]);
        for (key, value) in [
            ("user.name", "Gitilla Test"),
            ("user.email", "test@example.invalid"),
            ("commit.gpgsign", "false"),
            ("core.hooksPath", ".git/hooks"),
        ] {
            f.run(&["config", key, value]);
        }
        f
    }
    pub fn run(&self, args: &[&str]) -> String {
        let o = git(&self.0, args).unwrap();
        assert!(
            o.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&o.stderr)
        );
        String::from_utf8(o.stdout)
            .unwrap()
            .trim_end_matches('\n')
            .into()
    }
    pub fn write(&self, path: &str, contents: &str) {
        fs::write(self.0.join(path), contents).unwrap();
    }
    pub fn commit(&self, summary: &str) -> String {
        self.run(&["add", "--all"]);
        self.run(&["commit", "--allow-empty", "-m", summary]);
        self.run(&["rev-parse", "HEAD"])
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
