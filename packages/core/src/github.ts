export interface RepoRef {
  owner: string;
  repo: string;
}

export function parseRepo(s: string): RepoRef {
  const m = /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(s.trim());
  if (!m) throw new Error(`expected owner/repo, got "${s}"`);
  return { owner: m[1], repo: m[2] };
}

export const repoString = (r: RepoRef) => `${r.owner}/${r.repo}`;

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface TreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
}

export interface Discussion {
  id: string;
  number: number;
  url: string;
  title: string;
  body: string;
  closed: boolean;
  /** Login of whoever opened it, lowercased; null for deleted users. */
  author: string | null;
  /** Logins that reacted 👍, lowercased (first 100). */
  thumbsUp: string[];
  /** Total 👍 count, which can exceed thumbsUp.length. */
  thumbsUpCount: number;
  viewerHasReacted: boolean;
}

/** A repo as GitHub's REST API describes it; `permissions` are the viewer's. */
export interface RepoInfo {
  full_name: string;
  default_branch: string;
  node_id: string;
  private: boolean;
  html_url: string;
  has_discussions?: boolean;
  owner: { login: string; type: string };
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
}

/** A file for a new commit: new content, or an existing blob by sha (for moves). */
export type NewFile = { path: string; content: Uint8Array } | { path: string; sha: string };

type FetchLike = typeof fetch;

/** Marker that ties a discussion to a skill id. */
export const discussionMarker = (id: string) => `<!-- skillet:id=${id} -->`;
const MARKER = /<!-- skillet:id=([^ ]+) -->/;

const DISCUSSION_FIELDS =
  "id number url title body closed author{login} reactions(content:THUMBS_UP,first:100){totalCount nodes{user{login}}} reactionGroups{content viewerHasReacted}";

function toDiscussion(n: any): Discussion {
  return {
    id: n.id,
    number: n.number,
    url: n.url,
    title: n.title,
    body: n.body,
    closed: n.closed,
    author: n.author?.login?.toLowerCase() ?? null,
    thumbsUp: (n.reactions?.nodes ?? []).flatMap((r: any) => (r.user?.login ? [r.user.login.toLowerCase()] : [])),
    thumbsUpCount: n.reactions?.totalCount ?? 0,
    viewerHasReacted: !!n.reactionGroups?.find((g: any) => g.content === "THUMBS_UP")?.viewerHasReacted,
  };
}

/** Votes on a discussion: distinct 👍 reactions, leaving out the given logins (the skill's author, the thread's opener). */
export function countVotes(d: Pick<Discussion, "thumbsUp" | "thumbsUpCount">, exclude: (string | null | undefined)[], allowed?: (login: string) => boolean): number {
  const skip = new Set(exclude.filter(Boolean).map((l) => l!.toLowerCase()));
  const listed = new Set(d.thumbsUp);
  let n = 0;
  for (const l of listed) if (!skip.has(l) && (!allowed || allowed(l))) n++;
  // Reactions past the first 100 aren't listed; count them as they are.
  return n + Math.max(0, d.thumbsUpCount - d.thumbsUp.length);
}
export const markerId = (body: string) => MARKER.exec(body)?.[1] ?? null;

/** Minimal GitHub REST + GraphQL client on top of fetch. */
export class GitHub {
  private readonly api: string;
  private readonly fetch: FetchLike;

