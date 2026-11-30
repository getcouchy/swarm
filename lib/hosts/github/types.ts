// The GitHub adapter's own types, never imported outside the adapter (lib/hosts/github/).

import type { PullRequest } from '../types.ts';

/** A pull request as GitHub returns it: with the id its GraphQL mutations take. */
export interface GitHubPull extends PullRequest { node_id: string }
