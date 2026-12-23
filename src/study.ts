// Study links for the usability test. The address decides the version, so testers can't change it:
//   /a  version A, with Plan Recovery        /b  version B, plan only
// An optional ?p=P1 fills in the tester's code. Any other address runs the normal app.

import type { StudyCondition } from './types';

const path = typeof location === 'undefined' ? '' : location.pathname;
const search = typeof location === 'undefined' ? '' : location.search;

export function versionOf(pathname: string): StudyCondition | null {
  const m = /^\/([ab])(?:\/|$)/i.exec(pathname);
  return m ? (m[1].toUpperCase() as StudyCondition) : null;
}

/** The version this link is locked to, or null outside the study links. */
export const STUDY_LINK = versionOf(path);
export const LINK_PARTICIPANT = STUDY_LINK ? (new URLSearchParams(search).get('p') ?? '').trim().slice(0, 20) : '';
