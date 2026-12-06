/**
 * Links to the request forms on GitHub. Nothing is sent from here: the plugin opens
 * the form in the browser and the person decides what to post.
 */

const REPO = "https://github.com/feruiz/obsidian-typeset.page";

export type RequestKind = "template" | "feature" | "problem";

/** The issue form file for each kind, in the public repo's .github/ISSUE_TEMPLATE. */
const FORMS: Record<RequestKind, string> = {
  template: "1-template.yml",
  feature: "2-feature.yml",
  problem: "3-problem.yml",
};

/** The page that lists the three forms. */
export const REQUEST_CHOOSER_URL = `${REPO}/issues/new/choose`;

/** What the problem form's "Versions" field is filled with. */
export interface Environment {
  pluginVersion: string;
  obsidianVersion: string;
  system: string;
}

export function versionsLine(env: Environment): string {
  return `Plugin ${env.pluginVersion}, Obsidian ${env.obsidianVersion}, ${env.system}`;
}

/**
 * The new-issue page for one form. The problem form gets its "Versions" field
 * filled in; the person can still change or clear it before posting.
 */
export function requestFormUrl(kind: RequestKind, env?: Environment): string {
  const params = new URLSearchParams({ template: FORMS[kind] });
  if (kind === "problem" && env) params.set("versions", versionsLine(env));
  return `${REPO}/issues/new?${params.toString()}`;
}
