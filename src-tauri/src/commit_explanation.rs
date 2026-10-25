use crate::{
    commit_message::{AiChoice, provider_name, run_provider, validate_choice},
    explanation_cache,
    repository::{git_command, inspect_repository},
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

/// Explanations started from the graph, keyed by repository, so a second request or the
/// cancel button can stop the one already running. Kept apart from `CommitMessages` so
/// cancelling one never stops the other.
#[derive(Default)]
pub struct CommitExplanations {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
    // Requests for the very same prompt share one provider call: closing and reopening
    // the dialog must not pay for the same answer twice.
    flights: Mutex<HashMap<String, Arc<Flight>>>,
}

/// One provider call other threads can wait for, by cache key.
#[derive(Default)]
struct Flight {
    result: Mutex<Option<Result<String, String>>>,
    ready: Condvar,
}

impl Flight {
    fn wait(&self) -> Result<String, String> {
        let mut slot = self.result.lock().unwrap();
        loop {
            if let Some(result) = slot.clone() {
                return result;
            }
            slot = self.ready.wait(slot).unwrap();
        }
    }

    fn complete(&self, result: Result<String, String>) {
        *self.result.lock().unwrap() = Some(result);
        self.ready.notify_all();
    }
}

/// The reply and whether it came from the cache instead of a new provider call.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitExplanation {
    pub text: String,
    pub cached: bool,
}

/// A commit is explained from its metadata and its diff against the first parent.
#[derive(Clone, Debug)]
struct ExplainedCommit {
    id: String,
    author: String,
    timestamp: i64,
    message: String,
    diff: String,
    diff_omitted: bool,
}

const MAX_COMMITS: usize = 50;
const PER_COMMIT_LIMIT: usize = 20_000;
const TOTAL_LIMIT: usize = 120_000;
const TRUNCATED: &str = "[diff truncated]";

// Appended after the editable instructions so the reply is always plain Markdown.
const OUTPUT_RULES: &str = "Reply in Markdown only: short headings, paragraphs and bullet lists. Do not wrap the whole reply in a code fence, do not add notes about what you checked or skipped, and do not run commands or edit files; everything you need is below.";