  constructor(private readonly token: string, opts: { apiUrl?: string; fetch?: FetchLike } = {}) {
    this.api = (opts.apiUrl ?? "https://api.github.com").replace(/\/$/, "");
    this.fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private headers(accept = "application/vnd.github+json"): Record<string, string> {
    return {
      accept,
      authorization: `Bearer ${this.token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "skillet",
    };
  }

  async rest<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetch(`${this.api}${path}`, {
      method,
      headers: { ...this.headers(), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      let msg = res.statusText;
      try {
        const j = (await res.json()) as { message?: string };
        if (j.message) msg = j.message;
      } catch {}
      throw new GitHubError(`GitHub ${method} ${path}: ${res.status} ${msg}`, res.status);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async graphql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const url = this.api === "https://api.github.com" ? `${this.api}/graphql` : this.api.replace(/\/v3$/, "") + "/graphql";
    const res = await this.fetch(url, {
      method: "POST",
      headers: { ...this.headers(), "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const j = (await res.json()) as { data?: T; errors?: { message: string }[]; message?: string };
    if (!res.ok || j.errors?.length) {
      throw new GitHubError(`GitHub GraphQL: ${j.errors?.map((e) => e.message).join("; ") ?? j.message ?? res.status}`, res.status);
    }
    return j.data as T;
  }

  viewer(): Promise<{ login: string }> {
    return this.rest("GET", "/user");
  }

  getRepo(r: RepoRef): Promise<RepoInfo> {
    return this.rest("GET", `/repos/${r.owner}/${r.repo}`);
  }

  // ---- setup ----

  /** Repos this person can see, most recently pushed first. */
  async listRepos(max = 100): Promise<RepoInfo[]> {
    const out: RepoInfo[] = [];
    for (let page = 1; out.length < max; page++) {
      const batch = await this.rest<RepoInfo[]>("GET", `/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out.slice(0, max);
  }

  async listOrgs(): Promise<{ login: string }[]> {
    return this.rest("GET", "/user/orgs?per_page=100");
  }

  /** A new repo with a first commit, so commits can go on top of its default branch. */
  createRepo(owner: string | null, name: string, opts: { private: boolean; description?: string }): Promise<RepoInfo> {
    const body = { name, private: opts.private, description: opts.description, auto_init: true, has_discussions: true };
    return this.rest("POST", owner ? `/orgs/${owner}/repos` : "/user/repos", body);
  }

  updateRepo(r: RepoRef, patch: Record<string, unknown>): Promise<RepoInfo> {
    return this.rest("PATCH", `/repos/${r.owner}/${r.repo}`, patch);
  }

  actionsPermissions(r: RepoRef): Promise<{ enabled: boolean }> {
    return this.rest("GET", `/repos/${r.owner}/${r.repo}/actions/permissions`);
  }

  enableActions(r: RepoRef): Promise<void> {
    return this.rest("PUT", `/repos/${r.owner}/${r.repo}/actions/permissions`, { enabled: true, allowed_actions: "all" });
  }

  workflowPermissions(r: RepoRef): Promise<{ default_workflow_permissions: "read" | "write"; can_approve_pull_request_reviews: boolean }> {
    return this.rest("GET", `/repos/${r.owner}/${r.repo}/actions/permissions/workflow`);
  }

  setWorkflowPermissions(r: RepoRef, p: { default_workflow_permissions: "read" | "write"; can_approve_pull_request_reviews: boolean }): Promise<void> {
    return this.rest("PUT", `/repos/${r.owner}/${r.repo}/actions/permissions/workflow`, p);
  }

  /** Start a workflow_dispatch run. */
  dispatchWorkflow(r: RepoRef, workflow: string, ref: string, inputs: Record<string, string>): Promise<void> {
    return this.rest("POST", `/repos/${r.owner}/${r.repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, { ref, inputs });
  }

  async getTree(r: RepoRef, ref: string): Promise<{ sha: string; entries: TreeEntry[] }> {
    const t = await this.rest<{ sha: string; tree: TreeEntry[]; truncated: boolean }>(
      "GET",
      `/repos/${r.owner}/${r.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    );
    if (t.truncated) throw new Error(`${repoString(r)} is too large to list in one call`);
    return { sha: t.sha, entries: t.tree };
  }

  async getBlob(r: RepoRef, sha: string): Promise<Uint8Array> {
    const b = await this.rest<{ content: string; encoding: string }>("GET", `/repos/${r.owner}/${r.repo}/git/blobs/${sha}`);
    return Uint8Array.from(Buffer.from(b.content, b.encoding === "base64" ? "base64" : "utf8"));
  }

  /** File text at a ref, or null if it does not exist. */
  async getText(r: RepoRef, path: string, ref?: string): Promise<string | null> {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const res = await this.fetch(`${this.api}/repos/${r.owner}/${r.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}${q}`, {
      headers: this.headers("application/vnd.github.raw+json"),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new GitHubError(`GitHub GET ${path}: ${res.status}`, res.status);
    return await res.text();
  }

  // ---- discussions ----

  async discussionCategory(r: RepoRef, name: string): Promise<{ repoId: string; categoryId: string | null }> {
    const d = await this.graphql<{ repository: { id: string; discussionCategories: { nodes: { id: string; name: string }[] } } }>(
      `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){id discussionCategories(first:50){nodes{id name}}}}`,
      { owner: r.owner, repo: r.repo },
    );
    const cat = d.repository.discussionCategories.nodes.find((c) => c.name.toLowerCase() === name.toLowerCase());
    return { repoId: d.repository.id, categoryId: cat?.id ?? null };
  }

  async listDiscussions(r: RepoRef, categoryId: string): Promise<Discussion[]> {
    const out: Discussion[] = [];
    let after: string | null = null;
    for (;;) {
      const d: any = await this.graphql(
        `query($owner:String!,$repo:String!,$cat:ID!,$after:String){repository(owner:$owner,name:$repo){discussions(first:100,after:$after,categoryId:$cat){pageInfo{hasNextPage endCursor}nodes{${DISCUSSION_FIELDS}}}}}`,
        { owner: r.owner, repo: r.repo, cat: categoryId, after },
      );
      const page = d.repository.discussions;
      out.push(...page.nodes.map(toDiscussion));
      if (!page.pageInfo.hasNextPage) return out;
      after = page.pageInfo.endCursor;
    }
  }

  async createDiscussion(repoId: string, categoryId: string, title: string, body: string): Promise<{ id: string; number: number; url: string }> {
    const d = await this.graphql<{ createDiscussion: { discussion: { id: string; number: number; url: string } } }>(
      `mutation($repo:ID!,$cat:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repo,categoryId:$cat,title:$title,body:$body}){discussion{id number url}}}`,
      { repo: repoId, cat: categoryId, title, body },
    );
    return d.createDiscussion.discussion;
  }

  async getDiscussion(r: RepoRef, number: number): Promise<Discussion | null> {
    const d = await this.graphql<{ repository: { discussion: unknown } }>(
      `query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){discussion(number:$n){${DISCUSSION_FIELDS}}}}`,
      { owner: r.owner, repo: r.repo, n: number },
    );
    return d.repository.discussion ? toDiscussion(d.repository.discussion) : null;
  }

  /** Add or remove the viewer's 👍 on a discussion (or any reactable). */
  async setThumbsUp(subjectId: string, on: boolean): Promise<void> {
    const m = on ? "addReaction" : "removeReaction";
    await this.graphql(`mutation($id:ID!){${m}(input:{subjectId:$id,content:THUMBS_UP}){clientMutationId}}`, { id: subjectId });
  }

  async reopenDiscussion(id: string): Promise<void> {
    await this.graphql(`mutation($id:ID!){reopenDiscussion(input:{discussionId:$id}){clientMutationId}}`, { id });
  }

  async closeDiscussion(id: string): Promise<void> {
    await this.graphql(`mutation($id:ID!){closeDiscussion(input:{discussionId:$id,reason:OUTDATED}){clientMutationId}}`, { id });
  }

  async commentDiscussion(id: string, body: string): Promise<void> {
    await this.graphql(`mutation($id:ID!,$body:String!){addDiscussionComment(input:{discussionId:$id,body:$body}){clientMutationId}}`, { id, body });
  }

  // ---- commits and pulls ----

  /**
   * Create `branch` from `base` with one commit that writes `files` and deletes `remove`.
   * Returns the new commit sha.
   */
  async commitToNewBranch(r: RepoRef, base: string, branch: string, message: string, files: NewFile[], remove: string[] = []): Promise<string> {
    const sha = await this.commitOn(r, base, message, files, remove);
    await this.rest("POST", `/repos/${r.owner}/${r.repo}/git/refs`, { ref: `refs/heads/${branch}`, sha });
    return sha;
  }

  /** One commit straight onto `branch`. Fails when branch protection refuses it. */
  async commitToBranch(r: RepoRef, branch: string, message: string, files: NewFile[], remove: string[] = []): Promise<string> {
    const sha = await this.commitOn(r, branch, message, files, remove);
    await this.rest("PATCH", `/repos/${r.owner}/${r.repo}/git/refs/heads/${encodeURIComponent(branch)}`, { sha });
    return sha;
  }

  /** Make a commit whose parent is `base`'s tip, without moving any ref. */
  private async commitOn(r: RepoRef, base: string, message: string, files: NewFile[], remove: string[]): Promise<string> {
    const p = `/repos/${r.owner}/${r.repo}`;
    const ref = await this.rest<{ object: { sha: string } }>("GET", `${p}/git/ref/heads/${encodeURIComponent(base)}`);
    const parent = ref.object.sha;
    const parentCommit = await this.rest<{ tree: { sha: string } }>("GET", `${p}/git/commits/${parent}`);
    const tree: Record<string, unknown>[] = [];
    for (const f of files) {
      if ("sha" in f) {
        tree.push({ path: f.path, mode: "100644", type: "blob", sha: f.sha });
        continue;
      }
      const blob = await this.rest<{ sha: string }>("POST", `${p}/git/blobs`, {
        content: Buffer.from(f.content).toString("base64"),
        encoding: "base64",
      });
      tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
    }
    for (const path of remove) tree.push({ path, mode: "100644", type: "blob", sha: null });
    const newTree = await this.rest<{ sha: string }>("POST", `${p}/git/trees`, { base_tree: parentCommit.tree.sha, tree });
    const commit = await this.rest<{ sha: string }>("POST", `${p}/git/commits`, { message, tree: newTree.sha, parents: [parent] });
    return commit.sha;
  }

  createPull(r: RepoRef, head: string, base: string, title: string, body: string): Promise<{ number: number; html_url: string }> {
    return this.rest("POST", `/repos/${r.owner}/${r.repo}/pulls`, { head, base, title, body });
  }

  /** Pull requests a commit belongs to. */
  commitPulls(r: RepoRef, sha: string): Promise<{ number: number; merged_at: string | null; user: { login: string } | null }[]> {
    return this.rest("GET", `/repos/${r.owner}/${r.repo}/commits/${sha}/pulls`);
  }

  getPull(r: RepoRef, n: number): Promise<{ number: number; merged_by: { login: string } | null; user: { login: string } | null; html_url: string }> {
    return this.rest("GET", `/repos/${r.owner}/${r.repo}/pulls/${n}`);
  }

  pullReviews(r: RepoRef, n: number): Promise<{ state: string; user: { login: string } | null }[]> {
    return this.rest("GET", `/repos/${r.owner}/${r.repo}/pulls/${n}/reviews?per_page=100`);
  }
}
