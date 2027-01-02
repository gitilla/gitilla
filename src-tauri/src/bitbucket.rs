use crate::forgejo::{
    ApiError, ConnectedUser, JobLog, Page, ParsedRemote, Response, Result, commit_subject, decode,
    delete_token_in, load_token_in, new_http_agent, read_limited, read_raw_remotes, retry_after_seconds,
    save_token_in, valid_repo, valid_token,
};
use crate::issues::IssueUser;
use crate::pull_requests::{
    PullRequestComment, PullRequestDetail, PullRequestDiscussion, PullRequestPage,
    PullRequestQuery, PullRequestSummary, has_local_filter, matches_query,
    normalize_pr_query_state, normalize_pr_state,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};
use url::Url;

const API: &str = "https://api.bitbucket.org/2.0/";
const KEYCHAIN_SERVICE: &str = "gitilla";
const KEYCHAIN_ACCOUNT: &str = "bitbucket:https://bitbucket.org/";
const MAX_COMMENT_PAGES: u32 = 6;
// Descriptions are left out: they can push a page past the response size limit.
const PULL_LIST_FIELDS: &str = "next,values.id,values.title,values.state,values.draft,\
values.comment_count,values.created_on,values.updated_on,\
values.author.display_name,values.author.nickname,\
values.reviewers.display_name,values.reviewers.nickname,\
values.source.branch.name,values.source.commit.hash,values.source.repository.full_name,\
values.destination.branch.name,values.destination.repository.full_name";
const COMMENT_FIELDS: &str = "next,values.id,values.content.raw,values.created_on,\
values.updated_on,values.deleted,values.pending,values.parent.id,\
values.inline.path,values.inline.from,values.inline.to,\
values.user.display_name,values.user.nickname,values.user.account_id";
const RUN_FIELDS: &str = "next,values.uuid,values.build_number,values.created_on,\
values.completed_on,values.duration_in_seconds,values.trigger.name,values.state.name,\
values.state.stage.name,values.state.result.name,values.target.ref_name,values.target.source,\
values.target.commit.hash,values.target.selector.type,values.target.selector.pattern,\
values.target.pullrequest.title";
const STEP_FIELDS: &str = "values.uuid,values.name,values.state.name,values.state.stage.name,\
values.state.result.name,values.started_on,values.completed_on,values.duration_in_seconds";

#[derive(Default)]
pub struct Bitbucket {
    // `None` until the keychain is read. Holding the lock while reading it keeps parallel
    // requests from opening several keychain prompts.
    token: Mutex<Option<Option<String>>>,
    http: OnceLock<ureq::Agent>,
}