impl CommitExplanations {
    pub fn cancel(&self, path: &str) {
        if let Some(flag) = self.running.lock().unwrap().remove(path) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    /// Answers from the disk cache when the same prompt was already explained; otherwise
    /// asks the provider and stores the reply. `refresh` skips the cache, which the
    /// Regenerate button uses. A request identical to one already running waits for it
    /// instead of paying for a second answer.
    pub fn explain(
        &self,
        path: &str,
        commit_ids: &[String],
        instructions: &str,
        choice: &AiChoice,
        cache: Option<&Path>,
        refresh: bool,
    ) -> Result<CommitExplanation, String> {
        let (prompt, count) = prepare(Path::new(path), commit_ids, instructions, choice)?;
        let key =
            explanation_cache::key(&choice.provider, &choice.model, &choice.reasoning, &prompt);
        if !refresh
            && let Some(dir) = cache
            && let Some(text) = explanation_cache::read(dir, &key)
        {
            return Ok(CommitExplanation { text, cached: true });
        };

        let (flight, leader) = {
            let mut flights = self.flights.lock().unwrap();
            match flights.get(&key) {
                Some(flight) => (flight.clone(), false),
                None => {
                    let flight = Arc::new(Flight::default());
                    flights.insert(key.clone(), flight.clone());
                    (flight, true)
                }
            }
        };
        if !leader {
            // Whoever started the call writes the cache; this one just reuses the answer.
            return flight
                .wait()
                .map(|text| CommitExplanation { text, cached: true });
        }

        let cancelled = Arc::new(AtomicBool::new(false));
        if let Some(previous) = self
            .running
            .lock()
            .unwrap()
            .insert(path.to_owned(), cancelled.clone())
        {
            previous.store(true, Ordering::SeqCst);
        }
        let result = ask(&prompt, choice, &cancelled);
        // An interrupted or failed reply is not worth keeping, and the next attempt must
        // reach the provider again.
        if let (Ok(reply), Some(dir)) = (&result, cache) {
            explanation_cache::write(dir, &key, reply, &choice.provider, &choice.model, count);
        }
        // Completed before leaving the map: a request that arrives while this one is
        // finishing finds the flight and reuses the reply instead of paying again.
        flight.complete(result.clone());
        self.flights.lock().unwrap().remove(&key);
        let mut running = self.running.lock().unwrap();
        if running
            .get(path)
            .is_some_and(|flag| Arc::ptr_eq(flag, &cancelled))
        {
            running.remove(path);
        }
        result.map(|text| CommitExplanation {
            text,
            cached: false,
        })
    }
}

/// Validates the request and turns the commits into the prompt the provider reads.
fn prepare(
    path: &Path,
    commit_ids: &[String],
    instructions: &str,
    choice: &AiChoice,
) -> Result<(String, usize), String> {
    validate_choice(choice)?;
    if commit_ids.is_empty() {
        return Err(app_error!("commitExplanation.error.noCommits"));
    }
    if commit_ids.len() > MAX_COMMITS {
        return Err(app_error!("commitExplanation.error.tooMany", count = MAX_COMMITS));
    }
    for id in commit_ids {
        if !valid_commit_id(id) {
            return Err(app_error!("commitExplanation.error.invalidSha"));
        }
    }
    let repository = inspect_repository(path)?;
    let root = Path::new(&repository.path);
    let mut commits = read_commits(root, commit_ids)?;
    // Oldest first, so the explanation reads as a story even when the graph is newest first.
    commits.sort_by_key(|commit| commit.timestamp);
    let prompt = build_prompt(instructions, &commits);
    Ok((prompt, commit_ids.len()))
}

/// Test helper: the explanation text, without the cache.
#[cfg(test)]
fn explain(
    path: &Path,
    commit_ids: &[String],
    instructions: &str,
    choice: &AiChoice,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let (prompt, _) = prepare(path, commit_ids, instructions, choice)?;
    ask(&prompt, choice, cancelled)
}

fn ask(prompt: &str, choice: &AiChoice, cancelled: &AtomicBool) -> Result<String, String> {
    let reply = run_provider(prompt, choice, cancelled)?;
    let reply = reply.trim();
    if reply.is_empty() {
        return Err(app_error!("commitExplanation.error.emptyReply", provider = provider_name(&choice.provider)));
    }
    Ok(reply.to_owned())
}

fn valid_commit_id(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn read_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_command(root)
        .args(args)
        .output()
        .map_err(|error| app_error!("stash.error.gitRunFailed", error = error))?;
    if !output.status.success() {
        return Err(app_error!("commitExplanation.error.readFailed", detail = String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn read_commits(root: &Path, commit_ids: &[String]) -> Result<Vec<ExplainedCommit>, String> {
    let mut commits = Vec::with_capacity(commit_ids.len());
    let mut budget = TOTAL_LIMIT;
    for id in commit_ids {
        let raw = read_git(
            root,
            &[
                "show",
                "--no-patch",
                "--no-show-signature",
                "--format=%H%x00%P%x00%s%x00%an%x00%at%x00%B",
                id,
                "--",
            ],
        )?;
        let fields: Vec<&str> = raw.splitn(6, '\0').collect();
        if fields.len() != 6 {
            return Err(app_error!("commitExplanation.error.invalidMetadata"));
        }
        let parents: Vec<&str> = fields[1].split_whitespace().collect();
        let timestamp: i64 = fields[4]
            .trim()
            .parse()
            .map_err(|_| app_error!("commitExplanation.error.invalidDate"))?;
        let diff = read_diff(root, id, parents.first().copied())?;
        let (diff, diff_omitted) = fit_budget(diff, &mut budget);
        commits.push(ExplainedCommit {
            id: fields[0].to_owned(),
            author: fields[3].to_owned(),
            timestamp,
            message: fields[5].trim_end().to_owned(),
            diff,
            diff_omitted,
        });
    }
    Ok(commits)
}

/// The diff against the first parent, which is what a merge brought into the branch.
fn read_diff(root: &Path, id: &str, parent: Option<&str>) -> Result<String, String> {
    let mut args = vec![
        "diff-tree",
        "--no-commit-id",
        "--patch",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ];
    match parent {
        Some(parent) => args.extend([parent, id]),
        None => {
            args.push("--root");
            args.push(id);
        }
    }
    args.push("--");
    read_git(root, &args)
}

/// Keeps the prompt within a size the providers handle well: each diff is capped, and once
/// the total budget is spent the remaining commits keep their metadata only.
fn fit_budget(diff: String, budget: &mut usize) -> (String, bool) {
    if diff.trim().is_empty() {
        return (String::new(), false);
    }
    let limit = PER_COMMIT_LIMIT.min(*budget);
    if limit == 0 {
        return (String::new(), true);
    }
    let (mut text, truncated) = truncate(diff, limit);
    *budget -= text.len();
    if truncated {
        text.push_str(&format!("\n{TRUNCATED}"));
    }
    (text, truncated)
}

fn truncate(mut text: String, limit: usize) -> (String, bool) {
    if text.len() <= limit {
        return (text, false);
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    (text, true)
}

fn build_prompt(instructions: &str, commits: &[ExplainedCommit]) -> String {
    let mut prompt = String::new();
    prompt.push_str(instructions.trim());
    prompt.push_str("\n\n");
    prompt.push_str(OUTPUT_RULES);
    prompt.push_str(&format!(
        "\n\nCommits to explain ({}), oldest first:",
        commits.len()
    ));
    for commit in commits {
        prompt.push_str(&format!(
            "\n\n<commit sha=\"{}\" author=\"{}\" date=\"{}\">\n{}\n",
            commit.id, commit.author, commit.timestamp, commit.message
        ));
        if commit.diff_omitted {
            prompt.push_str("\n[diff omitted: the size limit for this request was reached]\n");
        } else if commit.diff.trim().is_empty() {
            prompt.push_str("\n[no file changes compared with the first parent]\n");
        } else {
            prompt.push_str(&format!("\n<diff>\n{}\n</diff>\n", commit.diff));
        }
        prompt.push_str("</commit>\n");
    }
    prompt
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };

    static FIXTURE_ID: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitilla-commit-explanation-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                FIXTURE_ID.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            let fixture = Self(path);
            fixture.run(&["init", "--initial-branch=main"]);
            for (key, value) in [
                ("user.name", "Gitilla Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.hooksPath", "/dev/null"),
            ] {
                fixture.run(&["config", key, value]);
            }
            fixture
        }

        fn run(&self, args: &[&str]) -> String {
            let output = git_command(&self.0).args(args).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8_lossy(&output.stdout).trim().to_owned()
        }

        fn write(&self, path: &str, text: &str) {
            fs::write(self.0.join(path), text).unwrap();
        }

        fn commit(&self, message: &str) -> String {
            self.run(&["add", "--all"]);
            self.run(&["commit", "-m", message]);
            self.run(&["rev-parse", "HEAD"])
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn commit(id: &str, subject: &str, timestamp: i64, diff: &str) -> ExplainedCommit {
        ExplainedCommit {
            id: id.into(),
            author: "Ada".into(),
            timestamp,
            message: subject.into(),
            diff: diff.into(),
            diff_omitted: false,
        }
    }

    #[test]
    fn reads_metadata_and_first_parent_diff() {
        let f = Fixture::new();
        f.write("base", "base\n");
        let first = f.commit("primo commit");
        f.write("base", "base\nsecondo\n");
        let second = f.commit("secondo commit");
        let commits = read_commits(&f.0, &[second.clone(), first.clone()]).unwrap();
        assert_eq!(commits.len(), 2);
        let second = commits.iter().find(|c| c.id == second).unwrap();
        assert_eq!(second.message, "secondo commit");
        assert_eq!(second.author, "Gitilla Test");
        assert!(second.diff.contains("+secondo"));
        let first = commits.iter().find(|c| c.id == first).unwrap();
        assert!(first.diff.contains("+base"));
    }

    #[test]
    fn merge_is_explained_against_its_first_parent() {
        let f = Fixture::new();
        f.write("base", "base\n");
        f.commit("base");
        f.run(&["checkout", "-b", "feature"]);
        f.write("feature", "feature change\n");
        f.commit("feature");
        f.run(&["checkout", "main"]);
        f.write("main", "main change\n");
        f.commit("main");
        f.run(&["merge", "--no-ff", "feature", "-m", "merge"]);
        let merge = f.run(&["rev-parse", "HEAD"]);
        let commits = read_commits(&f.0, &[merge]).unwrap();
        assert!(commits[0].diff.contains("+feature change"));
        assert!(!commits[0].diff.contains("+main change"));
    }

    #[test]
    fn prompt_lists_commits_oldest_first_with_their_diffs() {
        let commits = [
            commit("b", "secondo", 200, "+due"),
            commit("a", "primo", 100, "+uno"),
        ];
        let mut sorted = commits.to_vec();
        sorted.sort_by_key(|commit| commit.timestamp);
        let prompt = build_prompt("Spiega i commit.", &sorted);
        assert!(prompt.starts_with("Spiega i commit."));
        assert!(prompt.contains(OUTPUT_RULES));
        let first = prompt.find("primo").unwrap();
        let second = prompt.find("secondo").unwrap();
        assert!(first < second);
        assert!(prompt.contains("<diff>\n+uno\n</diff>"));
        assert!(prompt.contains("author=\"Ada\""));
    }

    #[test]
    fn prompt_marks_commits_without_changes_or_with_an_omitted_diff() {
        let mut empty = commit("a", "vuoto", 100, "");
        empty.diff_omitted = false;
        let mut omitted = commit("b", "omesso", 200, "");
        omitted.diff_omitted = true;
        let prompt = build_prompt("x", &[empty, omitted]);
        assert!(prompt.contains("[no file changes compared with the first parent]"));
        assert!(prompt.contains("[diff omitted: the size limit for this request was reached]"));
    }

    #[test]
    fn budget_caps_each_diff_and_then_omits_the_rest() {
        let mut budget = PER_COMMIT_LIMIT + 10;
        let (first, truncated) = fit_budget("x".repeat(PER_COMMIT_LIMIT + 100), &mut budget);
        assert!(truncated);
        assert!(first.ends_with(TRUNCATED));
        assert!(first.len() <= PER_COMMIT_LIMIT + TRUNCATED.len() + 1);
        // What is left of the budget caps the next diff, and then nothing is left at all.
        let (second, truncated) = fit_budget("y".repeat(100), &mut budget);
        assert!(truncated);
        assert_eq!(second, format!("{}\n{TRUNCATED}", "y".repeat(10)));
        assert_eq!(budget, 0);
        let (third, truncated) = fit_budget("z".repeat(100), &mut budget);
        assert!(truncated);
        assert!(third.is_empty());
    }

    #[test]
    fn truncation_keeps_char_boundaries() {
        let (text, truncated) = truncate("è".repeat(10), 5);
        assert!(truncated);
        assert_eq!(text, "èè");
    }

    #[test]
    fn rejects_invalid_selections_before_touching_git() {
        let f = Fixture::new();
        let choice = AiChoice::default();
        let cancelled = AtomicBool::new(false);
        let error = explain(&f.0, &[], "x", &choice, &cancelled).unwrap_err();
        assert!(error.contains("commitExplanation.error.noCommits"), "{error}");
        let error = explain(&f.0, &["HEAD".into()], "x", &choice, &cancelled).unwrap_err();
        assert_eq!(error, app_error!("commitExplanation.error.invalidSha"));
        let error = explain(&f.0, &["--all".into()], "x", &choice, &cancelled).unwrap_err();
        assert_eq!(error, app_error!("commitExplanation.error.invalidSha"));
        let too_many: Vec<String> = (0..MAX_COMMITS + 1).map(|_| "a".repeat(40)).collect();
        let error = explain(&f.0, &too_many, "x", &choice, &cancelled).unwrap_err();
        assert!(error.contains("commitExplanation.error.tooMany"), "{error}");
    }

    #[test]
    fn rejects_choices_that_could_change_other_settings() {
        let f = Fixture::new();
        let cancelled = AtomicBool::new(false);
        let choice = AiChoice {
            provider: "codex".into(),
            model: "low\" sandbox_mode=\"danger-full-access".into(),
            reasoning: String::new(),
        };
        let error = explain(&f.0, &["a".repeat(40)], "x", &choice, &cancelled).unwrap_err();
        assert!(error.contains("commitMessage.error.invalidModel"), "{error}");
    }

    #[test]
    fn unknown_commit_is_reported() {
        let f = Fixture::new();
        f.write("base", "base\n");
        f.commit("base");
        let error = read_commits(&f.0, &["0".repeat(40)]).unwrap_err();
        assert!(error.contains("commitExplanation.error.readFailed"), "{error}");
    }

    #[test]
    fn a_cached_prompt_answers_without_calling_the_provider() {
        let f = Fixture::new();
        f.write("base", "base\n");
        let id = f.commit("base");
        let instructions = "spiega i commit";
        let choice = AiChoice::default();
        let (prompt, count) = prepare(&f.0, &[id.clone()], instructions, &choice).unwrap();
        let key =
            explanation_cache::key(&choice.provider, &choice.model, &choice.reasoning, &prompt);
        let cache = f.0.join("cache");
        explanation_cache::write(&cache, &key, "Spiegazione salvata.", "", "", count);
        let path = f.0.to_string_lossy().into_owned();
        let explanations = CommitExplanations::default();
        let reply = explanations
            .explain(&path, &[id], instructions, &choice, Some(&cache), false)
            .unwrap();
        assert_eq!(reply.text, "Spiegazione salvata.");
        assert!(reply.cached);
        // With no cache to read the same request has to reach the provider, which is not
        // configured here, so it fails instead of returning the stored text.
        assert!(
            explanations
                .explain(&path, &["0".repeat(40)], instructions, &choice, None, true)
                .is_err()
        );
    }

    #[test]
    fn cancellation_stops_a_running_explanation() {
        let explanations = CommitExplanations::default();
        let path = std::env::temp_dir().join("gitilla-cancel-explanation");
        let path = path.to_string_lossy().into_owned();
        let flag = Arc::new(AtomicBool::new(false));
        explanations
            .running
            .lock()
            .unwrap()
            .insert(path.clone(), flag.clone());
        explanations.cancel(&path);
        assert!(flag.load(Ordering::SeqCst));
        assert!(explanations.running.lock().unwrap().is_empty());
    }
}
