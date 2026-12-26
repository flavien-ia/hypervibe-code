"use client";

// The contact form's anti-robot check, in the page: none on this project's stack (see
// src/server/human-check.ts). Same exports as the check of a stack that has one, so the page stays
// the same.

/** Whether the page shows a check at all. */
export const HUMAN_CHECK_ACTIVE = false;

export type HumanCheckProps = {
  onToken: (token: string) => void;
  resetKey?: number;
};

export function HumanCheck(props: HumanCheckProps): null {
  void props;
  return null;
}
