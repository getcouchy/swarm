// The GitHub adapter's own types, never imported outside the adapter (lib/github.ts,
// lib/hosts/github/ from step 6).

import type { PullRequest } from '../types.ts';

/** A pull request as GitHub returns it: with the id its GraphQL mutations take. */
export interface GitHubPull extends PullRequest { node_id: string }