#[derive(Debug, Deserialize)]
pub struct Target {
    path: String,
    remote: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Remote {
    name: String,
    project: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Run {
    uuid: String,
    number: u64,
    status: String,
    title: Option<String>,
    /// Name of a custom pipeline, which runs on demand or on a schedule.
    pipeline: Option<String>,
    #[serde(rename = "ref")]
    reference: String,
    sha: String,
    trigger: Option<String>,
    created_at: String,
    duration: Option<u64>,
    html_url: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Step {
    uuid: String,
    name: Option<String>,
    status: String,
    started_at: Option<String>,
    duration: Option<u64>,
    html_url: String,
}

#[derive(Deserialize)]
struct ApiAccount {
    display_name: String,
    #[serde(default)]
    username: Option<String>,
    #[serde(default)]
    nickname: Option<String>,
    #[serde(default)]
    account_id: Option<String>,
}

impl ApiAccount {
    fn handle(&self) -> &str {
        self.nickname
            .as_deref()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or(&self.display_name)
    }

    fn connected_username(&self) -> &str {
        self.username
            .as_deref()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| self.handle())
    }
}

impl From<ApiAccount> for IssueUser {
    fn from(account: ApiAccount) -> Self {
        Self {
            username: account.handle().to_owned(),
            name: Some(account.display_name),
            avatar_url: None,
        }
    }
}

#[derive(Deserialize)]
struct ApiBranch {
    name: String,
}

#[derive(Deserialize)]
struct ApiCommit {
    hash: String,
}

#[derive(Deserialize)]
struct ApiRepository {
    full_name: String,
}

#[derive(Deserialize)]
struct ApiEndpoint {
    branch: ApiBranch,
    #[serde(default)]
    commit: Option<ApiCommit>,
    // Missing once the fork behind the pull request is deleted.
    #[serde(default)]
    repository: Option<ApiRepository>,
}

#[derive(Default, Deserialize)]
struct ApiText {
    #[serde(default)]
    raw: String,
}

#[derive(Deserialize)]
struct ApiParticipant {
    #[serde(default)]
    user: Option<ApiAccount>,
}

#[derive(Deserialize)]
struct ApiPull {
    id: u64,
    title: String,
    state: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    comment_count: u64,
    created_on: String,
    #[serde(default)]
    updated_on: Option<String>,
    #[serde(default)]
    author: Option<ApiAccount>,
    // A `fields` filter can drop empty lists altogether.
    #[serde(default)]
    reviewers: Vec<ApiAccount>,
    // The description and the participants are only part of a single pull request.
    #[serde(default)]
    summary: Option<ApiText>,
    #[serde(default)]
    participants: Vec<ApiParticipant>,
    source: ApiEndpoint,
    destination: ApiEndpoint,
}

#[derive(Deserialize)]
struct ApiParent {
    id: u64,
}

#[derive(Deserialize)]
struct ApiInline {
    path: String,
    #[serde(default)]
    from: Option<u64>,
    #[serde(default)]
    to: Option<u64>,
}

#[derive(Deserialize)]
struct ApiComment {
    id: u64,
    #[serde(default)]
    user: Option<ApiAccount>,
    #[serde(default)]
    content: ApiText,
    created_on: String,
    #[serde(default)]
    updated_on: Option<String>,
    #[serde(default)]
    deleted: bool,
    #[serde(default)]
    pending: bool,
    #[serde(default)]
    parent: Option<ApiParent>,
    #[serde(default)]
    inline: Option<ApiInline>,
}

#[derive(Deserialize)]
struct ApiPage<T> {
    // A `fields` filter can drop `values` altogether when the list is empty.
    #[serde(default = "Vec::new")]
    values: Vec<T>,
    #[serde(default)]
    next: Option<String>,
}

#[derive(Deserialize)]
struct Named {
    name: String,
}

#[derive(Deserialize)]
struct ApiState {
    name: String,
    #[serde(default)]
    stage: Option<Named>,
    #[serde(default)]
    result: Option<Named>,
}

#[derive(Deserialize)]
struct ApiSelector {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    pattern: Option<String>,
}

#[derive(Deserialize)]
struct ApiTitle {
    title: String,
}

#[derive(Deserialize)]
struct ApiTarget {
    #[serde(default)]
    ref_name: Option<String>,
    // The source branch, when a pull request started the pipeline.
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    commit: Option<ApiCommit>,
    #[serde(default)]
    selector: Option<ApiSelector>,
    #[serde(default)]
    pullrequest: Option<ApiTitle>,
}

#[derive(Deserialize)]
struct ApiRun {
    uuid: String,
    build_number: u64,
    state: ApiState,
    target: ApiTarget,
    #[serde(default)]
    trigger: Option<Named>,
    created_on: String,
    #[serde(default)]
    completed_on: Option<String>,
    #[serde(default)]
    duration_in_seconds: Option<u64>,
}

#[derive(Deserialize)]
struct ApiStep {
    uuid: String,
    #[serde(default)]
    name: Option<String>,
    state: ApiState,
    #[serde(default)]
    started_on: Option<String>,
    #[serde(default)]
    completed_on: Option<String>,
    #[serde(default)]
    duration_in_seconds: Option<u64>,
}

/// Maps Bitbucket's state, stage and result to the statuses every provider shares.
fn status(state: &ApiState) -> String {
    let stage = state.stage.as_ref().map(|stage| stage.name.as_str());
    let result = state.result.as_ref().map(|result| result.name.as_str());
    match (state.name.as_str(), stage, result) {
        // Waiting for someone to start a manual step or free a deployment environment.
        ("PENDING" | "IN_PROGRESS", Some("PAUSED" | "HALTED"), _) => "manual",
        ("PENDING" | "READY" | "PARSING", ..) => "pending",
        ("IN_PROGRESS" | "BUILDING", ..) => "running",
        ("COMPLETED", _, Some("SUCCESSFUL")) => "success",
        ("COMPLETED", _, Some("FAILED" | "ERROR" | "EXPIRED")) => "failed",
        ("COMPLETED", _, Some("STOPPED")) => "canceled",
        ("COMPLETED", _, Some("NOT_RUN")) => "skipped",
        // Shown as is, and not polled as if it were still running.
        (name, _, result) => return result.unwrap_or(name).to_lowercase(),
    }
    .to_owned()
}

fn web_url(project: &str, tail: &[&str]) -> String {
    let mut url = Url::parse(&format!("https://bitbucket.org/{project}")).expect("valid repo path");
    url.path_segments_mut()
        .expect("HTTPS URL")
        .extend(["pipelines", "results"])
        .extend(tail);
    url.to_string()
}

fn run_row(run: ApiRun, project: &str) -> Run {
    let target = run.target;
    Run {
        status: status(&run.state),
        title: target.pullrequest.map(|pull| pull.title),
        pipeline: target
            .selector
            .filter(|selector| selector.kind == "custom")
            .and_then(|selector| selector.pattern),
        reference: target.ref_name.or(target.source).unwrap_or_default(),
        sha: target.commit.map(|commit| commit.hash).unwrap_or_default(),
        trigger: run.trigger.map(|trigger| trigger.name.to_lowercase()),
        created_at: run.created_on,
        duration: run.completed_on.and(run.duration_in_seconds),
        html_url: web_url(project, &[&run.build_number.to_string()]),
        number: run.build_number,
        uuid: run.uuid,
    }
}

fn project(remote: &ParsedRemote) -> Option<&str> {
    // SSH remotes can also use a subdomain, such as ssh.bitbucket.org or altssh.bitbucket.org.
    ((remote.host == "bitbucket.org" || remote.host.ends_with(".bitbucket.org"))
        && valid_repo(&remote.raw_path))
    .then_some(remote.raw_path.as_str())
}

fn pull_url(project: &str, id: u64) -> String {
    format!("https://bitbucket.org/{project}/pull-requests/{id}")
}

fn pull_summary(pull: ApiPull, project: &str) -> PullRequestSummary {
    let from_fork = match (&pull.source.repository, &pull.destination.repository) {
        (Some(source), Some(target)) => !source.full_name.eq_ignore_ascii_case(&target.full_name),
        _ => true,
    };
    PullRequestSummary {
        number: pull.id,
        title: pull.title,
        state: match pull.state.as_str() {
            "DECLINED" | "SUPERSEDED" => "closed".into(),
            state => normalize_pr_state(state, false),
        },
        draft: pull.draft,
        source_branch: pull.source.branch.name,
        target_branch: pull.destination.branch.name,
        // Bitbucket repositories have no numeric id. These only say whether the two are the same.
        source_project_id: Some(from_fork.into()),
        target_project_id: Some(0),
        sha: pull.source.commit.map(|commit| commit.hash),
        author: pull.author.map(Into::into),
        reviewers: pull.reviewers.into_iter().map(Into::into).collect(),
        labels: Vec::new(),
        comments_count: pull.comment_count,
        created_at: pull.created_on,
        updated_at: pull.updated_on,
        web_url: pull_url(project, pull.id),
    }
}

/// Bitbucket stamps a new comment's `updated_on` a few milliseconds after its `created_on`.
fn was_edited(created: &str, updated: &str) -> bool {
    let split = |raw: &str| Some((raw.get(..17)?.to_owned(), raw.get(17..26)?.parse::<f64>().ok()?));
    match (split(created), split(updated)) {
        (Some((minute, from)), Some((other, to))) => minute != other || to - from > 1.0,
        _ => created != updated,
    }
}

/// Turns what only Bitbucket understands into plain Markdown: mentions are written as `@{account-id}`,
/// and links can carry display hints such as `{: data-inline-card='' }`. Unknown ids stay as they are.
fn plain_markdown(mut text: String, names: &HashMap<String, String>) -> String {
    const HINT: &str = "{: data-";
    let mut from = 0;
    while let Some(start) = text[from..].find(HINT).map(|at| from + at) {
        from = start;
        match text[start..].find(['}', '\n']).map(|at| start + at) {
            Some(end) if text[end..].starts_with('}') => text.replace_range(start..=end, ""),
            _ => from += HINT.len(),
        }
    }
    if !text.contains("@{") {
        return text;
    }
    names.iter().fold(text, |text, (id, name)| {
        text.replace(&format!("@{{{id}}}"), &format!("@{name}"))
    })
}

/// Groups replies under the comment that started the thread. Comments arrive oldest first.
fn discussions(
    comments: Vec<ApiComment>,
    names: &HashMap<String, String>,
    pull_url: &str,
) -> Vec<PullRequestDiscussion> {
    let mut roots: HashMap<u64, u64> = HashMap::new();
    let mut threads: Vec<PullRequestDiscussion> = Vec::new();
    for comment in comments {
        let root = comment.parent.as_ref().map_or(comment.id, |parent| {
            roots.get(&parent.id).copied().unwrap_or(parent.id)
        });
        roots.insert(comment.id, root);
        // A deleted comment can still have replies, so it only counts for the grouping.
        if comment.deleted || comment.pending {
            continue;
        }
        let root = root.to_string();
        let edited = comment
            .updated_on
            .filter(|updated| was_edited(&comment.created_on, updated));
        let inline = comment.inline;
        let note = PullRequestComment {
            id: comment.id,
            discussion_id: Some(root.clone()),
            author: comment.user.map(Into::into),
            author_association: None,
            body: plain_markdown(comment.content.raw, names),
            created_at: comment.created_on,
            updated_at: edited,
            web_url: Some(format!("{pull_url}#comment-{}", comment.id)),
            system: false,
            resolvable: false,
            resolved: false,
            line: inline.as_ref().and_then(|inline| inline.to),
            old_line: inline.as_ref().and_then(|inline| inline.from),
            file_path: inline.map(|inline| inline.path),
        };
        match threads.iter_mut().find(|thread| thread.id == root) {
            Some(thread) => thread.notes.push(note),
            None => threads.push(PullRequestDiscussion {
                id: root,
                individual_note: false,
                can_reply: false,
                notes: vec![note],
            }),
        }
    }
    threads
}

/// Sends one request. Redirects come back as they are, so the token is never forwarded.
fn send(state: &Bitbucket, url: &Url, token: Option<&str>) -> Result<(u16, Response)> {
    let mut request = state
        .http
        .get_or_init(new_http_agent)
        .get(url.as_str())
        .header("Accept", "application/json, */*;q=0.8")
        .header("User-Agent", "Gitilla");
    if let Some(token) = token {
        request = request.header("Authorization", &format!("Bearer {token}"));
    }
    read_response(request.call())
}

fn read_response(
    answer: std::result::Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<(u16, Response)> {
    let mut response = answer.map_err(|_| ApiError::new("network"))?;
    let status = response.status().as_u16();
    let headers: HashMap<String, String> = response
        .headers()
        .iter()
        .filter_map(|(k, v)| Some((k.as_str().to_ascii_lowercase(), v.to_str().ok()?.to_owned())))
        .collect();
    let (body, truncated) =
        read_limited(response.body_mut().as_reader()).map_err(|_| ApiError::new("network"))?;
    Ok((
        status,
        Response {
            headers,
            body,
            truncated,
        },
    ))
}

fn check((status, response): (u16, Response)) -> Result<Response> {
    let code = match status {
        200..=299 => return Ok(response),
        300..=399 => "redirect",
        401 => "unauthorized",
        403 => "forbidden",
        404 => "not_found",
        429 => "rate_limit",
        500..=599 => "server",
        _ => "invalid_request",
    };
    let mut error = ApiError::new(code);
    if status == 429 {
        error.retry_after = retry_after_seconds(&response.headers);
    }
    Err(error)
}

fn stored_token(state: &Bitbucket) -> Result<String> {
    let mut token = state.token.lock().map_err(|_| ApiError::new("internal"))?;
    if token.is_none() {
        *token = Some(load_token_in(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)?);
    }
    token
        .clone()
        .flatten()
        .ok_or_else(|| ApiError::new("not_connected"))
}

struct RepoApi<'a> {
    state: &'a Bitbucket,
    base: &'a str,
    project: String,
    token: String,
}

impl<'a> RepoApi<'a> {
    fn new(state: &'a Bitbucket, target: &Target) -> Result<Self> {
        let remotes = read_raw_remotes(&target.path)?;
        let remote = remotes
            .iter()
            .find(|remote| remote.name == target.remote)
            .ok_or_else(|| ApiError::new("remote_missing"))?;
        Ok(Self {
            state,
            base: API,
            project: project(remote)
                .ok_or_else(|| ApiError::new("invalid_remote"))?
                .to_owned(),
            token: stored_token(state)?,
        })
    }

    fn url(&self, tail: &[&str], query: &[(&str, &str)]) -> Result<Url> {
        let mut url = Url::parse(&format!("{}repositories/{}", self.base, self.project))
            .map_err(|_| ApiError::new("invalid_remote"))?;
        url.path_segments_mut()
            .map_err(|_| ApiError::new("internal"))?
            .extend(tail);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        Ok(url)
    }

    fn get<T: DeserializeOwned>(&self, tail: &[&str], query: &[(&str, &str)]) -> Result<T> {
        let response = check(send(self.state, &self.url(tail, query)?, Some(&self.token))?)?;
        // The middle was cut out, and what is left can still parse with comments missing.
        if response.truncated {
            return Err(ApiError::new("invalid_response"));
        }
        decode(response)
    }

    fn pulls(&self, query: &PullRequestQuery) -> Result<PullRequestPage> {
        let states: &[&str] = match normalize_pr_query_state(&query.state) {
            "open" => &["OPEN"],
            "merged" => &["MERGED"],
            "closed" => &["DECLINED", "SUPERSEDED"],
            _ => &["OPEN", "MERGED", "DECLINED", "SUPERSEDED"],
        };
        // shortcut: filters look through 150 pull requests per page shown, as for Forgejo; send them
        // as a Bitbucket `q` filter if that turns out too few.
        let attempts = if has_local_filter(query) { 3 } else { 1 };
        let mut page = query.page.max(1);
        let mut items = Vec::new();
        let mut next_page = None;
        for _ in 0..attempts {
            let number = page.to_string();
            let mut params: Vec<_> = states.iter().map(|state| ("state", *state)).collect();
            params.extend([
                ("sort", "-updated_on"),
                ("pagelen", "50"),
                ("page", number.as_str()),
                ("fields", PULL_LIST_FIELDS),
            ]);
            let found: ApiPage<ApiPull> = self.get(&["pullrequests"], &params)?;
            items.extend(
                found
                    .values
                    .into_iter()
                    .map(|pull| pull_summary(pull, &self.project))
                    .filter(|item| matches_query(item, query)),
            );
            next_page = found.next.map(|_| page + 1);
            match next_page {
                Some(next) if items.len() < 20 => page = next,
                _ => break,
            }
        }
        Ok(PullRequestPage { items, next_page })
    }

    fn comments(&self, id: &str) -> Result<Vec<ApiComment>> {
        let mut all = Vec::new();
        // shortcut: the first 600 comments; past that the panel shows its "open in browser" note.
        for page in 1..=MAX_COMMENT_PAGES {
            let found: ApiPage<ApiComment> = self.get(
                &["pullrequests", id, "comments"],
                &[
                    ("pagelen", "100"),
                    ("page", &page.to_string()),
                    ("fields", COMMENT_FIELDS),
                ],
            )?;
            all.extend(found.values);
            if found.next.is_none() {
                break;
            }
        }
        Ok(all)
    }

    fn pull(&self, number: u64) -> Result<PullRequestDetail> {
        let id = number.to_string();
        let (pull, comments) = std::thread::scope(|scope| {
            let comments = scope.spawn(|| self.comments(&id));
            let pull = self.get::<ApiPull>(&["pullrequests", &id], &[]);
            let comments = comments
                .join()
                .unwrap_or_else(|_| Err(ApiError::new("internal")));
            (pull, comments)
        });
        let (mut pull, comments) = (pull?, comments?);
        let people = pull.participants.iter().filter_map(|person| person.user.as_ref());
        let names = people
            .chain(&pull.author)
            .chain(&pull.reviewers)
            .chain(comments.iter().filter_map(|comment| comment.user.as_ref()))
            .filter_map(|user| {
                Some((user.account_id.clone()?, user.handle().to_owned()))
            })
            .collect();
        let body = pull.summary.take().unwrap_or_default().raw;
        Ok(PullRequestDetail {
            body: plain_markdown(body, &names),
            discussions: discussions(comments, &names, &pull_url(&self.project, number)),
            pull_request: pull_summary(pull, &self.project),
        })
    }

    fn runs(&self, page_number: u32, branch: &str, filter: &str) -> Result<Page<Run>> {
        let number = page_number.max(1).to_string();
        let mut query = vec![
            ("sort", "-created_on"),
            ("pagelen", "20"),
            ("page", number.as_str()),
            ("fields", RUN_FIELDS),
        ];
        if !branch.is_empty() {
            // Unlike `target.ref_name`, this also finds pipelines started by a pull request.
            query.push(("target.branch", branch));
        }
        let statuses: &[&str] = match filter {
            "running" => &["PARSING", "PENDING", "BUILDING"],
            "failed" => &["FAILED", "ERROR"],
            _ => &[],
        };
        query.extend(statuses.iter().map(|status| ("status", *status)));
        let page: ApiPage<ApiRun> = self.get(&["pipelines"], &query)?;
        Ok(Page {
            next_page: page.next.map(|_| page_number.max(1) + 1),
            items: page
                .values
                .into_iter()
                .map(|run| run_row(run, &self.project))
                .collect(),
        })
    }

    fn run(&self, number: u64) -> Result<Run> {
        let fields = RUN_FIELDS.replace("values.", "");
        let run = self.get(&["pipelines", &number.to_string()], &[("fields", &fields)])?;
        Ok(run_row(run, &self.project))
    }

    fn steps(&self, run: &str, number: u64) -> Result<Vec<Step>> {
        let page: ApiPage<ApiStep> = self.get(
            &["pipelines", run, "steps"],
            &[("pagelen", "100"), ("fields", STEP_FIELDS)],
        )?;
        let number = number.to_string();
        Ok(page
            .values
            .into_iter()
            .map(|step| Step {
                status: status(&step.state),
                name: step.name,
                started_at: step.started_on,
                duration: step.completed_on.and(step.duration_in_seconds),
                html_url: web_url(&self.project, &[&number, "steps", &step.uuid]),
                uuid: step.uuid,
            })
            .collect())
    }

    fn step_log(&self, run: &str, step: &str) -> Result<JobLog> {
        let url = self.url(&["pipelines", run, "steps", step, "log"], &[])?;
        let mut answer = send(self.state, &url, Some(&self.token))?;
        if (300..400).contains(&answer.0) {
            // Finished logs live in separate storage behind a signed link, which must not see the token.
            let location = answer
                .1
                .headers
                .get("location")
                .and_then(|raw| Url::parse(raw).ok())
                .filter(|url| url.scheme() == "https" || cfg!(test))
                .ok_or_else(|| ApiError::new("redirect"))?;
            answer = send(self.state, &location, None)?;
        }
        let response = check(answer).map_err(|mut error| {
            if error.code == "not_found" {
                error.code = "log_unavailable".into();
            }
            error
        })?;
        Ok(JobLog {
            text: String::from_utf8_lossy(&response.body).into_owned(),
            truncated: response.truncated,
        })
    }
}

#[tauri::command]
pub async fn bitbucket_connect(app: tauri::AppHandle, token: String) -> Result<ConnectedUser> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        let token = token.trim().to_owned();
        if !valid_token(&token) {
            return Err(ApiError::new("invalid_token"));
        }
        let url = Url::parse(&format!("{API}user")).map_err(|_| ApiError::new("internal"))?;
        // Held while Bitbucket checks the token, so a disconnect made meanwhile comes after it and wins.
        let mut cached = state.token.lock().map_err(|_| ApiError::new("internal"))?;
        // Saved only after Bitbucket accepted it.
        let user: ApiAccount = decode(check(send(&state, &url, Some(&token))?)?)?;
        save_token_in(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, &token)?;
        *cached = Some(Some(token));
        let username = user.connected_username().to_owned();
        Ok(ConnectedUser {
            name: user.display_name,
            username,
        })
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_disconnect(app: tauri::AppHandle) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        let mut cached = state.token.lock().map_err(|_| ApiError::new("internal"))?;
        delete_token_in(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)?;
        *cached = Some(None);
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_remotes(path: String) -> Result<Vec<Remote>> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(read_raw_remotes(&path)?
            .iter()
            .filter_map(|remote| {
                Some(Remote {
                    name: remote.name.clone(),
                    project: project(remote)?.to_owned(),
                })
            })
            .collect())
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_pr_list(
    app: tauri::AppHandle,
    target: Target,
    query: PullRequestQuery,
) -> Result<PullRequestPage> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        RepoApi::new(&state, &target)?.pulls(&query)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_pr_detail(
    app: tauri::AppHandle,
    target: Target,
    number: u64,
) -> Result<PullRequestDetail> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        RepoApi::new(&state, &target)?.pull(number)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_runs(
    app: tauri::AppHandle,
    target: Target,
    page_number: u32,
    reference: String,
    status: String,
) -> Result<Page<Run>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        let mut page = RepoApi::new(&state, &target)?.runs(page_number, &reference, &status)?;
        for run in &mut page.items {
            if run.title.is_none() {
                run.title = commit_subject(&target.path, &run.sha);
            }
        }
        Ok(page)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_run(app: tauri::AppHandle, target: Target, number: u64) -> Result<Run> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        let mut run = RepoApi::new(&state, &target)?.run(number)?;
        if run.title.is_none() {
            run.title = commit_subject(&target.path, &run.sha);
        }
        Ok(run)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_steps(
    app: tauri::AppHandle,
    target: Target,
    run: String,
    number: u64,
) -> Result<Vec<Step>> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        RepoApi::new(&state, &target)?.steps(&run, number)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[tauri::command]
pub async fn bitbucket_step_log(
    app: tauri::AppHandle,
    target: Target,
    run: String,
    step: String,
) -> Result<JobLog> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<Bitbucket>();
        RepoApi::new(&state, &target)?.step_log(&run, &step)
    })
    .await
    .map_err(|_| ApiError::new("internal"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forgejo::parse_remote_raw;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    const PULL: &str = r#"{"id":7,"title":"Same repo","state":"OPEN","draft":true,"comment_count":3,
        "created_on":"2026-12-30T10:00:00.1+00:00","updated_on":"2026-12-30T11:00:00.1+00:00",
        "author":{"display_name":"Sara Rossi","nickname":"sara","account_id":"712020:a"},
        "reviewers":[{"display_name":"Team Bot"}],"summary":{"raw":"Ask @{712020:a} or @{gone}, [x](https://x.y){: data-inline-card='' }. {: data-open"},
        "source":{"branch":{"name":"feat/x"},"commit":{"hash":"abc123"},"repository":{"full_name":"team/app"}},
        "destination":{"branch":{"name":"main"},"repository":{"full_name":"team/app"}}}"#;

    fn project_of(raw: &str) -> Option<String> {
        let (host, raw_path, origin) = parse_remote_raw(raw)?;
        let remote = ParsedRemote {
            name: "origin".into(),
            host,
            raw_path,
            origin,
        };
        project(&remote).map(str::to_owned)
    }

    fn api<'a>(state: &'a Bitbucket, base: &'a str) -> RepoApi<'a> {
        RepoApi {
            state,
            base,
            project: "team/app".into(),
            token: "secret-token".into(),
        }
    }

    /// Answers one request per route, each with the body whose key is part of the requested path.
    fn serve(
        status: &'static str,
        routes: Vec<(&'static str, String)>,
    ) -> (String, thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/2.0/", listener.local_addr().unwrap());
        let handle = thread::spawn(move || {
            let mut requests = Vec::new();
            for _ in 0..routes.len() {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap();
                let request = String::from_utf8_lossy(&buf[..n]).into_owned();
                let path = request.lines().next().unwrap();
                let body = &routes.iter().find(|(key, _)| path.contains(key)).unwrap().1;
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                requests.push(request);
            }
            requests
        });
        (base, handle)
    }

    fn serve_one(status: &'static str, body: &str) -> (String, thread::JoinHandle<String>) {
        let (base, server) = serve(status, vec![("", body.into())]);
        (base, thread::spawn(move || server.join().unwrap().remove(0)))
    }

    #[test]
    fn recognizes_only_bitbucket_cloud_remotes() {
        for raw in [
            "git@bitbucket.org:team/app.git",
            "ssh://git@bitbucket.org/team/app.git",
            "ssh://git@altssh.bitbucket.org:443/team/app.git",
            "git@ssh.bitbucket.org:team/app.git",
            "https://someone@bitbucket.org/team/app.git",
        ] {
            assert_eq!(project_of(raw).as_deref(), Some("team/app"), "{raw}");
        }
        for raw in [
            "https://github.com/team/app.git",
            "https://bitbucket.org.evil.test/team/app.git",
            "git@notbitbucket.org:team/app.git",
            "https://bitbucket.example.com/scm/team/app.git",
            "https://bitbucket.org/team",
        ] {
            assert_eq!(project_of(raw), None, "{raw}");
        }
    }

    #[test]
    fn lists_pulls_with_their_state_and_marks_forks() {
        let fork = PULL
            .replacen("team/app", "sara/app", 1)
            .replace("OPEN", "DECLINED");
        let deleted_fork = PULL
            .replacen(r#"{"full_name":"team/app"}"#, "null", 1)
            .replace("OPEN", "MERGED");
        let body = format!(r#"{{"next":"more","values":[{PULL},{fork},{deleted_fork}]}}"#);
        let (base, server) = serve("200 OK", vec![("pullrequests", body)]);
        let query = PullRequestQuery {
            state: "closed".into(),
            page: 2,
            ..Default::default()
        };
        let page = api(&Bitbucket::default(), &base).pulls(&query).unwrap();
        let request = &server.join().unwrap()[0];
        assert!(request.starts_with(
            "GET /2.0/repositories/team/app/pullrequests?state=DECLINED&state=SUPERSEDED&"
        ));
        assert!(request.contains("&page=2&"));
        assert!(
            request
                .to_ascii_lowercase()
                .contains("authorization: bearer secret-token")
        );
        assert_eq!(page.next_page, Some(3));
        let first = &page.items[0];
        assert_eq!(first.web_url, "https://bitbucket.org/team/app/pull-requests/7");
        assert_eq!(first.author.as_ref().unwrap().username, "sara");
        assert_eq!(first.reviewers[0].username, "Team Bot");
        assert_eq!(first.sha.as_deref(), Some("abc123"));
        let row = |item: &PullRequestSummary| {
            (
                item.state.clone(),
                item.source_project_id != item.target_project_id,
            )
        };
        let rows: Vec<_> = page.items.iter().map(row).collect();
        assert_eq!(
            rows,
            [
                ("open".into(), false),
                ("closed".into(), true),
                ("merged".into(), true)
            ]
        );
    }

    #[test]
    fn looks_through_more_pages_when_filtering() {
        let other = PULL.replace("sara", "marco");
        let (base, server) = serve(
            "200 OK",
            vec![
                ("&page=1&", format!(r#"{{"next":"more","values":[{other}]}}"#)),
                ("&page=2&", format!(r#"{{"values":[{PULL}]}}"#)),
            ],
        );
        let query = PullRequestQuery {
            author: "Sara".into(),
            ..Default::default()
        };
        let page = api(&Bitbucket::default(), &base).pulls(&query).unwrap();
        server.join().unwrap();
        assert_eq!((page.items.len(), page.next_page), (1, None));
    }

    #[test]
    fn reads_a_pull_with_its_threads() {
        let comment = |id: u64, rest: &str| {
            format!(
                r#"{{"id":{id},"content":{{"raw":"c{id} @{{712020:a}}"}},"user":{{"display_name":"Marco"}},
                "created_on":"2026-12-30T10:00:00.297300+00:00","updated_on":"2026-12-30T10:00:00.302500+00:00"{rest}}}"#
            )
        };
        let comments = [
            comment(1, r#","deleted":true"#),
            comment(2, r#","inline":{"path":"src/a.rs","from":null,"to":4}"#),
            comment(3, r#","parent":{"id":1}"#),
            comment(4, r#","parent":{"id":2}"#),
            comment(5, r#","parent":{"id":4}"#),
            comment(6, r#","pending":true"#),
            comment(8, "").replace("10:00:00.302500", "10:05:00.302500"),
        ]
        .join(",");
        let (base, server) = serve(
            "200 OK",
            vec![
                ("/7/comments", format!(r#"{{"values":[{comments}]}}"#)),
                ("pullrequests/7", PULL.into()),
            ],
        );
        let detail = api(&Bitbucket::default(), &base).pull(7).unwrap();
        server.join().unwrap();
        assert_eq!(detail.body, "Ask @sara or @{gone}, [x](https://x.y). {: data-open");
        let threads: Vec<_> = detail
            .discussions
            .iter()
            .map(|thread| thread.notes.iter().map(|note| note.id).collect::<Vec<_>>())
            .collect();
        assert_eq!(threads, [vec![2, 4, 5], vec![3], vec![8]]);
        let first = &detail.discussions[0].notes[0];
        assert_eq!(first.body, "c2 @sara");
        assert_eq!((first.file_path.as_deref(), first.line), (Some("src/a.rs"), Some(4)));
        assert_eq!(first.updated_at, None);
        assert!(detail.discussions[2].notes[0].updated_at.is_some());
        assert!(detail.discussions.iter().all(|thread| !thread.can_reply));
    }

    #[test]
    fn handles_an_empty_list_and_a_rejected_token() {
        let state = Bitbucket::default();
        let query = PullRequestQuery::default();
        let (base, server) = serve("200 OK", vec![("pullrequests", "{}".into())]);
        assert!(api(&state, &base).pulls(&query).unwrap().items.is_empty());
        server.join().unwrap();
        for (status, code) in [
            ("401 Unauthorized", "unauthorized"),
            // Following this would hit a closed port and report "network" instead.
            ("302 Found\r\nLocation: /2.0/elsewhere", "redirect"),
        ] {
            let (base, server) = serve(status, vec![("pullrequests", String::new())]);
            assert_eq!(api(&state, &base).pulls(&query).unwrap_err().code, code);
            server.join().unwrap();
        }
        // Cut inside a string, this body would still parse.
        let long = format!(r#"{{"values":[],"note":"{}"}}"#, "a".repeat(3 * 1024 * 1024));
        let (base, server) = serve("200 OK", vec![("pullrequests", long)]);
        let error = api(&state, &base).pulls(&query).unwrap_err();
        assert_eq!(error.code, "invalid_response");
        server.join().unwrap();
    }

    #[test]
    fn falls_back_to_display_name_when_nickname_or_username_is_blank() {
        let account = ApiAccount {
            display_name: "Team Bot".into(),
            username: Some("   ".into()),
            nickname: Some("".into()),
            account_id: Some("712020:b".into()),
        };
        assert_eq!(account.handle(), "Team Bot");
        assert_eq!(account.connected_username(), "Team Bot");
        assert_eq!(IssueUser::from(account).username, "Team Bot");
    }

    #[test]
    fn maps_pipeline_states() {
        for (raw, expected) in [
            (r#"{"name":"PENDING"}"#, "pending"),
            (r#"{"name":"PENDING","stage":{"name":"PAUSED"}}"#, "manual"),
            (r#"{"name":"IN_PROGRESS","stage":{"name":"RUNNING"}}"#, "running"),
            (r#"{"name":"IN_PROGRESS","stage":{"name":"PAUSED"}}"#, "manual"),
            (r#"{"name":"COMPLETED","result":{"name":"SUCCESSFUL"}}"#, "success"),
            (r#"{"name":"COMPLETED","result":{"name":"ERROR"}}"#, "failed"),
            (r#"{"name":"COMPLETED","result":{"name":"STOPPED"}}"#, "canceled"),
            (r#"{"name":"COMPLETED","result":{"name":"NOT_RUN"}}"#, "skipped"),
            (r#"{"name":"COMPLETED","result":{"name":"NEW_ONE"}}"#, "new_one"),
        ] {
            assert_eq!(status(&serde_json::from_str(raw).unwrap()), expected, "{raw}");
        }
    }

    #[test]
    fn lists_pipelines_with_filters_and_pages() {
        let (base, server) = serve_one(
            "200 OK",
            r#"{"next":"https://api.bitbucket.org/next","values":[
            {"uuid":"{a}","build_number":12,"created_on":"2026-12-09T08:52:34Z",
             "completed_on":"2026-12-09T08:54:42Z","duration_in_seconds":115,"trigger":{"name":"PUSH"},
             "state":{"name":"COMPLETED","result":{"name":"FAILED"}},
             "target":{"source":"feat/x","commit":{"hash":"f4e5696"},
                       "selector":{"type":"pull-requests","pattern":"**"},"pullrequest":{"title":"Fix"}}},
            {"uuid":"{b}","build_number":11,"created_on":"2026-12-09T08:52:34Z","duration_in_seconds":0,
             "state":{"name":"IN_PROGRESS"},
             "target":{"ref_name":"main","selector":{"type":"custom","pattern":"nightly"}}}]}"#,
        );
        let page = api(&Bitbucket::default(), &base).runs(2, "feat/x", "failed").unwrap();
        let request = server.join().unwrap();
        for part in ["page=2&", "target.branch=feat%2Fx", "status=FAILED&status=ERROR"] {
            assert!(request.contains(part), "{part}: {request}");
        }
        assert_eq!(page.next_page, Some(3));
        assert_eq!(
            page.items[0],
            Run {
                uuid: "{a}".into(),
                number: 12,
                status: "failed".into(),
                title: Some("Fix".into()),
                pipeline: None,
                reference: "feat/x".into(),
                sha: "f4e5696".into(),
                trigger: Some("push".into()),
                created_at: "2026-12-09T08:52:34Z".into(),
                duration: Some(115),
                html_url: "https://bitbucket.org/team/app/pipelines/results/12".into(),
            }
        );
        let running = &page.items[1];
        assert_eq!((running.status.as_str(), running.duration), ("running", None));
        assert_eq!(running.pipeline.as_deref(), Some("nightly"));
    }

    #[test]
    fn loads_one_pipeline_by_number() {
        let (base, server) = serve_one(
            "200 OK",
            r#"{"uuid":"{a}","build_number":12,"created_on":"2026-12-09T08:52:34Z",
             "state":{"name":"IN_PROGRESS","stage":{"name":"PAUSED"}},"target":{"ref_name":"main"}}"#,
        );
        let run = api(&Bitbucket::default(), &base).run(12).unwrap();
        assert_eq!((run.number, run.status.as_str(), run.reference.as_str()), (12, "manual", "main"));
        let request = server.join().unwrap();
        assert!(request.starts_with("GET /2.0/repositories/team/app/pipelines/12?fields="));
        assert!(!request.contains("values."), "{request}");
    }

    #[test]
    fn follows_the_log_redirect_without_the_token() {
        let (storage, storage_server) = serve_one("200 OK", "+ npm test");
        let headers: &'static str =
            Box::leak(format!("307 Temporary Redirect\r\nLocation: {storage}signed").into_boxed_str());
        let (base, server) = serve_one(headers, "");
        let log = api(&Bitbucket::default(), &base).step_log("{a}", "{b}").unwrap();
        assert_eq!(log.text, "+ npm test");
        let request = server.join().unwrap().to_ascii_lowercase();
        assert!(request.starts_with("get /2.0/repositories/team/app/pipelines/%7ba%7d/steps/%7bb%7d/log "));
        assert!(request.contains("authorization: bearer secret-token"));
        assert!(!storage_server.join().unwrap().to_ascii_lowercase().contains("authorization"));
    }

    #[test]
    fn a_missing_log_is_reported_as_unavailable() {
        let (base, server) = serve_one("404 Not Found", "");
        let error = api(&Bitbucket::default(), &base).step_log("{a}", "{b}").unwrap_err();
        assert_eq!(error.code, "log_unavailable");
        server.join().unwrap();
    }
}
