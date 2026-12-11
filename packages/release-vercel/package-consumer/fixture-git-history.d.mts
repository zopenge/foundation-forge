export function git(cwd: string, ...args: string[]): string;
export function prepareFixtureGitHistory(root: string, cwd: string, remote: string,
  candidateFiles?: Readonly<Record<string, string>>, author?: Readonly<{ name: string; email: string }>): Promise<{ initial: string; sha: string }>;
